import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, ClipboardCheck, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/context/AuthContext'
import {
  applyRegisterCorrections,
  getRegisterCorrections,
  type RegisterCorrectionItem,
  type RegisterCorrectionStatus,
} from '@/lib/api'

const registerName = (type: RegisterCorrectionItem['registerType']) => type === 'LIFESAVER_24' ? 'LifeSaver 24' : 'Legal'

function correctionSummary(item: RegisterCorrectionItem) {
  const changes: string[] = []
  if (item.salesAgent) changes.push(`Sales agent: ${item.salesAgent}`)
  if (item.identityType) changes.push(`Identity type: ${item.identityType === 'PASSPORT' ? 'Passport' : item.identityType}`)
  if (item.confirmedStatus) changes.push(`Confirmed register status: ${item.confirmedStatus}`)
  return changes
}

function message(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'Confirmed corrections could not be loaded.'
}

export function RegisterCorrections({ onApplied }: { onApplied?: () => void | Promise<void> }) {
  const { user, loading: authLoading } = useAuth()
  const isAdmin = user?.role === 'ADMIN'
  const [status, setStatus] = useState<RegisterCorrectionStatus | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const load = useCallback(async () => {
    if (!isAdmin) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      setStatus(await getRegisterCorrections())
    } catch (caught) {
      setError(message(caught))
    } finally {
      setLoading(false)
    }
  }, [isAdmin])

  useEffect(() => {
    if (!authLoading) void load()
  }, [authLoading, load])

  async function apply() {
    if (!isAdmin || !confirmed || !status?.pendingCount) return
    setApplying(true)
    setError('')
    setSuccess('')
    try {
      const updated = await applyRegisterCorrections()
      setStatus(updated)
      setConfirmed(false)
      setSuccess('Confirmed corrections applied. Refresh the operational import preview before the next population run because its fingerprint has changed.')
      await onApplied?.()
    } catch (caught) {
      setError(message(caught))
    } finally {
      setApplying(false)
    }
  }

  if (!authLoading && !isAdmin) return null

  return (
    <section className="mx-3 mt-5 overflow-hidden rounded-2xl border border-[#c9d9ed] bg-white shadow-sm sm:mx-5" aria-labelledby="register-corrections-title">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 bg-[linear-gradient(110deg,#fbfdff,#f2f7fd)] p-5">
        <div className="flex gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#e4eefb] text-[#185ca8]">
            <ClipboardCheck className="h-5 w-5" />
          </div>
          <div>
            <h2 id="register-corrections-title" className="font-semibold text-[#182b44]">Confirmed register corrections</h2>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-600">
              Apply administrator-confirmed evidence without changing the preserved original workbook rows.
            </p>
          </div>
        </div>
        <Button variant="outline" onClick={() => void load()} disabled={loading || applying}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Refresh
        </Button>
      </div>

      <div className="space-y-4 p-5">
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950">
          Confirmed ACTIVE or CANCELLED values describe historical register evidence. The cancelled duplicate is also cancelled in native operations; an ACTIVE source confirmation alone does not activate native cover or collections. Applying corrections creates no payments, commissions or earnings. A confirmed passport remains classified for identity review; passport-based native client import is not yet supported.
        </p>
        {error && <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}
        {success && <div role="status" className="flex gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{success}</div>}

        {loading && !status ? (
          <div className="rounded-lg border border-slate-200 p-5 text-center text-sm text-slate-500">Loading confirmed corrections…</div>
        ) : status && (
          <>
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead className="bg-slate-100 text-xs font-bold uppercase tracking-wide text-slate-600">
                  <tr><th className="p-3">Source row</th><th className="p-3">Confirmed correction</th><th className="p-3">Note</th><th className="p-3">State</th></tr>
                </thead>
                <tbody>
                  {status.items.map((item) => (
                    <tr className="border-t border-slate-200 align-top even:bg-slate-50/60" key={item.sourceRowId}>
                      <td className="p-3 font-medium text-slate-800">{registerName(item.registerType)} · {item.sourceSheet} · row {item.sourceRowNumber}</td>
                      <td className="p-3">
                        <ul className="space-y-1">{correctionSummary(item).map((change) => <li key={change}>{change}</li>)}</ul>
                      </td>
                      <td className="p-3 text-slate-600">{item.note || '—'}</td>
                      <td className="p-3"><span className={`rounded-full px-2 py-1 text-xs font-bold ${item.applied ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>{item.applied ? 'Applied' : 'Pending'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-slate-500">{status.appliedCount.toLocaleString()} applied · {status.pendingCount.toLocaleString()} pending</p>
            {status.pendingCount > 0 && (
              <div className="space-y-3">
                <label className="flex items-start gap-2 rounded-lg border border-slate-200 p-3 text-sm font-medium text-slate-800">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 accent-primary" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
                  I confirm these corrections reflect the supplied register evidence and understand that the original source rows remain unchanged.
                </label>
                <Button onClick={() => void apply()} disabled={!confirmed || applying}>
                  {applying && <Loader2 className="h-4 w-4 animate-spin" />}
                  Apply confirmed corrections
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  )
}