import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertCircle, CheckCircle2, Database, Loader2, RefreshCw, ShieldAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/context/AuthContext'
import {
  commitRegisterPromotion,
  getRegisterPromotionPreview,
  getRegisterPromotionStatus,
  type RegisterPromotionPreview,
  type RegisterPromotionResult,
  type RegisterPromotionStatus,
} from '@/lib/api'

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

const count = (value: number) => value.toLocaleString()

export function RegisterPromotion() {
  const { user, loading: authLoading } = useAuth()
  const isAdmin = user?.role === 'ADMIN'
  const [status, setStatus] = useState<RegisterPromotionStatus | null>(null)
  const [preview, setPreview] = useState<RegisterPromotionPreview | null>(null)
  const [result, setResult] = useState<RegisterPromotionResult | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [loadingStatus, setLoadingStatus] = useState(true)
  const [action, setAction] = useState<'preview' | 'commit' | null>(null)
  const [error, setError] = useState('')

  const loadStatus = useCallback(async () => {
    if (!isAdmin) {
      setLoadingStatus(false)
      return
    }
    setLoadingStatus(true)
    setError('')
    try {
      setStatus(await getRegisterPromotionStatus())
    } catch (caught) {
      setError(message(caught, 'Operational import status could not be loaded.'))
    } finally {
      setLoadingStatus(false)
    }
  }, [isAdmin])

  useEffect(() => {
    if (!authLoading) void loadStatus()
  }, [authLoading, loadStatus])

  async function createPreview() {
    if (!isAdmin) return
    setAction('preview')
    setError('')
    setResult(null)
    try {
      setPreview(await getRegisterPromotionPreview())
      setConfirmed(false)
    } catch (caught) {
      setPreview(null)
      setConfirmed(false)
      setError(message(caught, 'The operational import preview could not be created.'))
    } finally {
      setAction(null)
    }
  }

  async function commit() {
    if (!isAdmin) return
    if (!preview || !confirmed) {
      setError('Create a current preview and explicitly confirm the unverified-record import.')
      return
    }
    setAction('commit')
    setError('')
    try {
      setResult(await commitRegisterPromotion(preview.fingerprint))
      setPreview(null)
      setConfirmed(false)
      await loadStatus()
    } catch (caught) {
      setPreview(null)
      setConfirmed(false)
      setError(`${message(caught, 'The operational import failed.')} The preview may be stale; create a new preview before trying again.`)
    } finally {
      setAction(null)
    }
  }

  return (
    <section className="mx-3 mt-5 overflow-hidden rounded-2xl border border-[#c9d9ed] bg-white shadow-sm sm:mx-5" aria-labelledby="register-promotion-title">
      <div className="border-b border-slate-200 bg-[linear-gradient(110deg,#f8fbff,#edf5ff)] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#dceafe] text-[#185ca8]"><Database className="h-5 w-5" /></div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="register-promotion-title" className="font-semibold text-[#182b44]">Populate native operational pages</h2>
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-800">
                  Register-backed operations — legacy disconnected
                </span>
              </div>
              <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-600">
                Promote eligible retained rows into Clients, Sales, Policies and Products. The source archive stays intact and no legacy sync is used.
              </p>
            </div>
          </div>
          {isAdmin ? <Button variant="outline" onClick={() => void createPreview()} disabled={action !== null}>
            {action === 'preview' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {preview ? 'Refresh preview' : 'Preview operational import'}
          </Button> : <span className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600">Admin approval required</span>}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <StatusMetric label="Register source rows" value={status?.sourceRows} loading={loadingStatus} />
          <StatusMetric label="Native clients" value={status?.clients} loading={loadingStatus} />
          <StatusMetric label="Imported sales · unverified" value={status?.importedSales} loading={loadingStatus} />
          <StatusMetric label="Imported policies · unverified" value={status?.importedPolicies} loading={loadingStatus} />
        </div>
      </div>

      <div className="space-y-4 p-5">
        {!authLoading && !isAdmin && (
          <p className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
            Register promotion status and actions are available to administrators. Archive search remains available below.
          </p>
        )}
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs leading-5 text-amber-950">
          <p className="flex items-center gap-2 font-bold"><ShieldAlert className="h-4 w-4" />Operational safeguards</p>
          <ul className="mt-2 grid list-disc gap-x-6 pl-5 md:grid-cols-2">
            <li>Clients are deduplicated by South African ID number.</li>
            <li>Imported sales are historical and unverified—not revenue or newly sold business.</li>
            <li>Policies require an exact source premium and date; they start PENDING unless confirmed cancelled.</li>
            <li><b>REGISTER-</b> values are internal references, not insurer policy numbers.</li>
            <li>Missing or ambiguous data stays in review and is not silently invented.</li>
            <li>No payments, earnings, messages, calls or legacy records are created.</li>
          </ul>
        </div>

        {error && <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><span>{error}</span></div>}

        {preview && (
          <div className="rounded-xl border border-slate-200">
            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-t-xl bg-slate-200 sm:grid-cols-3 lg:grid-cols-6">
              <PreviewMetric label="Eligible rows" value={preview.eligibleRows} />
              <PreviewMetric label="Clients to create" value={preview.clientsToCreate} />
              <PreviewMetric label="Products to create" value={preview.productsToCreate} />
              <PreviewMetric label="Sales to create" value={preview.salesToCreate} />
              <PreviewMetric label="Policies to create" value={preview.policiesToCreate} />
              <PreviewMetric label="Needs review" value={preview.reviewRows} emphasis />
            </div>
            <div className="space-y-3 p-4">
              <p className="text-xs text-slate-500">{count(preview.alreadyImported)} already imported · {count(preview.skippedRows)} skipped · {count(preview.sourceRows)} source rows assessed</p>
              {preview.warnings.length > 0 && (
                <details className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                  <summary className="cursor-pointer font-semibold">Import notes and validation details</summary>
                  <ul className="mt-2 list-disc space-y-1 pl-4">{preview.warnings.map((warning, index) => <li key={`${warning}-${index}`}>{warning}</li>)}</ul>
                </details>
              )}
              <label className="flex items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm font-medium text-slate-800">
                <input type="checkbox" className="mt-0.5 h-4 w-4 accent-primary" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
                I understand these are unverified register records and want to populate operational pages from this exact preview.
              </label>
              <Button onClick={() => void commit()} disabled={!confirmed || action !== null}>
                {action === 'commit' && <Loader2 className="h-4 w-4 animate-spin" />}
                Populate operational pages
              </Button>
            </div>
          </div>
        )}

        {result && (
          <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
            <p className="flex items-center gap-2 font-bold"><CheckCircle2 className="h-4 w-4" />Operational pages populated</p>
            <p className="mt-1">{count(result.clientsCreated)} clients, {count(result.productsCreated)} products, {count(result.salesCreated)} unverified sales and {count(result.policiesCreated)} pending policies created. {count(result.reviewRows)} imported rows need policy-data review; {count(result.skippedRows)} source entries were skipped and still need correction.</p>
            <div className="mt-3 flex flex-wrap gap-3 font-semibold text-primary">
              <Link to="/admin/clients">Clients</Link><Link to="/admin/sales">Sales</Link><Link to="/admin/policies">Policies</Link><Link to="/admin/products">Products</Link>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}

function StatusMetric({ label, value, loading }: { label: string; value?: number; loading: boolean }) {
  return <div className="rounded-lg border border-white bg-white/80 p-3"><p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{label}</p><p className="mt-1 text-xl font-bold text-[#182b44]">{loading ? '…' : value?.toLocaleString() ?? '—'}</p></div>
}

function PreviewMetric({ label, value, emphasis = false }: { label: string; value: number; emphasis?: boolean }) {
  return <div className={`bg-white p-3 ${emphasis ? 'text-amber-800' : 'text-slate-900'}`}><p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{label}</p><p className="mt-1 text-xl font-bold">{value.toLocaleString()}</p></div>
}