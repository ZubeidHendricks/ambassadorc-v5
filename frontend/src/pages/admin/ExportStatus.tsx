import { ChangeEvent, useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getPipelineSummary, type PipelineSummary } from '@/lib/pipelineApi'
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileDown,
  FileCheck2,
  Database,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { tabListClassName, tabTriggerClassName } from '@/components/ui/tabs'
import { useAuth } from '@/context/AuthContext'
import {
  commitExportFeedback,
  downloadExportFile,
  downloadFeedbackTemplate,
  getBankRepairs,
  getExportFiles,
  getExportMaster,
  getExportMasterDetail,
  getFeedbackImports,
  previewExportFeedback,
  recordRepairCallOutcome,
  reviewBankRepairQa,
  resolveBankRepair,
  runMidnightExport,
  saveRepairBankDetails,
  type BankRepair,
  type ExportFile,
  type ExportMasterDetail,
  type ExportMasterResult,
  type FeedbackImport,
  type FeedbackPreviewRow,
  type FeedbackProvider,
  type RepairBankDetailsPayload,
  type RepairCallOutcome,
  type RepairQaDecision,
} from '@/lib/api'

type AccountType = RepairBankDetailsPayload['accountType']
type BankForm = Omit<RepairBankDetailsPayload, 'accountType' | 'customerAuthorized' | 'authorizationReference'> & {
  accountType: AccountType
  authorizationReference: string
}
type Notice = { type: 'success' | 'error' | 'info'; message: string }
type Action = 'preview' | 'commit' | 'export' | null

const emptyBank: BankForm = {
  bankName: '',
  accountNumber: '',
  branchCode: '',
  accountType: 'CHEQUE',
  authorizationReference: '',
}

const emptyMaster: ExportMasterResult = {
  records: [],
  counts: { total: 0, success: 0, failure: 0, openRepairs: 0 },
  pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function bankValidationError(value: BankForm) {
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

function NoticeBanner({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  const isError = notice.type === 'error'
  const isSuccess = notice.type === 'success'
  return (
    <div
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
      className={`flex items-start gap-2 rounded border p-3 text-sm ${
        isError
          ? 'border-red-200 bg-red-50 text-red-900'
          : isSuccess
            ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
            : 'border-blue-200 bg-blue-50 text-blue-900'
      }`}
    >
      {isError ? (
        <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      ) : isSuccess ? (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      ) : (
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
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

export default function ExportStatus({ view = 'combined' }: { view?: 'daily-export' | 'provider-feedback' | 'master-records' | 'combined' }) {
  const { user } = useAuth()
  const isQaReviewer = user?.role === 'ADMIN' || user?.role === 'QA_OFFICER'
  const [provider, setProvider] = useState<FeedbackProvider>('NETCASH')
  const [content, setContent] = useState('')
  const [sourceName, setSourceName] = useState('')
  const [preview, setPreview] = useState<{
    valid: boolean
    errors: string[]
    rows: FeedbackPreviewRow[]
  } | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [action, setAction] = useState<Action>(null)
  const [loading, setLoading] = useState(true)
  const [hasLoaded, setHasLoaded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [imports, setImports] = useState<FeedbackImport[]>([])
  const [files, setFiles] = useState<ExportFile[]>([])
  const [master, setMaster] = useState<ExportMasterResult>(emptyMaster)
  const [repairs, setRepairs] = useState<BankRepair[]>([])
  const [search, setSearch] = useState('')
  const [outcome, setOutcome] = useState('')
  const [repairFilter, setRepairFilter] = useState('')
  const [sortBy, setSortBy] = useState('updatedAt')
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState<ExportMasterDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [bank, setBank] = useState<BankForm>(emptyBank)
  const [resolution, setResolution] = useState('')
  const [customerAuthorizationConfirmed, setCustomerAuthorizationConfirmed] = useState(false)
  const [authorizationReference, setAuthorizationReference] = useState('')
  const [callOutcome, setCallOutcome] = useState<RepairCallOutcome | ''>('')
  const [callNotes, setCallNotes] = useState('')
  const [nextCallAt, setNextCallAt] = useState('')
  const [callSaving, setCallSaving] = useState<number | null>(null)
  const [bankSaving, setBankSaving] = useState<number | null>(null)
  const [resolving, setResolving] = useState<number | null>(null)
  const [downloadingFile, setDownloadingFile] = useState<number | null>(null)
  const [downloadingTemplate, setDownloadingTemplate] = useState(false)
  const [pipeline, setPipeline] = useState<PipelineSummary | null>(null)

  const refresh = useCallback(async () => {
    setRefreshing(true)
    setLoadError(null)
    try {
      if (view === 'daily-export') {
        const [exports, pipelineSummary] = await Promise.all([getExportFiles(), getPipelineSummary()])
        setFiles(exports)
        setPipeline(pipelineSummary)
      } else if (view === 'provider-feedback') {
        setImports(await getFeedbackImports())
      } else if (view === 'master-records') {
        const [records, queue] = await Promise.all([
          getExportMaster({ search, outcome, repair: repairFilter, sortBy, page, limit: 20 }),
          getBankRepairs(),
        ])
        setMaster(records)
        setRepairs(queue)
      } else {
        const [history, records, queue, exports] = await Promise.all([
          getFeedbackImports(),
          getExportMaster({ search, outcome, repair: repairFilter, sortBy, page, limit: 20 }),
          getBankRepairs(),
          getExportFiles(),
        ])
        setImports(history); setMaster(records); setRepairs(queue); setFiles(exports)
      }
      setHasLoaded(true)
    } catch (error) {
      setLoadError(errorMessage(error, 'Could not load export status.'))
      throw error
    } finally {
      setRefreshing(false)
      setLoading(false)
    }
  }, [outcome, page, repairFilter, search, sortBy, view])

  useEffect(() => {
    void refresh().catch(() => undefined)
  }, [refresh])

  async function readFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      setSourceName(file.name)
      setContent(await file.text())
      setPreview(null)
      setNotice(null)
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Could not read that CSV file.') })
    }
  }

  async function validate() {
    if (!content.trim()) {
      setNotice({ type: 'error', message: 'Choose a CSV file or paste provider feedback before previewing.' })
      return
    }
    setAction('preview')
    setNotice(null)
    try {
      setPreview(await previewExportFeedback(provider, content))
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Feedback validation failed.') })
    } finally {
      setAction(null)
    }
  }

  async function commit() {
    if (!preview?.valid) {
      setNotice({ type: 'error', message: 'Preview and resolve all validation errors before committing.' })
      return
    }
    setAction('commit')
    setNotice(null)
    try {
      const result = await commitExportFeedback(provider, content, sourceName || undefined)
      setNotice({
        type: 'success',
        message: result.duplicate
          ? 'This provider file was already imported; no duplicate outcomes were written.'
          : `${result.rowCount} feedback outcome(s) imported. Policy activation and earnings were not changed.`,
      })
      setPreview(null)
      setContent('')
      setSourceName('')
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Feedback import failed; no rows were saved.') })
      return
    } finally {
      setAction(null)
    }
    await refresh().catch(() => undefined)
  }

  async function inspect(saleId: number) {
    setDetail(null)
    setDetailLoading(true)
    try {
      const loaded = await getExportMasterDetail(saleId)
      const currentRepair = loaded.repairs[0]
      setDetail(loaded)
      setBank(emptyBank)
      setResolution('')
      setAuthorizationReference(currentRepair?.authorizationReference || '')
      setCustomerAuthorizationConfirmed(currentRepair?.customerAuthorized === true)
      setCallOutcome(currentRepair?.callOutcome || '')
      setCallNotes(currentRepair?.callNotes || '')
      setNextCallAt(localDateTime(currentRepair?.nextCallAt))
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Could not load the sale audit.') })
    } finally {
      setDetailLoading(false)
    }
  }

  async function saveBank(repair: BankRepair, detailRepairId?: number) {
    if (!isOpenRepair(repair.status) || callOutcome !== 'CONTACTED') {
      setNotice({ type: 'error', message: 'Record a CONTACTED call outcome before capturing bank details.' })
      return
    }
    if (!customerAuthorizationConfirmed || !authorizationReference.trim()) {
      setNotice({ type: 'error', message: 'Record clear customer consent and a call recording or mandate reference before saving bank details.' })
      return
    }
    const validationError = bankValidationError(bank)
    if (validationError) {
      setNotice({ type: 'error', message: validationError })
      return
    }
    setBankSaving(repair.id)
    setNotice(null)
    const payload: RepairBankDetailsPayload = {
      bankName: bank.bankName.trim(),
      accountNumber: bank.accountNumber.replace(/\s/g, ''),
      branchCode: bank.branchCode.replace(/\s/g, ''),
      accountType: bank.accountType,
      customerAuthorized: true,
      authorizationReference: authorizationReference.trim(),
    }
    try {
      await saveRepairBankDetails(repair.id, payload)
      // Never retain account or branch values in React state after a successful save.
      setBank((current) => ({ ...current, accountNumber: '', branchCode: '' }))
      if (detailRepairId) {
        const maskedAccount = `••••${payload.accountNumber.slice(-4)}`
        setDetail((current) =>
          current
            ? {
                ...current,
                repairs: current.repairs.map((item) =>
                  item.id === detailRepairId
                    ? {
                        ...item,
                        bankName: payload.bankName,
                        accountLastFour: maskedAccount,
                        accountType: payload.accountType,
                      }
                    : item
                ),
              }
            : current
        )
      }
      setNotice({ type: 'success', message: `Masked bank details saved for sale ${repair.saleId}.` })
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Bank details were not saved.') })
      return
    } finally {
      setBankSaving(null)
    }
    await refresh().catch(() => undefined)
  }

  async function recordOutcome(repair: BankRepair) {
    if (!isOpenRepair(repair.status)) {
      setNotice({ type: 'error', message: 'Call outcomes can only be recorded while a repair is OPEN.' })
      return
    }
    if (!callOutcome) {
      setNotice({ type: 'error', message: 'Choose a call outcome.' })
      return
    }
    if (!callNotes.trim()) {
      setNotice({ type: 'error', message: 'Enter call notes before saving the call outcome.' })
      return
    }
    const callback = callOutcome === 'CALL_BACK' && nextCallAt ? new Date(nextCallAt) : null
    if (callOutcome === 'CALL_BACK' && (!callback || Number.isNaN(callback.getTime()) || callback.getTime() <= Date.now())) {
      setNotice({ type: 'error', message: 'Choose a future date and time for a callback.' })
      return
    }
    setCallSaving(repair.id)
    setNotice(null)
    try {
      await recordRepairCallOutcome(repair.id, {
        outcome: callOutcome,
        notes: callNotes.trim() || undefined,
        nextCallAt: callback ? callback.toISOString() : undefined,
      })
      setAuthorizationReference('')
      setCustomerAuthorizationConfirmed(false)
      setBank((current) => ({ ...current, accountNumber: '', branchCode: '' }))
      setNotice({ type: 'success', message: `Call outcome saved for repair ${repair.id}.` })
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Call outcome could not be saved.') })
      return
    } finally {
      setCallSaving(null)
    }
    await refresh().catch(() => undefined)
  }

  async function resolve(repair: BankRepair) {
    const reason = resolution.trim()
    if (!reason) {
      setNotice({ type: 'error', message: 'Enter a submission reason before sending this repair to QA.' })
      return
    }
    if (callOutcome !== 'CONTACTED') {
      setNotice({ type: 'error', message: 'Only CONTACTED calls can be submitted with bank details.' })
      return
    }
    if (!customerAuthorizationConfirmed) {
      setNotice({
        type: 'error',
        message: 'Confirm clear customer authorization before submitting this repair to QA.',
      })
      return
    }
    if (!authorizationReference.trim()) {
      setNotice({ type: 'error', message: 'Enter the call recording or mandate reference used to evidence customer authorization.' })
      return
    }
    setResolving(repair.id)
    setNotice(null)
    try {
      await resolveBankRepair(repair.id, reason, customerAuthorizationConfirmed)
      setNotice({
        type: 'success',
        message: `Repair ${repair.id} was submitted to QA. It is not ready for re-export until QA approves it.`,
      })
      setDetail(null)
      setBank(emptyBank)
      setResolution('')
      setCustomerAuthorizationConfirmed(false)
      setAuthorizationReference('')
      setCallOutcome('')
      setCallNotes('')
      setNextCallAt('')
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Repair could not be submitted to QA.') })
      return
    } finally {
      setResolving(null)
    }
    await refresh().catch(() => undefined)
  }

  async function review(repairId: number, decision: RepairQaDecision, reason: string) {
    if (!isQaReviewer || !reason.trim()) {
      setNotice({ type: 'error', message: 'A QA reason is required.' })
      return
    }
    setResolving(repairId)
    setNotice(null)
    try {
      await reviewBankRepairQa(repairId, decision, reason.trim())
      setNotice({
        type: 'success',
        message: decision === 'APPROVE'
          ? `Repair ${repairId} approved by QA and ready for re-export.`
          : `Repair ${repairId} returned to OPEN for agent correction.`,
      })
      setDetail(null)
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'QA decision could not be saved.') })
      return
    } finally {
      setResolving(null)
    }
    await refresh().catch(() => undefined)
  }

  async function runExport() {
    setAction('export')
    setNotice(null)
    try {
      const result = await runMidnightExport()
      setNotice({
        type: 'success',
        message: `${result.message} Generated files are private downloads only; nothing was sent to a provider.`,
      })
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Could not generate call files.') })
      return
    } finally {
      setAction(null)
    }
    await refresh().catch(() => undefined)
  }

  async function downloadFile(file: ExportFile) {
    setDownloadingFile(file.id)
    try {
      await downloadExportFile(file.id, file.fileName)
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Could not download that private export file.') })
    } finally {
      setDownloadingFile(null)
    }
  }

  async function downloadTemplate() {
    setDownloadingTemplate(true)
    try {
      await downloadFeedbackTemplate(provider)
    } catch (error) {
      setNotice({ type: 'error', message: errorMessage(error, 'Could not download the feedback template.') })
    } finally {
      setDownloadingTemplate(false)
    }
  }

  const openRepairs = repairs
  const isBusy = action !== null || refreshing || bankSaving !== null || callSaving !== null || resolving !== null

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-primary">LifeSaver daily processing</p>
          <h1 className="text-2xl font-bold">{view === 'combined' ? 'Export & provider operations' : 'Daily Activities'}</h1>
            <p className="max-w-3xl text-sm text-gray-600">
            QA-passed sales create downloadable call files. Provider <b>SUCCESS</b> is processing
            feedback only: it does not activate a policy or create earnings.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {(view === 'daily-export' || view === 'combined') && <Button
            onClick={() => void runExport()}
            disabled={isBusy || loading || Boolean(loadError)}
            title="Generate private call files; this does not upload or send them."
          >
            <FileDown className="h-4 w-4" aria-hidden="true" />
            {action === 'export' ? 'Generating…' : 'Generate call files'}
          </Button>}
          <Button
            variant="outline"
            onClick={() => void refresh().catch(() => undefined)}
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
      </header>

      <nav aria-label="Daily Activities" className={tabListClassName}>
        <Link to="/admin/daily-export" aria-current={view === 'daily-export' ? 'page' : undefined} className={tabTriggerClassName(view === 'daily-export')}><FileCheck2 className="h-4 w-4 shrink-0" aria-hidden="true" />Daily Export</Link>
        <Link to="/admin/provider-feedback" aria-current={view === 'provider-feedback' ? 'page' : undefined} className={tabTriggerClassName(view === 'provider-feedback')}><FileDown className="h-4 w-4 shrink-0" aria-hidden="true" />Provider Feedback</Link>
        <Link to="/admin/master-records" aria-current={view === 'master-records' ? 'page' : undefined} className={tabTriggerClassName(view === 'master-records')}><Database className="h-4 w-4 shrink-0" aria-hidden="true" />Master Records</Link>
      </nav>

      {notice && <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />}
      <p className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        These are internal call-file and feedback formats, not certified Netcash or Q-Link upload layouts.
        Initial debit-order call files do not contain bank details; repaired records include securely saved details.
        Files are generated for download only and are not sent to a provider.
      </p>

      {loading && !hasLoaded && (
        <div role="status" aria-live="polite" className="flex items-center gap-2 rounded border bg-white p-4 text-sm text-gray-600">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Loading export status…
        </div>
      )}

      {loadError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded border border-red-200 bg-red-50 p-4 text-sm text-red-900">
          <span>Could not load the latest export status: {loadError}</span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void refresh().catch(() => undefined)}
            disabled={refreshing}
          >
            {refreshing ? 'Retrying…' : 'Try again'}
          </Button>
        </div>
      )}

      {hasLoaded && (
        <>
          <section className={`rounded-xl border bg-white p-5 shadow-sm ${view === 'daily-export' || view === 'master-records' ? 'hidden' : ''}`}>
            <h2 className="font-semibold">1. Import provider feedback</h2>
            <p className="mt-1 text-sm text-gray-600">
              Supported normalized headers: <code>saleId</code> or exact known <code>policyNumber</code>,
              <code>status</code>, <code>externalReference</code>, <code>reason</code>,
              <code>feedbackDate</code>, <code>sequence</code>. Status is exactly SUCCESS or FAILURE.
              Feedback must match the last generated export provider and be dated after that export.
              Unknown, ambiguous, malformed, conflicting, or stale rows reject the complete file.
            </p>
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <div>
                <label htmlFor="feedback-provider" className="block text-sm font-medium text-gray-700">
                  Provider
                </label>
                <select
                  id="feedback-provider"
                  className="mt-1 rounded border p-2"
                  value={provider}
                  onChange={(event) => {
                    setProvider(event.target.value as FeedbackProvider)
                    setPreview(null)
                  }}
                  disabled={action !== null}
                >
                  <option value="NETCASH">NETCASH</option>
                  <option value="QLINK">Guardrisk (Q-Link)</option>
                </select>
              </div>
              <div>
                <label htmlFor="feedback-file" className="block text-sm font-medium text-gray-700">
                  CSV file
                </label>
                <input
                  id="feedback-file"
                  className="mt-1 text-sm"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={readFile}
                  disabled={action !== null}
                />
              </div>
              <Button
                variant="outline"
                onClick={() => void downloadTemplate()}
                disabled={downloadingTemplate || action !== null}
              >
                {downloadingTemplate ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="h-4 w-4" aria-hidden="true" />
                )}
                {downloadingTemplate ? 'Downloading…' : 'Download explicit template'}
              </Button>
              <Button onClick={() => void validate()} disabled={!content.trim() || action !== null}>
                {action === 'preview' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {action === 'preview' ? 'Validating…' : 'Preview validation'}
              </Button>
            </div>
            <label htmlFor="feedback-csv" className="mt-3 block text-sm font-medium text-gray-700">
              Or paste CSV
            </label>
            <textarea
              id="feedback-csv"
              aria-describedby="feedback-csv-help"
              className="mt-1 min-h-24 w-full rounded border p-2 font-mono text-xs"
              value={content}
              onChange={(event) => {
                setContent(event.target.value)
                setSourceName('pasted-feedback.csv')
                setPreview(null)
              }}
              disabled={action !== null}
            />
            <p id="feedback-csv-help" className="mt-1 text-xs text-gray-500">
              Preview checks the complete file. Committing writes all valid outcomes atomically.
            </p>
            {preview && (
              <div
                className={`mt-4 rounded border p-3 text-sm ${
                  preview.valid ? 'border-emerald-200 bg-emerald-50' : 'border-red-200 bg-red-50'
                }`}
              >
                <div className="font-semibold">
                  {preview.valid ? (
                    <>
                      <CheckCircle2 className="mr-1 inline h-4 w-4" aria-hidden="true" />
                      Valid preview: {preview.rows.length} row(s)
                    </>
                  ) : (
                    'Rejected preview'
                  )}
                </div>
                {preview.errors.length > 0 && (
                  <ul className="mt-1 list-inside list-disc text-red-700">
                    {preview.errors.map((error, index) => (
                      <li key={`${error}-${index}`}>{error}</li>
                    ))}
                  </ul>
                )}
                {preview.valid && (
                  <>
                    <div className="mt-2 max-h-36 overflow-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr>
                            <th scope="col">Row</th>
                            <th scope="col">Sale</th>
                            <th scope="col">Outcome</th>
                            <th scope="col">Reference</th>
                            <th scope="col">Reason</th>
                          </tr>
                        </thead>
                        <tbody>
                          {preview.rows.map((row) => (
                            <tr key={row.rowNumber}>
                              <td>{row.rowNumber}</td>
                              <td>{row.saleId}</td>
                              <td>{row.outcome}</td>
                              <td>{row.externalReference || '—'}</td>
                              <td>{row.reason || '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <Button
                      className="mt-3"
                      onClick={() => void commit()}
                      disabled={action !== null}
                    >
                      {action === 'commit' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                      {action === 'commit' ? 'Committing…' : 'Confirm and commit atomically'}
                    </Button>
                  </>
                )}
              </div>
            )}
          </section>

          <section className={`rounded-xl border bg-white p-5 shadow-sm ${view === 'provider-feedback' || view === 'master-records' ? 'hidden' : ''}`}>
            {view === 'daily-export' && pipeline && (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/20 bg-primary/5 p-3">
                <div><p className="text-xs font-bold uppercase tracking-wider text-primary">T — QA validated, ready for export</p><p className="text-2xl font-black text-gray-900">{pipeline.stages.readyForExport.toLocaleString()}</p></div>
                <p className="max-w-lg text-xs text-gray-600">This native operational count is live. Generated files remain private downloads and are not uploaded or accepted by a provider.</p>
              </div>
            )}
            <h2 className="font-semibold">Generated call files</h2>
            <p className="text-sm text-gray-600">
              These are private generated files only. Downloading does not transmit a file, mark it sent,
              or activate a policy.
            </p>
            <div className="mt-2 space-y-2">
              {files.slice(0, 8).map((file) => (
                <div key={file.id} className="flex flex-wrap items-center justify-between gap-2 border-b py-2 text-sm">
                  <span>
                    {file.fileName} · {file.importType || '—'} · {file.entryCount} records
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void downloadFile(file)}
                    disabled={downloadingFile !== null}
                    aria-label={`Download generated file ${file.fileName}`}
                  >
                    {downloadingFile === file.id && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                    {downloadingFile === file.id ? 'Downloading…' : 'Download CSV'}
                  </Button>
                </div>
              ))}
              {!files.length && <p className="text-sm text-gray-500">No generated files yet.</p>}
            </div>
          </section>

          <section className={`rounded-xl border bg-white p-5 shadow-sm ${view === 'daily-export' || view === 'provider-feedback' ? 'hidden' : ''}`}>
            <h2 className="font-semibold">2. Operational master records</h2>
            <div className="mt-3 grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
              <Count label="Filtered total" value={master.counts.total} />
              <Count label="Provider success" value={master.counts.success} />
              <Count label="Provider failure" value={master.counts.failure} />
              <Count label="Open repairs" value={master.counts.openRepairs} />
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
              <Count label="QA pending" value={master.records.filter((record) => record.repairStatus === 'QA_PENDING').length} />
              <Count label="Callbacks due" value={master.records.filter((record) => callbackDue(record.nextCallAt)).length} />
              <Count label="Ready for re-export" value={master.records.filter((record) => record.repairStatus === 'READY_FOR_REEXPORT').length} />
              <Count label="Re-exported" value={master.records.filter((record) => record.repairStatus === 'REEXPORTED').length} />
            </div>
            {master.records.some((record) => record.repairStatus === 'QA_PENDING') && (
              <button
                type="button"
                className="mt-3 w-full rounded border border-violet-300 bg-violet-50 p-3 text-left text-sm text-violet-950 hover:bg-violet-100"
                onClick={() => {
                  setPage(1)
                  setRepairFilter('QA_PENDING')
                }}
              >
                <b>QA_PENDING requires review.</b> Select this notice to show submitted repairs awaiting an
                ADMIN or QA officer decision. Agents cannot approve repairs.
              </button>
            )}
            <div className="mt-4 flex flex-wrap items-end gap-2">
              <div>
                <label htmlFor="master-search" className="block text-xs font-medium text-gray-700">
                  Search records
                </label>
                <input
                  id="master-search"
                  className="mt-1 rounded border p-2 text-sm"
                  placeholder="Sale, client, or exact policy"
                  value={search}
                  onChange={(event) => {
                    setPage(1)
                    setSearch(event.target.value)
                  }}
                />
              </div>
              <div>
                <label htmlFor="master-outcome" className="block text-xs font-medium text-gray-700">
                  Outcome
                </label>
                <select
                  id="master-outcome"
                  className="mt-1 rounded border p-2 text-sm"
                  value={outcome}
                  onChange={(event) => {
                    setPage(1)
                    setOutcome(event.target.value)
                  }}
                >
                  <option value="">All outcomes</option>
                  <option value="SUCCESS">SUCCESS</option>
                  <option value="FAILURE">FAILURE</option>
                  <option value="PENDING">PENDING</option>
                </select>
              </div>
              <div>
                <label htmlFor="master-repair-filter" className="block text-xs font-medium text-gray-700">
                  Repair status
                </label>
                <select
                  id="master-repair-filter"
                  className="mt-1 rounded border p-2 text-sm"
                  value={repairFilter}
                  onChange={(event) => {
                    setPage(1)
                    setRepairFilter(event.target.value)
                  }}
                >
                  <option value="">All repairs</option>
                  <option value="OPEN">Open repairs</option>
                  <option value="QA_PENDING">QA pending</option>
                  <option value="READY">Ready for next generated file</option>
                  <option value="REEXPORTED">Re-exported</option>
                  <option value="CLOSED">Closed</option>
                </select>
              </div>
              <div>
                <label htmlFor="master-sort" className="block text-xs font-medium text-gray-700">
                  Sort records
                </label>
                <select
                  id="master-sort"
                  className="mt-1 rounded border p-2 text-sm"
                  value={sortBy}
                  onChange={(event) => setSortBy(event.target.value)}
                >
                  <option value="updatedAt">Newest feedback</option>
                  <option value="lastFeedbackAt">Feedback date</option>
                  <option value="clientName">Client name</option>
                  <option value="outcome">Outcome</option>
                </select>
              </div>
            </div>
            <div className="mt-3 overflow-auto">
              <table className="min-w-full text-sm">
                <thead className="border-b text-left text-xs uppercase text-gray-500">
                  <tr>
                    <th scope="col" className="p-2">Sale / client</th>
                    <th scope="col">Policy</th>
                    <th scope="col">Outcome</th>
                    <th scope="col">Call / callback</th>
                    <th scope="col">Provider reference</th>
                    <th scope="col">Feedback</th>
                    <th scope="col">Repair</th>
                    <th scope="col"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {master.records.map((record) => (
                    <tr key={record.saleId} className="border-b">
                      <td className="p-2">
                        <div>#{record.saleId} {record.clientName}</div>
                        <div className="text-xs text-gray-500">{record.cellphone || 'No cellphone'}</div>
                      </td>
                      <td>{record.policyNumber || '—'}</td>
                      <td>{record.outcome || 'PENDING'}</td>
                      <td>
                        {record.callOutcome || '—'}
                        {record.nextCallAt && (
                          <div className={callbackDue(record.nextCallAt) ? 'font-semibold text-red-700' : 'text-blue-700'}>
                            {new Date(record.nextCallAt).toLocaleString()}
                          </div>
                        )}
                      </td>
                      <td>{record.provider || '—'} {record.externalReference || ''}</td>
                      <td>{record.reason || '—'}</td>
                      <td>{record.repairStatus || (record.readyForReexport ? 'READY_FOR_REEXPORT' : '—')}</td>
                      <td>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void inspect(record.saleId)}
                          disabled={detailLoading}
                          aria-label={`View audit details for sale ${record.saleId}`}
                        >
                          Detail
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {!master.records.length && (
                    <tr>
                      <td colSpan={8} className="p-5 text-center text-sm text-gray-500">
                        No records match these filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex items-center justify-end gap-2 text-sm">
              <span>
                Page {master.pagination.page || 1} of {master.pagination.totalPages || 1}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={page <= 1 || refreshing}
                onClick={() => setPage((current) => current - 1)}
              >
                Previous
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={page >= (master.pagination.totalPages || 1) || refreshing}
                onClick={() => setPage((current) => current + 1)}
              >
                Next
              </Button>
            </div>
          </section>

          <section className={`rounded-xl border bg-white p-5 shadow-sm ${view === 'daily-export' || view === 'provider-feedback' ? 'hidden' : ''}`}>
            <h2 className="font-semibold">3. Bank-detail repair queue</h2>
            <p className="text-sm text-gray-600">
              A provider failure creates a repair for the sale’s call-centre agent. Only OPEN repairs can
              be edited or submitted to QA. QA_PENDING repairs are locked until an ADMIN or QA officer
              approves or returns them. READY_FOR_REEXPORT and REEXPORTED repairs await the next batch or
              provider feedback; provider success closes a repair.
            </p>
            <div className="mt-3 space-y-2">
              {openRepairs.map((repair) => (
                <div key={repair.id} className="rounded border p-3">
                  <b>#{repair.saleId} {repair.firstName} {repair.lastName}</b> — {repair.status}
                  {repair.reason && ` · ${repair.reason}`}
                  {repair.qaReason && <p className="mt-1 text-sm text-amber-900">QA reason: {repair.qaReason}</p>}
                  {repair.collectionMethod && (
                    <span className="ml-2 text-xs text-gray-600">
                      Collection: {repair.collectionMethod === 'PERSAL' ? 'Q-Link / Persal' : repair.collectionMethod}
                    </span>
                  )}
                  {repair.bankDetails && (
                    <span className="ml-2 text-xs">
                      Saved: {repair.bankDetails.bankName} {repair.bankDetails.accountLastFour}
                    </span>
                  )}
                  {!isOpenRepair(repair.status) && (
                    <p className="mt-1 text-xs text-amber-800">{waitingRepairMessage(repair.status)}</p>
                  )}
                  <Button
                    className="ml-3"
                    size="sm"
                    variant="outline"
                    onClick={() => void inspect(repair.saleId)}
                    disabled={detailLoading}
                    aria-label={`Open bank-detail repair ${repair.id}`}
                  >
                    {isOpenRepair(repair.status) ? 'Repair action' : 'View repair'}
                  </Button>
                </div>
              ))}
              {!openRepairs.length && <p className="text-sm text-gray-500">No bank-detail repairs.</p>}
            </div>
          </section>

          <section className={`rounded-xl border bg-white p-5 shadow-sm ${view === 'daily-export' || view === 'master-records' ? 'hidden' : ''}`}>
            <h2 className="font-semibold">Import history</h2>
            <div className="mt-2 overflow-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase text-gray-500">
                  <tr>
                    <th scope="col">Provider</th>
                    <th scope="col">Source</th>
                    <th scope="col">Rows</th>
                    <th scope="col">Committed</th>
                    <th scope="col">Hash</th>
                  </tr>
                </thead>
                <tbody>
                  {imports.map((item) => (
                    <tr key={item.id}>
                      <td>{item.provider}</td>
                      <td>{item.sourceName || '—'}</td>
                      <td>{item.rowCount}</td>
                      <td>{new Date(item.committedAt).toLocaleString()}</td>
                      <td className="font-mono text-xs">{String(item.contentHash).slice(0, 12)}…</td>
                    </tr>
                  ))}
                  {!imports.length && (
                    <tr>
                      <td colSpan={5} className="p-4 text-center text-sm text-gray-500">
                        No feedback imports yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {detailLoading && (
        <div role="status" aria-live="polite" className="fixed inset-x-4 bottom-4 z-40 mx-auto flex max-w-md items-center gap-2 rounded border bg-white p-3 text-sm shadow-lg">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Loading sale audit…
        </div>
      )}

      {detail && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="sale-feedback-title"
          aria-describedby="sale-feedback-description"
          className="fixed inset-0 z-50 overflow-auto bg-black/30 p-4"
        >
          <div className="mx-auto max-w-2xl rounded-xl bg-white p-5 shadow-xl">
            <div className="flex justify-between gap-3">
              <div>
                <h2 id="sale-feedback-title" className="font-bold">Sale feedback audit</h2>
                <p id="sale-feedback-description" className="text-sm text-gray-600">
                  Review provider feedback and, when assigned, repair bank details. Account and branch
                  values are cleared from this form after a successful save.
                </p>
              </div>
              <Button
                variant="ghost"
                onClick={() => {
                  setDetail(null)
                  setBank(emptyBank)
                  setResolution('')
                  setCustomerAuthorizationConfirmed(false)
                  setAuthorizationReference('')
                  setCallOutcome('')
                  setCallNotes('')
                  setNextCallAt('')
                }}
                aria-label="Close sale feedback audit"
              >
                Close
              </Button>
            </div>
            <h3 className="mt-3 text-sm font-semibold">Provider feedback history</h3>
            {detail.feedback.length ? (
              detail.feedback.map((feedback, index) => (
                <p key={`${feedback.provider}-${feedback.feedbackAt}-${index}`} className="border-b py-2 text-sm">
                  {feedback.provider} · {feedback.outcome} · {feedback.externalReference || 'no reference'} ·{' '}
                  {feedback.reason || '—'} · {new Date(feedback.feedbackAt).toLocaleString()}
                </p>
              ))
            ) : (
              <p className="text-sm text-gray-500">No feedback audit rows.</p>
            )}

            {detail.repairs.map((repair) => {
              const repairRecord: BankRepair = {
                id: repair.id,
                saleId: detail.saleId,
                assignedToId: repair.assignedToId ?? null,
                status: repair.status,
                reason: repair.reason,
                firstName: '',
                lastName: '',
                cellphone: repair.cellphone,
                policyNumber: repair.policyNumber || detail.policyNumber,
                callOutcome: repair.callOutcome,
                callNotes: repair.callNotes,
                nextCallAt: repair.nextCallAt,
                callHistory: repair.callHistory,
                authorizationReference: repair.authorizationReference,
                customerAuthorized: repair.customerAuthorized,
                submittedById: repair.submittedById,
                submittedAt: repair.submittedAt,
                qaReviewedById: repair.qaReviewedById,
                qaReviewedAt: repair.qaReviewedAt,
                qaReason: repair.qaReason,
              }
              const editable = isOpenRepair(repair.status)
              const saving = bankSaving === repair.id
              const resolvingRepair = resolving === repair.id
              return (
                <div key={repair.id} className="mt-4 rounded border p-3">
                  <h3 className="font-semibold">Repair #{repair.id}: {repair.status}</h3>
                  <div className="mt-2 grid gap-1 text-sm text-gray-700 sm:grid-cols-2">
                    <p><b>Cellphone:</b> {repair.cellphone || detail.cellphone || 'Not available'}</p>
                    <p><b>Policy:</b> {repair.policyNumber || detail.policyNumber || 'Not available'}</p>
                  </div>
                  <p className="text-sm">{repair.reason || 'Provider requires bank-detail repair.'}</p>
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
                  {repair.collectionMethod && (
                    <p className="mt-1 text-xs text-gray-600">
                      Collection method: {repair.collectionMethod === 'PERSAL' ? 'Q-Link / Persal' : repair.collectionMethod}
                    </p>
                  )}
                  {(repair.accountLastFour || repair.bankDetails?.accountLastFour) && (
                    <p className="mt-1 text-xs text-gray-600">
                      Saved secure record: {repair.bankName || repair.bankDetails?.bankName || 'Bank'}{' '}
                      {repair.accountLastFour || repair.bankDetails?.accountLastFour}
                    </p>
                  )}
                  {!editable && (
                    <>
                      <p className="mt-2 rounded bg-amber-50 p-2 text-sm text-amber-900" role="status">
                        {waitingRepairMessage(repair.status)}
                      </p>
                      {isQaReviewer && repair.status === 'QA_PENDING' && (
                        <QaDecisionPanel
                          repairId={repair.id}
                          busy={resolvingRepair}
                          onSubmit={(decision, reason) => void review(repair.id, decision, reason)}
                        />
                      )}
                    </>
                  )}
                  {repair.events.length > 0 && (
                    <div className="mt-3">
                      <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-600">Repair history</h4>
                      <ul className="mt-1 space-y-1 text-xs text-gray-600">
                        {repair.events.map((event, index) => (
                          <li key={`${event.event}-${event.eventAt || event.createdAt || index}`}>
                            {event.event}
                            {event.reason ? ` — ${event.reason}` : ''}
                            {event.authorizationReference ? ` — Authorization: ${event.authorizationReference}` : ''}
                            {(event.eventAt || event.createdAt) && ` · ${new Date(event.eventAt || event.createdAt || '').toLocaleString()}`}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {editable && (
                    <>
                      <div className="mt-3 rounded border border-blue-200 bg-blue-50 p-3">
                        <h4 className="font-semibold text-blue-950">1. Record the customer call</h4>
                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                          <div>
                            <label htmlFor={`detail-call-outcome-${repair.id}`} className="block text-sm font-medium text-gray-700">
                              Call outcome
                            </label>
                            <select
                              id={`detail-call-outcome-${repair.id}`}
                              className="mt-1 w-full rounded border p-2"
                              value={callOutcome}
                              onChange={(event) => {
                                const outcome = event.target.value as RepairCallOutcome | ''
                                setCallOutcome(outcome)
                                if (outcome !== 'CALL_BACK') setNextCallAt('')
                              }}
                              disabled={isBusy}
                            >
                              <option value="">Choose an outcome</option>
                              <option value="CONTACTED">CONTACTED — customer reached</option>
                              <option value="CALL_BACK">CALL_BACK — schedule another call</option>
                              <option value="DECLINED">DECLINED</option>
                              <option value="WRONG_NUMBER">WRONG_NUMBER</option>
                            </select>
                          </div>
                          <div>
                            <label htmlFor={`detail-next-call-${repair.id}`} className="block text-sm font-medium text-gray-700">
                              Next callback (required for CALL_BACK)
                            </label>
                            <input
                              id={`detail-next-call-${repair.id}`}
                              type="datetime-local"
                              className="mt-1 w-full rounded border p-2"
                              value={nextCallAt}
                              onChange={(event) => setNextCallAt(event.target.value)}
                              disabled={isBusy || callOutcome !== 'CALL_BACK'}
                            />
                          </div>
                        </div>
                        <label htmlFor={`detail-call-notes-${repair.id}`} className="mt-2 block text-sm font-medium text-gray-700">
                          Call notes
                        </label>
                        <textarea
                          id={`detail-call-notes-${repair.id}`}
                          className="mt-1 min-h-16 w-full rounded border p-2"
                          value={callNotes}
                          onChange={(event) => setCallNotes(event.target.value)}
                          disabled={isBusy}
                        />
                        <Button className="mt-2" variant="outline" onClick={() => void recordOutcome(repairRecord)} disabled={isBusy || !callOutcome || !callNotes.trim()}>
                          {callSaving === repair.id && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                          {callSaving === repair.id ? 'Saving call…' : 'Save call outcome'}
                        </Button>
                      </div>
                      {callOutcome !== 'CONTACTED' ? (
                        <p className="mt-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                          Bank details stay locked until the first call outcome is CONTACTED.
                        </p>
                      ) : (
                      <>
                      <div className="mt-3 grid gap-2 sm:grid-cols-2">
                        <div>
                          <label htmlFor={`detail-bank-name-${repair.id}`} className="block text-sm font-medium text-gray-700">
                            Bank name
                          </label>
                          <input
                            id={`detail-bank-name-${repair.id}`}
                            className="mt-1 w-full rounded border p-2"
                            autoComplete="organization"
                            value={bank.bankName}
                            onChange={(event) => setBank((current) => ({ ...current, bankName: event.target.value }))}
                          />
                        </div>
                        <div>
                          <label htmlFor={`detail-account-${repair.id}`} className="block text-sm font-medium text-gray-700">
                            Account number
                          </label>
                          <input
                            id={`detail-account-${repair.id}`}
                            className="mt-1 w-full rounded border p-2"
                            type="password"
                            inputMode="numeric"
                            autoComplete="off"
                            aria-describedby={`detail-bank-help-${repair.id}`}
                            value={bank.accountNumber}
                            onChange={(event) => setBank((current) => ({ ...current, accountNumber: event.target.value }))}
                          />
                        </div>
                        <div>
                          <label htmlFor={`detail-branch-${repair.id}`} className="block text-sm font-medium text-gray-700">
                            Branch code
                          </label>
                          <input
                            id={`detail-branch-${repair.id}`}
                            className="mt-1 w-full rounded border p-2"
                            inputMode="numeric"
                            autoComplete="off"
                            aria-describedby={`detail-bank-help-${repair.id}`}
                            value={bank.branchCode}
                            onChange={(event) => setBank((current) => ({ ...current, branchCode: event.target.value }))}
                          />
                        </div>
                        <div>
                          <label htmlFor={`detail-account-type-${repair.id}`} className="block text-sm font-medium text-gray-700">
                            Account type
                          </label>
                          <select
                            id={`detail-account-type-${repair.id}`}
                            className="mt-1 w-full rounded border p-2"
                            value={bank.accountType}
                            onChange={(event) => setBank((current) => ({ ...current, accountType: event.target.value as AccountType }))}
                          >
                            <option value="CHEQUE">Cheque</option>
                            <option value="SAVINGS">Savings</option>
                            <option value="TRANSMISSION">Transmission</option>
                          </select>
                        </div>
                      </div>
                      <p id={`detail-bank-help-${repair.id}`} className="mt-2 text-xs text-gray-500">
                        Account numbers must be 6–20 digits and branch codes 6–10 digits. Values are encrypted
                        for secure storage; only a masked account suffix remains visible after saving.
                      </p>
                      <label htmlFor={`detail-authorization-${repair.id}`} className="mt-2 block text-sm font-medium text-gray-700">
                        Authorization reference (call recording or mandate reference)
                      </label>
                      <input
                        id={`detail-authorization-${repair.id}`}
                        className="mt-1 w-full rounded border p-2"
                        value={authorizationReference}
                        onChange={(event) => setAuthorizationReference(event.target.value)}
                        disabled={isBusy}
                      />
                      <label className="mt-2 flex items-start gap-2 text-sm text-gray-700">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={customerAuthorizationConfirmed}
                          onChange={(event) => setCustomerAuthorizationConfirmed(event.target.checked)}
                          disabled={isBusy}
                        />
                        <span>I clearly confirmed the customer authorises debit-order collection and recorded that consent.</span>
                      </label>
                      <Button
                        className="mt-2"
                        variant="outline"
                        onClick={() => void saveBank(repairRecord, repair.id)}
                        disabled={saving || resolvingRepair || refreshing || !customerAuthorizationConfirmed || !authorizationReference.trim()}
                      >
                        {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                        {saving ? 'Saving…' : 'Save bank details (masked after save)'}
                      </Button>
                      <div className="mt-3">
                        <p
                          id={`detail-resolution-help-${repair.id}`}
                          className="rounded border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900"
                        >
                           Submit this repair to QA. Only QA approval can move it to READY_FOR_REEXPORT
                           and switch collection to debit order (Netcash).
                        </p>
                        <label htmlFor={`detail-resolution-${repair.id}`} className="mt-3 block text-sm font-medium text-gray-700">
                           Submission reason
                        </label>
                        <textarea
                          id={`detail-resolution-${repair.id}`}
                          aria-describedby={`detail-resolution-help-${repair.id}`}
                          className="mt-1 min-h-16 w-full rounded border p-2"
                           placeholder="Explain what was corrected and why it is ready for QA"
                          value={resolution}
                          onChange={(event) => setResolution(event.target.value)}
                        />
                        <label className="mt-2 flex items-start gap-2 text-sm text-gray-700">
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={customerAuthorizationConfirmed}
                            onChange={(event) => setCustomerAuthorizationConfirmed(event.target.checked)}
                          />
                           <span>I confirm the customer has clearly authorised debit-order collection.</span>
                        </label>
                        <Button
                          className="mt-2"
                          onClick={() => void resolve(repairRecord)}
                           disabled={saving || resolvingRepair || refreshing || !customerAuthorizationConfirmed || !authorizationReference.trim() || !repair.bankDetails && !repair.accountLastFour}
                        >
                          {resolvingRepair && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                           {resolvingRepair ? 'Submitting to QA…' : 'Submit to QA'}
                        </Button>
                      </div>
                      </>
                      )}
                    </>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

function Count({ label, value }: { label: string; value: number | undefined }) {
  return (
    <div className="rounded bg-gray-50 p-3">
      <div className="text-xl font-bold">{Number(value || 0).toLocaleString()}</div>
      <div className="text-xs text-gray-600">{label}</div>
    </div>
  )
}

function QaDecisionPanel({
  repairId,
  busy,
  onSubmit,
}: {
  repairId: number
  busy: boolean
  onSubmit: (decision: RepairQaDecision, reason: string) => void
}) {
  const [reason, setReason] = useState('')
  return (
    <div className="mt-3 rounded border border-violet-200 bg-violet-50 p-3">
      <h4 className="font-semibold text-violet-950">QA decision</h4>
      <label htmlFor={`detail-qa-reason-${repairId}`} className="mt-2 block text-sm font-medium text-gray-700">
        QA reason (required)
      </label>
      <textarea
        id={`detail-qa-reason-${repairId}`}
        className="mt-1 min-h-16 w-full rounded border p-2"
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        disabled={busy}
        placeholder="Explain the approval or correction required"
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <Button onClick={() => onSubmit('APPROVE', reason)} disabled={busy || !reason.trim()}>
          {busy ? 'Saving…' : 'Approve for re-export'}
        </Button>
        <Button variant="outline" onClick={() => onSubmit('RETURN', reason)} disabled={busy || !reason.trim()}>
          Return to agent
        </Button>
      </div>
    </div>
  )
}