import { FormEvent, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertCircle, Archive, Bot, ExternalLink, Loader2, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { askRegisters, getRegisterAiStatus, type RegisterAiAnswer, type RegisterAiMode, type RegisterAiStatus } from '@/lib/api'

const modeCopy: Record<RegisterAiMode, { title: string; hint: string }> = {
  AUTO: { title: 'Auto', hint: 'Chooses a read-only historical archive analysis.' },
  REGISTER_ANALYST: { title: 'Register analyst', hint: 'Counts, source-label breakdowns and historical premium cells.' },
  RECORD_RESEARCHER: { title: 'Record researcher', hint: 'Finds matching retained source records; identifiers are resolved locally.' },
  DATA_QUALITY: { title: 'Data quality', hint: 'Checks preserved missing, duplicate and malformed historical data flags.' },
}

function errorMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'The archive question could not be completed.'
}

export default function AskRegisters() {
  const [status, setStatus] = useState<RegisterAiStatus | null>(null)
  const [question, setQuestion] = useState('')
  const [mode, setMode] = useState<RegisterAiMode>('AUTO')
  const [answer, setAnswer] = useState<RegisterAiAnswer | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    getRegisterAiStatus().then(setStatus).catch((reason) => setError(errorMessage(reason)))
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!question.trim() || loading) return
    setLoading(true)
    setError('')
    setAnswer(null)
    try {
      const result = await askRegisters(question.trim(), mode)
      setAnswer(result.answer)
      if (result.synthesisError) setError(result.synthesisError)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-primary">Admin archive</p>
          <h1 className="text-2xl font-bold">Ask Registers</h1>
          <p className="mt-1 max-w-3xl text-sm text-gray-600">Retrieval-grounded questions over retained historical master-register DATA rows. Results are not live policy, collection, sales, or earnings status.</p>
        </div>
        <Button asChild variant="outline"><Link to="/admin/master-registers"><Archive className="h-4 w-4" />Open Master Registers</Link></Button>
      </header>

      <section className={`rounded-xl border p-4 text-sm ${status?.configured ? 'border-blue-200 bg-blue-50 text-blue-950' : 'border-amber-200 bg-amber-50 text-amber-950'}`}>
        <div className="flex gap-3">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <b>{status?.configured ? `${status.provider} configured` : 'Register AI configuration required'}</b>
            <p className="mt-1">{status?.message || 'Checking server-only AI configuration…'}</p>
            {status?.configured && <p className="mt-1 text-xs">Model: {status.model}. AI selects a permitted query and supporting facts; all counts and evidence are computed on the server.</p>}
          </div>
        </div>
      </section>

      {error && <div role="alert" className="flex gap-2 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-900"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /><span>{error}</span></div>}

      <form onSubmit={submit} className="rounded-xl border bg-white p-5 shadow-sm">
        <div className="flex items-center gap-2"><Bot className="h-5 w-5 text-primary" /><h2 className="font-semibold">Read-only historical question</h2></div>
        <p className="mt-1 text-sm text-gray-600">Do not paste customer records. IDs, phones, email and account-like numbers are redacted before any planning request. The archive is never sent as a workbook or raw record to AI.</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-4">
          {(Object.keys(modeCopy) as RegisterAiMode[]).map((item) => (
            <button key={item} type="button" onClick={() => setMode(item)} className={`rounded-lg border p-3 text-left text-sm ${mode === item ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-gray-200 hover:bg-gray-50'}`}>
              <b>{modeCopy[item].title}</b><span className="mt-1 block text-xs text-gray-600">{modeCopy[item].hint}</span>
            </button>
          ))}
        </div>
        <label className="mt-4 block text-sm font-medium">Question
          <textarea value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={1200} required rows={4} className="mt-1 block w-full rounded border p-3 font-normal" placeholder="Example: Count retained records by product on the January 2026 sheet." />
        </label>
        <div className="mt-3 flex items-center justify-between gap-3"><span className="text-xs text-gray-500">{question.length}/1200</span><Button type="submit" disabled={!status?.configured || loading || question.trim().length < 3}>{loading && <Loader2 className="h-4 w-4 animate-spin" />}{loading ? 'Retrieving historical evidence…' : 'Ask archive'}</Button></div>
      </form>

      {answer && <section className="rounded-xl border bg-white p-5 shadow-sm">
        <h2 className="font-semibold">{error ? 'Server-computed historical evidence' : 'Grounded answer'}</h2>
        <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-gray-800">{answer.answer}</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <Fact label="Matching historical DATA rows" value={answer.provenance.dataRowsMatched.toLocaleString()} />
          <Fact label="Archived imports represented" value={answer.provenance.imports.toLocaleString()} />
          <Fact label="Evidence scope" value={answer.provenance.sampleOnly ? 'Bounded cited sample' : 'All matching rows cited'} />
        </div>
        <details className="mt-4 rounded border bg-gray-50 p-3 text-sm"><summary className="cursor-pointer font-medium">Server-computed facts and approved plan</summary><pre className="mt-3 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify({ facts: answer.facts, plan: answer.plan }, null, 2)}</pre></details>
        <div className="mt-4 rounded border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950"><b>Provenance and sample disclaimer.</b> {answer.provenance.historicalNotice}</div>
        <h3 className="mt-5 font-semibold">Validated source-row samples (not aggregate evidence)</h3>
        <ol className="mt-2 space-y-2">
          {answer.citations.map((item) => <li key={item.number} className="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm"><span><b>[{item.number}]</b> {item.registerType === 'LIFESAVER_24' ? 'LifeSaver 24' : 'Legal'} · source sheet <b>{item.sourceSheet}</b> · row {item.sourceRowNumber}</span><Button asChild size="sm" variant="outline"><Link to={`/admin/master-registers?rowId=${item.rowId}`}>Open retained row <ExternalLink className="h-3.5 w-3.5" /></Link></Button></li>)}
        </ol>
      </section>}
    </main>
  )
}

function Fact({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg bg-gray-50 p-3"><div className="text-lg font-bold">{value}</div><div className="text-xs text-gray-600">{label}</div></div>
}