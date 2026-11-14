import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ShieldCheck, LockKeyhole, RefreshCw, FlaskConical } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { providerApi, type Journey, type Provider, type ProviderStatus, type Submission, type SubmissionDetail } from './provider-api'
import './provider-console.css'

const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Provider request failed. Please retry.'
const dateLabel = (value: string) => new Date(value).toLocaleString('en-ZA')

export default function ProviderConsole() {
  const [status, setStatus] = useState<ProviderStatus | null>(null)
  const [history, setHistory] = useState<Submission[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<SubmissionDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const detailSequence = useRef(0)
  const actionLock = useRef(false)
  const [provider, setProvider] = useState<Provider>('NETCASH')
  const [reference, setReference] = useState('')
  const [amount, setAmount] = useState('')
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7).replace('-', ''))
  const [saleId, setSaleId] = useState('')
  const [policyId, setPolicyId] = useState('')
  const [outcome, setOutcome] = useState<'accepted' | 'rejected' | 'timeout'>('accepted')
  const [csv, setCsv] = useState('reference,amountCents,status,errorCode\n')
  const [journeyProvider, setJourneyProvider] = useState<Provider>('NETCASH')
  const [journeyOutcome, setJourneyOutcome] = useState<'accepted' | 'rejected'>('accepted')
  const [journey, setJourney] = useState<Journey | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    const results = await Promise.allSettled([providerApi.status(), providerApi.submissions()])
    const failures: string[] = []
    if (results[0].status === 'fulfilled') setStatus(results[0].value)
    else failures.push(`Configuration: ${errorMessage(results[0].reason)}`)
    if (results[1].status === 'fulfilled') setHistory(results[1].value)
    else failures.push(`History: ${errorMessage(results[1].reason)}`)
    setLoadError(failures.join(' | '))
    setLoading(false)
  }, [])

  useEffect(() => { void load() }, [load])

  const openDetail = async (id: string) => {
    const sequence = ++detailSequence.current
    setSelectedId(id)
    setDetail(null)
    setDetailError('')
    setDetailLoading(true)
    setCsv('reference,amountCents,status,errorCode\n')
    try {
      const result = await providerApi.detail(id)
      if (sequence === detailSequence.current) setDetail(result)
    } catch (err) {
      if (sequence === detailSequence.current) setDetailError(errorMessage(err))
    } finally {
      if (sequence === detailSequence.current) setDetailLoading(false)
    }
  }

  const run = async (name: string, action: () => Promise<void>) => {
    if (actionLock.current) return
    actionLock.current = true
    setBusy(name)
    setError('')
    setNotice('')
    try { await action() } catch (err) { setError(errorMessage(err)) }
    finally { actionLock.current = false; setBusy('') }
  }

  const createDryRun = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run('dry-run', async () => {
      if (!/^[A-Z0-9]{1,40}$/.test(reference)) throw new Error('Reference must contain 1–40 uppercase letters or digits only. Spaces and punctuation are not allowed.')
      if (!Number.isSafeInteger(Number(amount)) || Number(amount) <= 0) throw new Error('Amount must be a positive whole number of cents.')
      if (!/^\d{4}(0[1-9]|1[0-2])$/.test(month)) throw new Error('Salary month must use YYYYMM with a valid month.')
      for (const [label, value] of [['Sale ID', saleId], ['Policy ID', policyId]]) {
        if (value && (!Number.isSafeInteger(Number(value)) || Number(value) <= 0)) throw new Error(`${label} must be a positive integer.`)
      }
      const result = await providerApi.dryRun({
        provider, reference, amountCents: Number(amount), salaryMonth: month,
        ...(saleId ? { saleId: Number(saleId) } : {}),
        ...(policyId ? { policyId: Number(policyId) } : {}),
      })
      setNotice(`Dry-run #${result.id} created. No money collected and no live delivery.`)
      await load()
      await openDetail(result.id)
    })
  }

  const updateSelected = (action: 'approve' | 'submit' | 'reconcile') => {
    if (!detail) return
    const id = detail.submission.id
    void run(action, async () => {
      if (action === 'approve') await providerApi.approve(id)
      if (action === 'submit') await providerApi.submit(id, outcome)
      if (action === 'reconcile') {
        if (csv.split(/\r?\n/)[0] !== 'reference,amountCents,status,errorCode') throw new Error('CSV must begin with the exact header: reference,amountCents,status,errorCode')
        if (csv.trim().split(/\r?\n/).length < 2) throw new Error('Add at least one mock reconciliation row.')
        await providerApi.reconcile(id, csv)
      }
      setNotice(`Batch #${id}: ${action === 'approve' ? 'approval recorded for this specific batch only' : action === 'submit' ? 'mock submission recorded; no live delivery' : 'mock reconciliation imported; not evidence of bank collection'}.`)
      await load()
      await openDetail(id)
    })
  }

  return (
    <section className="provider-console" aria-labelledby="provider-console-title">
      <header className="pc-header">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest"><FlaskConical size={15} /> Provider test workspace</p>
            <h2 id="provider-console-title" className="text-xl font-bold">Test the process. Never collect money.</h2>
            <p className="pc-copy mt-2">Netcash and Q-Link dry-runs, batch approval and an auditable mock collection journey.</p>
          </div>
          <span className="pc-tag flex items-center gap-2"><LockKeyhole size={13} /> LIVE DELIVERY BLOCKED</span>
        </div>
        <div className="pc-notice mt-4"><strong>Bank-format validation is NOT proof of account ownership.</strong> A valid format does not verify the account holder, mandate or authority to debit. Mock acceptance and “collected” CSV statuses do not mean any money moved.</div>
      </header>
      <div className="pc-body">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="flex items-center gap-2 font-semibold"><ShieldCheck size={18} /> Configuration readiness</h3>
          <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading || !!busy}><RefreshCw size={14} />{loading ? 'Refreshing…' : 'Refresh providers'}</Button>
        </div>
        {loadError && <div className="pc-error" role="alert">{loadError}<p className="mt-1">Use Refresh providers to retry. Do not assume readiness while unavailable.</p></div>}
        {loading ? <div className="pc-skeleton" role="status" aria-label="Loading provider readiness and history" /> : status && (
          <div className="pc-panel">
            <div className="flex flex-wrap gap-2">
              <span className="pc-tag">JWT: {status.jwtConfigured ? 'configured' : 'not configured'}</span>
              <span className="pc-tag">Live flag: {status.liveEnabled ? 'enabled' : 'disabled'}</span>
              <span className="pc-tag">Live available: {status.liveAvailable ? 'reported available; blocked in this workspace' : 'no'}</span>
            </div>
            <div className="pc-grid mt-4">
              {(['NETCASH', 'QLINK'] as const).map(name => <div key={name}><h4 className="mb-2 text-sm font-semibold">{name} missing configuration</h4>{status.missing[name].length ? <div className="flex flex-wrap gap-2">{status.missing[name].map(key => <code key={key} className="pc-tag">{key}</code>)}</div> : <p className="pc-copy">No missing names reported. This does not enable live delivery.</p>}</div>)}
            </div>
            {status.warnings.length > 0 && <ul className="pc-copy mt-4 list-inside list-disc">{status.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>}
          </div>
        )}
        <p className="pc-notice"><strong>Q-Link SFTP layout and connection are not configured.</strong> The canonical CSV below is mock-only, not a Q-Link production file or evidence of SFTP delivery. Configuration is managed server-side; do not enter secrets here.</p>
        <div className="pc-grid">
          <form className="pc-panel" onSubmit={createDryRun}>
            <h3 className="pc-title">01 / Create a dry-run</h3>
            <p className="pc-copy">Prepare a test record. Optional sale and policy IDs associate context only; this is not a collection instruction.</p>
            <div className="pc-fields">
              <label className="pc-label">Provider<select value={provider} onChange={e => setProvider(e.target.value as Provider)}><option value="NETCASH">Netcash</option><option value="QLINK">Q-Link</option></select></label>
              <label className="pc-label">Reference (1–40 uppercase letters or digits)<input required pattern="[A-Z0-9]{1,40}" maxLength={40} title="Use 1–40 uppercase letters A–Z or digits 0–9 only; no spaces or punctuation." value={reference} onChange={e => setReference(e.target.value)} placeholder="MOCKPAYROLL001" /></label>
              <label className="pc-label">Amount in cents<input required type="number" min="1" step="1" value={amount} onChange={e => setAmount(e.target.value)} placeholder="18750" /></label>
              <label className="pc-label">Salary month (YYYYMM)<input required pattern="[0-9]{4}(0[1-9]|1[0-2])" value={month} onChange={e => setMonth(e.target.value)} /></label>
              <label className="pc-label">Sale ID (optional)<input type="number" min="1" step="1" value={saleId} onChange={e => setSaleId(e.target.value)} /></label>
              <label className="pc-label">Policy ID (optional)<input type="number" min="1" step="1" value={policyId} onChange={e => setPolicyId(e.target.value)} /></label>
            </div>
            <Button type="submit" disabled={!!busy}>{busy === 'dry-run' ? 'Creating dry-run…' : 'Create mock dry-run'}</Button>
          </form>
          <div className="pc-panel">
            <h3 className="pc-title">Isolated mock journey</h3>
            <p className="pc-copy">Run a simulated journey with a new isolated mock record. No real sales are updated and no money is collected.</p>
            <div className="pc-fields">
              <label className="pc-label">Journey provider<select value={journeyProvider} onChange={e => setJourneyProvider(e.target.value as Provider)}><option value="NETCASH">Netcash</option><option value="QLINK">Q-Link</option></select></label>
              <label className="pc-label">Simulated outcome<select value={journeyOutcome} onChange={e => setJourneyOutcome(e.target.value as 'accepted' | 'rejected')}><option value="accepted">Accepted (mock)</option><option value="rejected">Rejected (mock)</option></select></label>
            </div>
            <Button variant="outline" disabled={!!busy} onClick={() => void run('journey', async () => {
              setJourney(null)
              const result = await providerApi.journey(journeyProvider, journeyOutcome)
              setJourney(result)
              setNotice(`Isolated mock journey #${result.submission.id} completed. No real sales updated.`)
              await load()
              await openDetail(result.submission.id)
            })}>{busy === 'journey' ? 'Running simulation…' : 'Run isolated mock journey'}</Button>
            {journey && <div className="mt-4" aria-live="polite"><p className="pc-copy"><strong>Mock record #{journey.submission.id}</strong> · {journey.submission.status}</p><p className="pc-copy">{journey.message}</p><ol className="mt-3 space-y-2">{journey.stages.map((stage, i) => <li key={i} className="flex flex-wrap justify-between gap-2 text-xs"><span>{i + 1}. {stage.stage}</span><span className="pc-tag">{stage.status}</span></li>)}</ol></div>}
          </div>
        </div>
        {busy && <p role="status" className="pc-copy">Processing {busy}. Please wait before starting another action.</p>}
        {error && <div className="pc-error" role="alert">{error}<p>Review the inputs and retry the action.</p></div>}
        {notice && <div className="pc-notice" role="status">{notice}</div>}
        <div>
          <h3 className="pc-title">02 / Submission history</h3>
          <p className="pc-copy mb-3">Select a specific batch to review its audit trail and controls. Status labels describe test processing, not real collection.</p>
          {loading ? <div className="pc-skeleton" aria-label="Loading submissions" /> : history.length === 0 ? <div className="pc-panel pc-copy">No submissions loaded. Create a dry-run or run an isolated mock journey to begin. If loading failed, refresh to retry.</div> : (
            <div className="pc-scroll"><table><thead><tr>{['Batch / key', 'Provider', 'Mode', 'Status', 'Created', 'Audit'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead><tbody>{history.map(item => <tr key={item.id}><td><strong>#{item.id}</strong><br /><code>{item.key}</code></td><td>{item.provider}</td><td>{item.mode}</td><td>{item.status}{item.errorCode && <div className="text-red-700">{item.errorCode}</div>}</td><td>{dateLabel(item.createdAt)}</td><td><Button variant="outline" size="sm" disabled={!!busy} onClick={() => void openDetail(item.id)}>{selectedId === item.id ? 'Review selected' : 'Review batch'}</Button></td></tr>)}</tbody></table></div>
          )}
        </div>
        {selectedId !== null && <div className="pc-panel">
          <h3 className="pc-title">03 / Batch #{selectedId} · detail & audit</h3>
          {detailLoading && <div className="pc-skeleton" role="status" aria-label="Loading batch audit" />}
          {detailError && <div className="pc-error" role="alert">{detailError}<div className="pc-actions"><Button size="sm" variant="outline" onClick={() => void openDetail(selectedId)}>Retry batch detail</Button></div></div>}
          {detail && <>
            <dl className="pc-fields">{Object.entries(detail.submission).map(([key, value]) => <div key={key} className="min-w-0"><dt className="pc-copy">{key}</dt><dd className="break-all font-mono text-xs">{value === null ? '—' : String(value)}</dd></div>)}</dl>
            <div className="pc-notice">Approval applies to batch #{detail.submission.id} only. It does not approve other batches or enable live collection.</div>
            <div className="pc-actions">
              <Button variant="outline" disabled={!!busy || detail.submission.mode.toLowerCase() === 'live'} onClick={() => {
                if (window.confirm(`Record approval for batch #${detail.submission.id} (${detail.submission.key}) only? This does not enable live delivery.`)) updateSelected('approve')
              }}>{busy === 'approve' ? 'Approving…' : `Approve batch #${detail.submission.id}`}</Button>
              <label className="pc-label">Mock submission outcome<select value={outcome} onChange={e => setOutcome(e.target.value as typeof outcome)}><option value="accepted">Accepted</option><option value="rejected">Rejected</option><option value="timeout">Timeout</option></select></label>
              <Button disabled={!!busy || detail.submission.mode.toLowerCase() === 'live'} onClick={() => updateSelected('submit')}>{busy === 'submit' ? 'Simulating…' : 'Submit in mock mode'}</Button>
              <Button disabled variant="outline"><LockKeyhole size={13} />Live submit unavailable</Button>
            </div>
            <div className="pc-grid mt-6">
              <div>
                <h4 className="pc-title">Mock-only reconciliation</h4>
                <p className="pc-copy mb-3">Paste canonical MOCK CSV using the exact header below. Status must be collected, unpaid or reversed. Amounts are positive integer cents. These are simulated results, not a bank statement.</p>
                <label className="pc-label">Canonical mock CSV<textarea rows={6} spellCheck={false} value={csv} onChange={e => setCsv(e.target.value)} className="font-mono" /></label>
                <div className="pc-actions"><Button variant="outline" disabled={!!busy || detail.submission.mode.toLowerCase() === 'live'} onClick={() => updateSelected('reconcile')}>{busy === 'reconcile' ? 'Importing mock CSV…' : 'Import mock reconciliation'}</Button></div>
              </div>
              <div>
                <h4 className="pc-title">Audit events</h4>
                {detail.events.length === 0 ? <p className="pc-copy">No audit events recorded for this submission yet.</p> : <ol className="space-y-3">{detail.events.map((event, i) => <li key={i}><p className="flex flex-wrap justify-between gap-2 text-xs"><strong>{event.kind}</strong><time>{dateLabel(event.createdAt)}</time></p><pre className="mt-2">{JSON.stringify(event.payload, null, 2) ?? 'No payload'}</pre></li>)}</ol>}
              </div>
            </div>
          </>}
        </div>}
      </div>
    </section>
  )
}
