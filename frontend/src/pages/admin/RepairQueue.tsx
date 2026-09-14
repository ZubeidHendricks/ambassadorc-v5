import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  getBankRepairs,
  resolveBankRepair,
  saveRepairBankDetails,
  type BankRepair,
  type RepairBankDetailsPayload,
} from '@/lib/api'

type AccountType = RepairBankDetailsPayload['accountType']
type RepairForm = Omit<RepairBankDetailsPayload, 'accountType'> & {
  accountType: AccountType
  reason: string
  customerAuthorizationConfirmed: boolean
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

  function form(repairId: number) {
    return forms[repairId] || emptyForm()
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
    const value = form(repair.id)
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

  async function ready(repair: BankRepair) {
    const value = form(repair.id)
    if (!isOpenRepair(repair.status)) {
      setNotice({ type: 'error', message: 'Only OPEN repairs can be resolved.' })
      return
    }
    if (!value.reason.trim()) {
      setNotice({ type: 'error', message: 'Enter a resolution reason before marking this repair ready.' })
      return
    }
    if (!value.customerAuthorizationConfirmed) {
      setNotice({
        type: 'error',
        message: 'Confirm that the customer authorised debit-order collection before marking this repair ready.',
      })
      return
    }
    if (!repair.bankDetails && !secureDetails[repair.id]) {
      setNotice({ type: 'error', message: 'Save valid bank details before marking this repair ready.' })
      return
    }
    setResolving(repair.id)
    setNotice(null)
    try {
      await resolveBankRepair(repair.id, value.reason.trim(), value.customerAuthorizationConfirmed)
      setNotice({
        type: 'success',
        message: `Repair ${repair.id} is ready for the next generated call file. No provider file was sent.`,
      })
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Repair could not be marked ready.') })
      return
    } finally {
      setResolving(null)
    }
    await load().catch(() => undefined)
  }

  const openRepairs = repairs.filter((repair) => repair.status !== 'CLOSED')
  const busy = refreshing || saving !== null || resolving !== null

  return (
    <div className="mx-auto max-w-4xl space-y-5 px-4 py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-primary">My Dial List</p>
          <h1 className="text-2xl font-bold">My bank-detail repairs</h1>
          <p className="text-sm text-gray-600">
            Only your assigned failed exports are visible. Provider SUCCESS is not policy activation and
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
            const value = form(repair.id)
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
                  <span className="text-sm font-normal">· {repair.status}</span>
                </h2>
                <p className="mt-1 text-sm text-red-700">
                  {repair.reason || 'Provider requires bank-detail repair.'}
                </p>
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
                {!isOpenRepair(repair.status) ? (
                  <p className="mt-2 rounded bg-amber-50 p-2 text-sm text-amber-900" role="status">
                    {waitingRepairMessage(repair.status)}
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
                    <Button
                      className="mt-2"
                      variant="outline"
                      onClick={() => void save(repair)}
                      disabled={busy}
                    >
                      {isSaving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {isSaving ? 'Saving…' : 'Save bank details (masked after save)'}
                    </Button>

                    <div className="mt-4">
                      <p
                        id={`repair-resolution-help-${repair.id}`}
                        className="rounded border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900"
                      >
                        Resolution switches collection to debit order (Netcash), including failed Q-Link /
                        Persal sales. Confirm customer authorization before continuing.
                      </p>
                      <label htmlFor={reasonId} className="mt-3 block text-sm font-medium text-gray-700">
                        Resolution reason
                      </label>
                      <textarea
                        id={reasonId}
                        aria-describedby={`repair-resolution-help-${repair.id}`}
                        className="mt-1 min-h-16 w-full rounded border p-2"
                        placeholder="Explain why this repair is ready"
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
                        <span>I confirm the customer has authorised debit-order collection.</span>
                      </label>
                      <Button
                        className="mt-2"
                        onClick={() => void ready(repair)}
                        disabled={busy || !value.customerAuthorizationConfirmed}
                      >
                        {isResolving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                        {isResolving ? 'Preparing Netcash re-export…' : 'Ready for Netcash re-export'}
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