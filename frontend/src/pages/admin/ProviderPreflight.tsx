import { useState } from 'react'

type Result = {
  provider: string; saleId: number; configurationStatus: string;
  initialSaleChecksPassed: boolean; saleBlockers: string[];
  submissionBlockers: string[]; uncheckedRequirements: string[];
}

export default function ProviderPreflight() {
  const [netcash, setNetcash] = useState('')
  const [qlink, setQlink] = useState('')
  const [results, setResults] = useState<Result[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <section className="rounded-xl border border-gray-200 bg-white p-5 space-y-3">
    <h2 className="font-semibold text-gray-900">Two-client provider preflight</h2>
    <p className="text-sm text-gray-600">Check one native debit-order sale and one PERSAL sale. This only reads existing records; it does not export, upload, collect money or send documents. Live submission remains unavailable pending approved provider specifications and test access.</p>
    <form className="flex flex-wrap items-end gap-3" onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError(''); setResults([])
      try {
        const response = await fetch('/api/integrations/providers/preflight', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('ambassador_token') ?? ''}` },
          body: JSON.stringify({ netcashSaleId: Number(netcash), qlinkSaleId: Number(qlink) }),
        })
        const body = await response.json()
        if (!response.ok || !body.success) throw new Error(body.error || 'Readiness check failed.')
        setResults(body.data.results)
      } catch (err) { setError(err instanceof Error ? err.message : 'Readiness check failed.') }
      finally { setBusy(false) }
    }}>
      <label className="text-sm">Netcash sale ID
        <input required type="number" min="1" max="2147483647" step="1" value={netcash}
          onChange={e => { setNetcash(e.target.value); setResults([]) }} className="block rounded border p-2" />
      </label>
      <label className="text-sm">PERSAL sale ID
        <input required type="number" min="1" max="2147483647" step="1" value={qlink}
          onChange={e => { setQlink(e.target.value); setResults([]) }} className="block rounded border p-2" />
      </label>
      <button disabled={busy} className="rounded bg-blue-700 px-4 py-2 text-sm text-white disabled:opacity-50">{busy ? 'Checking…' : 'Check readiness — no sending'}</button>
    </form>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <div aria-live="polite" className="space-y-3">
      {results.map(result => <div key={result.provider} className="rounded border p-3 text-sm">
        <h3 className="font-semibold">{result.provider} · Sale {result.saleId}</h3>
        <p>Configuration: {result.configurationStatus} · Initial sale checks: {result.initialSaleChecksPassed ? 'Passed' : 'Blocked'}</p>
        <p className="font-medium text-amber-800">Submission blocked — no provider contacted</p>
        <ul className="list-disc pl-5">{[...result.saleBlockers, ...result.submissionBlockers].map(text => <li key={text}>{text}</li>)}</ul>
        <p className="mt-2 font-medium">Still requires validation:</p>
        <ul className="list-disc pl-5">{result.uncheckedRequirements.map(text => <li key={text}>{text}</li>)}</ul>
      </div>)}
    </div>
  </section>
}