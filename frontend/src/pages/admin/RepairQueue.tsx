import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/context/AuthContext'
import {
  getBankRepairs,
  recordRepairCallOutcome,
  reviewBankRepairQa,
  resolveBankRepair,
  saveRepairBankDetails,
  type BankRepair,
  type RepairCallOutcome,
  type RepairBankDetailsPayload,
  type RepairQaDecision,
} from '@/lib/api'

type AccountType = RepairBankDetailsPayload['accountType']
type RepairForm = Omit<RepairBankDetailsPayload, 'accountType' | 'customerAuthorized' | 'authorizationReference'> & {
  accountType: AccountType
  reason: string
  customerAuthorizationConfirmed: boolean
  authorizationReference: string
  callOutcome: RepairCallOutcome | ''
  callNotes: string
  nextCallAt: string
}
type Notice = { type: 'success' | 'error'; message: string }

function emptyForm(): RepairForm {
  return {
    bankName: '',
    accountNumber: '',
    branchCode: '',
    accountType: 'CHEQUE',
    reason: '',
    customerAuthorizationConfirmed: false,
    authorizationReference: '',
    callOutcome: '',
    callNotes: '',
    nextCallAt: '',
  }
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function bankValidationError(value: RepairForm) {
  if (value.bankName.trim().length < 2) return 'Enter a bank name.'
  if (!/^\d{6,20}$/.test(value.accountNumber.replace(/\s/g, ''))) {
    return 'Account number must contain 6–20 digits.'
  }
  if (!/^\d{6,10}$/.test(value.branchCode.replace(/\s/g, ''))) {
    return 'Branch code must contain 6–10 digits.'
  }
  return null
}

function isOpenRepair(status: string) {
  return status.toUpperCase() === 'OPEN'
}

function waitingRepairMessage(status: string) {
  switch (status.toUpperCase()) {
    case 'QA_PENDING':
      return 'Submitted to QA. Bank details are locked until a QA officer approves or returns this repair.'
    case 'READY_FOR_REEXPORT':
      return 'Bank details are saved. This repair is waiting for the next generated Netcash file and provider feedback.'
    case 'REEXPORTED':
      return 'This repair was included in a generated Netcash file and is waiting for provider feedback.'
    case 'CLOSED':
      return 'This repair was closed by provider success.'
    default:
      return 'This repair is no longer editable or resolvable.'
  }
}

function statusLabel(status: string) {
  return status.replace(/_/g, ' ')
}

function localDateTime(value?: string | null) {
  if (!value) return ''
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return ''
  const offset = parsed.getTimezoneOffset() * 60000
  return new Date(parsed.getTime() - offset).toISOString().slice(0, 16)
}

function callbackDue(value?: string | null) {
  if (!value) return false
  const time = new Date(value).getTime()
  return Number.isFinite(time) && time <= Date.now()
}

function NoticeBanner({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  const isError = notice.type === 'error'
  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      className={`flex items-start gap-2 rounded border p-3 text-sm ${
        isError
          ? 'border-red-200 bg-red-50 text-red-900'
          : 'border-emerald-200 bg-emerald-50 text-emerald-900'
      }`}
    >
      {isError ? (
        <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      ) : (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      )}
      <span className="flex-1">{notice.message}</span>
      <button
        type="button"
        className="rounded px-1 text-current/70 hover:bg-black/5 hover:text-current"
        aria-label="Dismiss message"
        onClick={onDismiss}
      >
        ×
      </button>
    </div>
  )
}

export default function RepairQueue() {
  const { user } = useAuth()
  const isQaReviewer = user?.role === 'ADMIN' || user?.role === 'QA_OFFICER'
  const [repairs, setRepairs] = useState<BankRepair[]>([])
  const [forms, setForms] = useState<Record<number, RepairForm>>({})
  const [secureDetails, setSecureDetails] = useState<Record<number, boolean>>({})
  const [notice, setNotice] = useState<Notice | null>(null)
  const [loading, setLoading] = useState(true)
  const [hasLoaded, setHasLoaded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState<number | null>(null)
  const [resolving, setResolving] = useState<number | null>(null)

  const load = useCallback(async () => {
    setRefreshing(true)
    setLoadError(null)
    try {
      const result = await getBankRepairs()
      setRepairs(result)
      setSecureDetails((current) => {
        const next = { ...current }
        result.forEach((repair) => {
          next[repair.id] = Boolean(repair.bankDetails) || Boolean(current[repair.id])
        })
        return next
      })
      setHasLoaded(true)
    } catch (error) {
      setLoadError(errorMessage(error, 'Could not load your bank-detail repairs.'))
      throw error
    } finally {
      setRefreshing(false)
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load().catch(() => undefined)
  }, [load])

  function form(repair: BankRepair) {
    const existing = forms[repair.id]
    if (existing) return existing
    return {
      ...emptyForm(),
      callOutcome: (repair.callOutcome ?? '') as RepairCallOutcome | '',
      callNotes: repair.callNotes ?? '',
      nextCallAt: localDateTime(repair.nextCallAt),
      authorizationReference: repair.authorizationReference ?? '',
      customerAuthorizationConfirmed: repair.customerAuthorized === true,
    }
  }

  function change<K extends keyof RepairForm>(repairId: number, key: K, value: RepairForm[K]) {
    setForms((current) => {
      const currentForm = current[repairId] || emptyForm()
      return {
        ...current,
        [repairId]: { ...currentForm, [key]: value },
      }
    })
  }

  async function save(repair: BankRepair) {
    if (!isOpenRepair(repair.status)) {
      setNotice({ type: 'error', message: 'Only OPEN repairs can be edited.' })
      return
    }
    const value = form(repair)
    if (value.callOutcome !== 'CONTACTED') {
      setNotice({ type: 'error', message: 'Record a CONTACTED call outcome before capturing bank details.' })
      return
    }
    if (!value.customerAuthorizationConfirmed || !value.authorizationReference.trim()) {
      setNotice({ type: 'error', message: 'Record clear customer consent and a call recording or mandate reference before saving bank details.' })
      return
    }
    const validationError = bankValidationError(value)
    if (validationError) {
      setNotice({ type: 'error', message: validationError })
      return
    }
    setSaving(repair.id)
    setNotice(null)
    const payload: RepairBankDetailsPayload = {
      bankName: value.bankName.trim(),
      accountNumber: value.accountNumber.replace(/\s/g, ''),
      branchCode: value.branchCode.replace(/\s/g, ''),
      accountType: value.accountType,
      customerAuthorized: true,
      authorizationReference: value.authorizationReference.trim(),
    }
    try {
      await saveRepairBankDetails(repair.id, payload)
      // Keep the non-sensitive display values, but never retain account or branch plaintext.
      setForms((current) => {
        const currentForm = current[repair.id] || emptyForm()
        return {
          ...current,
          [repair.id]: {
            ...currentForm,
            bankName: payload.bankName,
            accountNumber: '',
            branchCode: '',
            accountType: payload.accountType,
          },
        }
      })
      setSecureDetails((current) => ({ ...current, [repair.id]: true }))
      setNotice({
        type: 'success',
        message: `Details saved for repair ${repair.id}; only a masked account suffix is retained.`,
      })
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Bank details were not saved.') })
      return
    } finally {
      setSaving(null)
    }
    await load().catch(() => undefined)
  }

  async function recordOutcome(repair: BankRepair) {
    if (!isOpenRepair(repair.status)) {
      setNotice({ type: 'error', message: 'Call outcomes can only be recorded while a repair is OPEN.' })
      return
    }
    const value = form(repair)
    if (!value.callOutcome) {
      setNotice({ type: 'error', message: 'Choose a call outcome.' })
      return
    }
    if (!value.callNotes.trim()) {
      setNotice({ type: 'error', message: 'Enter call notes before saving the call outcome.' })
      return
    }
    const nextCallAt = value.callOutcome === 'CALL_BACK' && value.nextCallAt ? new Date(value.nextCallAt) : null
    if (value.callOutcome === 'CALL_BACK' && (!nextCallAt || Number.isNaN(nextCallAt.getTime()) || nextCallAt.getTime() <= Date.now())) {
      setNotice({ type: 'error', message: 'Choose a future date and time for a callback.' })
      return
    }
    setSaving(repair.id)
    setNotice(null)
    try {
      await recordRepairCallOutcome(repair.id, {
        outcome: value.callOutcome as RepairCallOutcome,
        notes: value.callNotes.trim() || undefined,
        nextCallAt: nextCallAt ? nextCallAt.toISOString() : undefined,
      })
      setForms((current) => ({
        ...current,
        [repair.id]: {
          ...(current[repair.id] || emptyForm()),
          authorizationReference: '',
          customerAuthorizationConfirmed: false,
          accountNumber: '',
          branchCode: '',
        },
      }))
      setNotice({ type: 'success', message: `Call outcome saved for repair ${repair.id}.` })
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Call outcome could not be saved.') })
      return
    } finally {
      setSaving(null)
    }
    await load().catch(() => undefined)
  }

  async function ready(repair: BankRepair) {
    const value = form(repair)
    if (!isOpenRepair(repair.status)) {
      setNotice({ type: 'error', message: 'Only OPEN repairs can be submitted to QA.' })
      return
    }
    if (value.callOutcome !== 'CONTACTED') {
      setNotice({ type: 'error', message: 'Only CONTACTED calls can be submitted with bank details.' })
      return
    }
    if (!value.reason.trim()) {
      setNotice({ type: 'error', message: 'Enter a submission reason before submitting this repair to QA.' })
      return
    }
    if (!value.customerAuthorizationConfirmed) {
      setNotice({
        type: 'error',
        message: 'Confirm clear customer authorization before submitting this repair to QA.',
      })
      return
    }
    if (!value.authorizationReference.trim()) {
      setNotice({ type: 'error', message: 'Enter the call recording or mandate reference used to evidence customer authorization.' })
      return
    }
    if (!value.authorizationReference.trim()) {
      setNotice({ type: 'error', message: 'Enter the call recording or mandate reference used to evidence customer authorization.' })
      return
    }
    if (!repair.bankDetails && !secureDetails[repair.id]) {
      setNotice({ type: 'error', message: 'Save valid bank details before submitting this repair to QA.' })
      return
    }
    setResolving(repair.id)
    setNotice(null)
    try {
      await resolveBankRepair(repair.id, value.reason.trim(), value.customerAuthorizationConfirmed)
      setNotice({
        type: 'success',
        message: `Repair ${repair.id} was submitted to QA. It is not ready for re-export until QA approves it.`,
      })
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Repair could not be submitted to QA.') })
      return
    } finally {
      setResolving(null)
    }
    await load().catch(() => undefined)
  }

  async function review(repair: BankRepair, decision: RepairQaDecision) {
    if (!isQaReviewer || repair.status !== 'QA_PENDING') return
    const value = form(repair)
    if (!value.reason.trim()) {
      setNotice({ type: 'error', message: 'Enter a QA reason before approving or returning this repair.' })
      return
    }
    setResolving(repair.id)
    setNotice(null)
    try {
      await reviewBankRepairQa(repair.id, decision, value.reason.trim())
      setNotice({
        type: 'success',
        message: decision === 'APPROVE'
          ? `Repair ${repair.id} approved by QA and ready for re-export.`
          : `Repair ${repair.id} returned to OPEN for agent correction.`,
      })
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'QA decision could not be saved.') })
      return
    } finally {
      setResolving(null)
    }
    await load().catch(() => undefined)
  }

  const visibleRepairs = [...repairs].sort((a, b) => {
    const aDue = a.nextCallAt ? new Date(a.nextCallAt).getTime() : Number.POSITIVE_INFINITY
    const bDue = b.nextCallAt ? new Date(b.nextCallAt).getTime() : Number.POSITIVE_INFINITY
    return aDue - bDue || a.id - b.id
  })
  const openRepairs = visibleRepairs
  const busy = refreshing || saving !== null || resolving !== null

  return (
    <div className="mx-auto max-w-4xl space-y-5 px-4 py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-primary">{isQaReviewer ? 'Operations QA queue' : 'My Dial List'}</p>
          <h1 className="text-2xl font-bold">{isQaReviewer ? 'Bank-detail repair queue' : 'My bank-detail repairs'}</h1>
          <p className="text-sm text-gray-600">
            Agents see their assigned failed exports; operations users see the full queue. Record a call
            before capturing bank details, then submit to QA. Provider SUCCESS is not policy activation and
            creates no earnings. This workflow creates files for a separate provider process; it does not
            transmit them.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={() => void load().catch(() => undefined)}
          disabled={refreshing || loading}
        >
          {refreshing ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          )}
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </Button>
      </div>

      {notice && <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />}

      {loading && !hasLoaded && (
        <div role="status" aria-live="polite" className="flex items-center gap-2 rounded border bg-white p-4 text-sm text-gray-600">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Loading your repairs…
        </div>
      )}

      {loadError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded border border-red-200 bg-red-50 p-4 text-sm text-red-900">
          <span>Could not load your repairs: {loadError}</span>
          <Button size="sm" variant="outline" onClick={() => void load().catch(() => undefined)} disabled={refreshing}>
            {refreshing ? 'Retrying…' : 'Try again'}
          </Button>
        </div>
      )}

      {hasLoaded && (
        <div className="space-y-5">
          {openRepairs.map((repair) => {
            const value = form(repair)
            const isSaving = saving === repair.id
            const isResolving = resolving === repair.id
            const bankNameId = `repair-bank-name-${repair.id}`
            const accountId = `repair-account-${repair.id}`
            const branchId = `repair-branch-${repair.id}`
            const typeId = `repair-account-type-${repair.id}`
            const reasonId = `repair-reason-${repair.id}`
            const helpId = `repair-bank-help-${repair.id}`
            return (
              <section className="rounded-xl border bg-white p-5 shadow-sm" key={repair.id} aria-labelledby={`repair-title-${repair.id}`}>
                <h2 id={`repair-title-${repair.id}`} className="font-semibold">
                  Sale #{repair.saleId}: {repair.firstName} {repair.lastName}{' '}
                  <span className="text-sm font-normal">· {statusLabel(repair.status)}</span>
                </h2>
                <div className="mt-2 grid gap-1 text-sm text-gray-700 sm:grid-cols-2">
                  <p><b>Cellphone:</b> {repair.cellphone || 'Not available'}</p>
                  <p><b>Policy:</b> {repair.policyNumber || 'Not available'}</p>
                </div>
                <p className="mt-1 text-sm text-red-700">
                  {repair.reason || 'Provider requires bank-detail repair.'}
                </p>
                {repair.callOutcome && (
                  <p className="mt-1 text-sm text-blue-700">
                    Latest call: <b>{repair.callOutcome}</b>{repair.callNotes ? ` — ${repair.callNotes}` : ''}
                  </p>
                )}
                {repair.nextCallAt && (
                  <p className={`mt-1 text-sm ${callbackDue(repair.nextCallAt) ? 'font-semibold text-red-700' : 'text-blue-700'}`}>
                    Next callback: {new Date(repair.nextCallAt).toLocaleString()}
                    {callbackDue(repair.nextCallAt) ? ' (due)' : ''}
                  </p>
                )}
                {repair.submittedAt && (
                  <p className="mt-1 text-xs text-gray-600">Submitted to QA: {new Date(repair.submittedAt).toLocaleString()}</p>
                )}
                {repair.qaReviewedAt && (
                  <p className="mt-1 text-xs text-gray-600">QA reviewed: {new Date(repair.qaReviewedAt).toLocaleString()}</p>
                )}
                {repair.qaReason && (
                  <p className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
                    QA reason: {repair.qaReason}
                  </p>
                )}
                {repair.callHistory && repair.callHistory.length > 0 && (
                  <details className="mt-2 rounded border p-2 text-xs">
                    <summary className="cursor-pointer font-semibold">Call outcome history ({repair.callHistory.length})</summary>
                    <ul className="mt-2 space-y-1">
                      {repair.callHistory.map((entry, index) => (
                        <li key={`${entry.createdAt || index}-${entry.outcome}`}>
                          {entry.outcome} · {entry.notes || 'No notes'} · {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : 'Unknown time'}
                          {entry.nextCallAt ? ` · callback ${new Date(entry.nextCallAt).toLocaleString()}` : ''}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {repair.events && repair.events.length > 0 && (
                  <details className="mt-2 rounded border p-2 text-xs">
                    <summary className="cursor-pointer font-semibold">Repair event history ({repair.events.length})</summary>
                    <ul className="mt-2 space-y-1">
                      {repair.events.map((event, index) => (
                        <li key={`${event.event}-${event.eventAt || event.createdAt || index}`}>
                          {event.event}{event.reason ? ` · ${event.reason}` : ''}
                          {event.authorizationReference ? ` · Authorization: ${event.authorizationReference}` : ''}
                          {(event.eventAt || event.createdAt) ? ` · ${new Date(event.eventAt || event.createdAt || '').toLocaleString()}` : ''}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {repair.bankDetails && (
                  <p className="mt-2 text-xs text-gray-600">
                    Current secure record: {repair.bankDetails.bankName} {repair.bankDetails.accountLastFour}
                  </p>
                )}
                {repair.collectionMethod && (
                  <p className="mt-1 text-xs text-gray-600">
                    Collection method: {repair.collectionMethod === 'PERSAL' ? 'Q-Link / Persal' : repair.collectionMethod}
                  </p>
                )}
                {isOpenRepair(repair.status) && (
                  <div className="mt-4 rounded border border-blue-200 bg-blue-50 p-3">
                    <h3 className="font-semibold text-blue-950">1. Record the customer call</h3>
                    <div className="mt-2 grid gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor={`repair-call-outcome-${repair.id}`} className="block text-sm font-medium text-gray-700">
                          Call outcome
                        </label>
                        <select
                          id={`repair-call-outcome-${repair.id}`}
                          className="mt-1 w-full rounded border p-2"
                          value={value.callOutcome}
                          onChange={(event) => {
                            const outcome = event.target.value as RepairCallOutcome | ''
                            change(repair.id, 'callOutcome', outcome)
                            if (outcome !== 'CALL_BACK') change(repair.id, 'nextCallAt', '')
                          }}
                          disabled={busy}
                        >
                          <option value="">Choose an outcome</option>
                          <option value="CONTACTED">CONTACTED — customer reached</option>
                          <option value="CALL_BACK">CALL_BACK — schedule another call</option>
                          <option value="DECLINED">DECLINED</option>
                          <option value="WRONG_NUMBER">WRONG_NUMBER</option>
                        </select>
                      </div>
                      <div>
                        <label htmlFor={`repair-next-call-${repair.id}`} className="block text-sm font-medium text-gray-700">
                          Next callback (required for CALL_BACK)
                        </label>
                        <input
                          id={`repair-next-call-${repair.id}`}
                          type="datetime-local"
                          className="mt-1 w-full rounded border p-2"
                          value={value.nextCallAt}
                          onChange={(event) => change(repair.id, 'nextCallAt', event.target.value)}
                          disabled={busy || value.callOutcome !== 'CALL_BACK'}
                        />
                      </div>
                    </div>
                    <label htmlFor={`repair-call-notes-${repair.id}`} className="mt-2 block text-sm font-medium text-gray-700">
                      Call notes
                    </label>
                    <textarea
                      id={`repair-call-notes-${repair.id}`}
                      className="mt-1 min-h-16 w-full rounded border p-2"
                      value={value.callNotes}
                      onChange={(event) => change(repair.id, 'callNotes', event.target.value)}
                      disabled={busy}
                    />
                    <Button className="mt-2" variant="outline" onClick={() => void recordOutcome(repair)} disabled={busy || !value.callOutcome || !value.callNotes.trim()}>
                      {saving === repair.id && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {saving === repair.id ? 'Saving call…' : 'Save call outcome'}
                    </Button>
                  </div>
                )}
                {!isOpenRepair(repair.status) ? (
                  <>
                    <p className="mt-2 rounded bg-amber-50 p-2 text-sm text-amber-900" role="status">
                      {waitingRepairMessage(repair.status)}
                    </p>
                    {isQaReviewer && repair.status === 'QA_PENDING' && (
                      <div className="mt-3 rounded border border-violet-200 bg-violet-50 p-3">
                        <h3 className="font-semibold text-violet-950">QA decision</h3>
                        <label htmlFor={`repair-qa-reason-${repair.id}`} className="mt-2 block text-sm font-medium text-gray-700">
                          QA reason (required)
                        </label>
                        <textarea
                          id={`repair-qa-reason-${repair.id}`}
                          className="mt-1 min-h-16 w-full rounded border p-2"
                          value={value.reason}
                          onChange={(event) => change(repair.id, 'reason', event.target.value)}
                          disabled={busy}
                          placeholder="Explain the approval or correction required"
                        />
                        <div className="mt-2 flex flex-wrap gap-2">
                          <Button onClick={() => void review(repair, 'APPROVE')} disabled={busy || !value.reason.trim()}>
                            {resolving === repair.id ? 'Saving…' : 'Approve for re-export'}
                          </Button>
                          <Button variant="outline" onClick={() => void review(repair, 'RETURN')} disabled={busy || !value.reason.trim()}>
                            Return to agent
                          </Button>
                        </div>
                      </div>
                    )}
                  </>
                ) : value.callOutcome !== 'CONTACTED' ? (
                  <p className="mt-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="status">
                    Bank details stay locked until the first call outcome is CONTACTED.
                  </p>
                ) : (
                  <>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <div>
                        <label htmlFor={bankNameId} className="block text-sm font-medium text-gray-700">
                          Bank name
                        </label>
                        <input
                          id={bankNameId}
                          className="mt-1 w-full rounded border p-2"
                          autoComplete="organization"
                          value={value.bankName}
                          onChange={(event) => change(repair.id, 'bankName', event.target.value)}
                          disabled={busy}
                        />
                      </div>
                      <div>
                        <label htmlFor={accountId} className="block text-sm font-medium text-gray-700">
                          Account number
                        </label>
                        <input
                          id={accountId}
                          className="mt-1 w-full rounded border p-2"
                          type="password"
                          inputMode="numeric"
                          autoComplete="off"
                          aria-describedby={helpId}
                          value={value.accountNumber}
                          onChange={(event) => change(repair.id, 'accountNumber', event.target.value)}
                          disabled={busy}
                        />
                      </div>
                      <div>
                        <label htmlFor={branchId} className="block text-sm font-medium text-gray-700">
                          Branch code
                        </label>
                        <input
                          id={branchId}
                          className="mt-1 w-full rounded border p-2"
                          inputMode="numeric"
                          autoComplete="off"
                          aria-describedby={helpId}
                          value={value.branchCode}
                          onChange={(event) => change(repair.id, 'branchCode', event.target.value)}
                          disabled={busy}
                        />
                      </div>
                      <div>
                        <label htmlFor={typeId} className="block text-sm font-medium text-gray-700">
                          Account type
                        </label>
                        <select
                          id={typeId}
                          className="mt-1 w-full rounded border p-2"
                          value={value.accountType}
                          onChange={(event) => change(repair.id, 'accountType', event.target.value as AccountType)}
                          disabled={busy}
                        >
                          <option value="CHEQUE">Cheque</option>
                          <option value="SAVINGS">Savings</option>
                          <option value="TRANSMISSION">Transmission</option>
                        </select>
                      </div>
                    </div>
                    <p id={helpId} className="mt-2 text-xs text-gray-500">
                      Account numbers must be 6–20 digits and branch codes 6–10 digits. Account and branch
                      values are encrypted for secure storage and cleared from this form after saving.
                    </p>
                    <label htmlFor={`repair-authorization-${repair.id}`} className="mt-2 block text-sm font-medium text-gray-700">
                      Authorization reference (call recording or mandate reference)
                    </label>
                    <input
                      id={`repair-authorization-${repair.id}`}
                      className="mt-1 w-full rounded border p-2"
                      value={value.authorizationReference}
                      onChange={(event) => change(repair.id, 'authorizationReference', event.target.value)}
                      disabled={busy}
                    />
                    <label className="mt-2 flex items-start gap-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={value.customerAuthorizationConfirmed}
                        onChange={(event) => change(repair.id, 'customerAuthorizationConfirmed', event.target.checked)}
                        disabled={busy}
                      />
                      <span>I clearly confirmed the customer authorises debit-order collection and recorded that consent.</span>
                    </label>
                    <Button
                      className="mt-2"
                      variant="outline"
                      onClick={() => void save(repair)}
                      disabled={busy || !value.customerAuthorizationConfirmed || !value.authorizationReference.trim()}
                    >
                      {isSaving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {isSaving ? 'Saving…' : 'Save bank details (masked after save)'}
                    </Button>

                    <div className="mt-4">
                      <p
                        id={`repair-resolution-help-${repair.id}`}
                        className="rounded border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900"
                      >
                        This submits the corrected repair to QA. Only a QA approval can move it to
                        READY_FOR_REEXPORT and switch collection to debit order (Netcash).
                      </p>
                      <label htmlFor={reasonId} className="mt-3 block text-sm font-medium text-gray-700">
                        Submission reason
                      </label>
                      <textarea
                        id={reasonId}
                        aria-describedby={`repair-resolution-help-${repair.id}`}
                        className="mt-1 min-h-16 w-full rounded border p-2"
                        placeholder="Explain what was corrected and why it is ready for QA"
                        value={value.reason}
                        onChange={(event) => change(repair.id, 'reason', event.target.value)}
                        disabled={busy}
                      />
                      <label className="mt-2 flex items-start gap-2 text-sm text-gray-700">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={value.customerAuthorizationConfirmed}
                          onChange={(event) => change(repair.id, 'customerAuthorizationConfirmed', event.target.checked)}
                          disabled={busy}
                        />
                          <span>I confirm the customer has clearly authorised debit-order collection.</span>
                      </label>
                      <Button
                        className="mt-2"
                        onClick={() => void ready(repair)}
                          disabled={busy || !value.customerAuthorizationConfirmed || !value.authorizationReference.trim()}
                      >
                        {isResolving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                          {isResolving ? 'Submitting to QA…' : 'Submit to QA'}
                      </Button>
                    </div>
                  </>
                )}
              </section>
            )
          })}
          {!openRepairs.length && (
            <p className="rounded border bg-white p-5 text-sm text-gray-600">
              No open repairs assigned to you.
            </p>
          )}
        </div>
      )}

      {!loading && !loadError && hasLoaded && (
        <p className="flex items-center gap-2 text-xs text-gray-500">
          <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
          Saving details stores only encrypted account and branch values; the page never displays them in full.
        </p>
      )}
    </div>
  )
}