import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertCircle, RefreshCw } from 'lucide-react'
import { getPipelineSummary, type PipelineSummary } from '@/lib/pipelineApi'
import { Button } from '@/components/ui/button'

const steps = [
  ['captured', 'Sales captured', '/admin/sales'],
  ['qaPending', 'Awaiting QA', '/admin/qa'],
  ['qaApproved', 'QA approved', '/admin/qa'],
  ['readyForExport', 'T status ready for export', '/admin/daily-export'],
  ['filesGenerated', 'Daily files generated', '/admin/daily-export'],
  ['awaitingFeedback', 'Awaiting provider feedback', '/admin/provider-feedback'],
  ['providerSuccess', 'Provider reported SUCCESS', '/admin/master-records'],
  ['providerFailure', 'Provider reported FAILURE', '/admin/provider-feedback'],
  ['masterRecords', 'Live master records', '/admin/master-records'],
] as const

export default function PipelineAnalytics({ overview = false }: { overview?: boolean }) {
  const [data, setData] = useState<PipelineSummary | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const load = useCallback(async () => {
    setLoading(true); setError('')
    try { setData(await getPipelineSummary()) } catch (err) { setError(err instanceof Error ? err.message : 'Pipeline data is unavailable.') }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])
  const visibleSteps = overview ? steps.slice(0, 6) : steps
  return (
    <div className="space-y-6 p-6 lg:p-8 animate-fade-in bg-gray-50/50 min-h-full">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-gray-200 pb-4">
        <div><p className="text-[10px] font-bold uppercase tracking-[.2em] text-primary">LifeSaver operations workspace</p>
          <h1 className="mt-1 text-2xl font-black tracking-tight text-gray-900">{overview ? 'Operations Overview' : 'Pipeline Analytics'}</h1>
          <p className="mt-1 text-sm text-gray-500">Native operational sales only. Stages overlap; they are not conversion rates.</p>
        </div>
        <Button variant="outline" onClick={() => void load()} disabled={loading}><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />Refresh</Button>
      </header>
      {error && <div role="alert" className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900"><AlertCircle className="h-4 w-4" />{error}<Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button></div>}
      {loading && !data && <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-28 animate-pulse rounded-xl bg-gray-200" />)}</div>}
      {data && <><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {visibleSteps.map(([key, label, to], index) => <Link key={key} to={to} className="group rounded-xl border border-gray-200 bg-white p-4 shadow-sm transition hover:border-primary/50">
          <p className="text-[10px] font-bold tracking-widest text-gray-400">STEP {index + 1}</p><p className="mt-2 text-sm font-bold text-gray-700">{label}</p><p className="mt-2 text-3xl font-black text-gray-900">{data.stages[key].toLocaleString()}</p>
        </Link>)}
      </div>
      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm"><div className="flex items-center justify-between"><h2 className="text-sm font-black text-gray-900">Provider feedback position</h2><span className="text-xs text-gray-500">Updated {new Date(data.generatedAt).toLocaleString('en-ZA')}</span></div>
        <div className="mt-4 grid gap-3 md:grid-cols-2">{data.providers.map(provider => <div key={provider.provider} className="rounded-lg bg-gray-50 p-4"><p className="font-bold text-gray-800">{provider.provider === 'QLINK' ? 'Guardrisk (Q-Link)' : provider.label}</p><div className="mt-3 grid grid-cols-4 gap-2 text-center text-xs"><Metric label="Total" value={provider.total}/><Metric label="Awaiting" value={provider.pending}/><Metric label="SUCCESS" value={provider.success}/><Metric label="FAILURE" value={provider.failure}/></div></div>)}</div>
        {data.notices.length > 0 && <ul className="mt-4 space-y-1 text-xs text-gray-500">{data.notices.map(notice => <li key={notice}>{notice}</li>)}</ul>}
      </section>
      {overview && <Link to="/admin/analytics" className="inline-flex text-sm font-bold text-primary hover:underline">Review full pipeline analytics</Link>}</>}
    </div>
  )
}
function Metric({ label, value }: { label: string; value: number }) { return <div><p className="font-black text-gray-900">{value.toLocaleString()}</p><p className="mt-1 text-[10px] uppercase text-gray-500">{label}</p></div> }