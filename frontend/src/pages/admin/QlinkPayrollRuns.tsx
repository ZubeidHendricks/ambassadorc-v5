import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Download, Loader2, RefreshCw, Send, Trash2, Upload } from 'lucide-react'
import {
  approveQlinkRun, createQlinkRuns, deleteQlinkRun, downloadQlinkRunResults, getQlinkLiveStatus, getQlinkRun, listQlinkRuns,
  resolveQlinkItem, sendQlinkRun, type QlinkItemStatus, type QlinkRun, type QlinkRunItem,
} from '@/lib/api'

const TEMPLATE = `employee_number,reference,surname,initials,id_number,change,current_premium,new_premium,inflation
84050039,LHF0000046,SURNAME,AB,8911115800080,increase,249.00,259.00,Y
82833826,LHF0000025,SURNAME,CD,7603195800081,cancel,249.00,,
`

const statusStyle: Record<QlinkItemStatus, string> = {
  invalid: 'bg-[#fdecec] text-[#9a3434]',
  ready: 'bg-[#e8f0fb] text-[#1f5eaa]',
  sending: 'bg-[#fff6dd] text-[#8a6100]',
  accepted: 'bg-[#e3f5ea] text-[#1d6b3c]',
  rejected: 'bg-[#fdecec] text-[#9a3434]',
  unknown: 'bg-[#fff1d6] text-[#8a4b00]',
}
const statusLabel: Record<QlinkItemStatus, string> = {
  invalid: 'Needs fixing', ready: 'Ready', sending: 'Sending', accepted: 'Accepted', rejected: 'Rejected', unknown: 'Unclear — check portal',
}
// Payrolls Q-Link has confirmed for Cortex; others stay as drafts (mirrors the server rule).
const CONFIRMED_PAYROLLS = ['1']
const payrollLabel = (p: string) => (p === '1' ? 'PERSAL (1)' : `Payroll ${p}`)

async function fileToBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

const rands = (c: number | null) => (c == null ? '—' : `R ${(c / 100).toFixed(2)}`)

function nextSalaryMonth() {
  const d = new Date()
  d.setMonth(d.getMonth() + 1)
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`
}

export default function QlinkPayrollRuns() {
  const [runs, setRuns] = useState<QlinkRun[]>([])
  const [selected, setSelected] = useState<{ run: QlinkRun; items: QlinkRunItem[] } | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [month, setMonth] = useState(nextSalaryMonth())
  const [file, setFile] = useState<File | null>(null)
  const [inflation, setInflation] = useState(false)
  const [live, setLive] = useState<{ enabled: boolean; credentials: boolean } | null>(null)

  const loadRuns = useCallback(async () => {
    try { setRuns(await listQlinkRuns()); setError('') }
    catch (e) { setError(e instanceof Error ? e.message : 'Runs could not be loaded.') }
    finally { setLoading(false) }
  }, [])
  const open = useCallback(async (id: string) => {
    try { setSelected(await getQlinkRun(id)) }
    catch (e) { setError(e instanceof Error ? e.message : 'Run could not be loaded.') }
  }, [])

  useEffect(() => { void loadRuns(); getQlinkLiveStatus().then(setLive).catch(() => setLive(null)) }, [loadRuns])
  const liveReady = !!live?.enabled && !!live?.credentials
  const liveReason = !live?.credentials ? 'The live Q-Link login is not saved.'
    : !live?.enabled ? 'Live sending is switched off. Ask to switch it on when you are ready to send.' : ''
  // Poll while a run is sending.
  useEffect(() => {
    if (selected?.run.status !== 'sending') return
    const t = setInterval(() => { void open(selected.run.id); void loadRuns() }, 2500)
    return () => clearInterval(t)
  }, [selected?.run.status, selected?.run.id, open, loadRuns])

  async function act(label: string, fn: () => Promise<unknown>) {
    setBusy(label); setError('')
    try { await fn() } catch (e) { setError(e instanceof Error ? e.message : 'Action failed.') }
    finally { setBusy('') }
  }

  const upload = () => act('upload', async () => {
    if (!file) throw new Error('Choose a CSV or Excel file first.')
    const isExcel = /\.xlsx$/i.test(file.name)
    if (/\.xls$/i.test(file.name)) throw new Error('Save the workbook as .xlsx and upload it again.')
    const created = await createQlinkRuns(name.trim() || file.name.replace(/\.[^.]+$/, ''), month,
      isExcel ? { workbookBase64: await fileToBase64(file) } : { content: await file.text() }, inflation)
    setSelected(created[0] ?? null); setFile(null); setName(''); setInflation(false); await loadRuns()
  })

  const items = selected?.items ?? []
  const count = (s: QlinkItemStatus) => items.filter(i => i.status === s).length

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#cddceb] bg-[#eff6fd] px-4 py-3 text-sm text-[#355879]">
        <strong className="font-semibold text-[#254b70]">PERSAL premium changes and cancellations through Q-Link.</strong>{' '}
        Upload the member list, fix any flagged lines, approve for the test server or for live payroll, then send. Each line goes to
        Q-Link once; if the reply is unclear it is never resent automatically. Live approval also sets aside placeholder or mistyped ID
        numbers and lines already sent live for the same month.{' '}
        {liveReady ? <strong className="text-[#8a3434]">Live sending is switched on.</strong>
          : <strong>Live sending is locked. {liveReason}</strong>}
      </div>

      {error && <div role="alert" className="flex items-start gap-2 rounded-xl border border-[#edc8c8] bg-[#fff8f8] px-4 py-3 text-sm text-[#8a3434]"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}

      <section className="rounded-xl border border-[#cdd9e6] bg-white p-4">
        <h3 className="text-sm font-semibold text-[#1f3b5a]">New run</h3>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-xs font-medium text-slate-600">Run name
            <input value={name} onChange={e => setName(e.target.value)} placeholder="January 2027 increase" maxLength={80}
              className="mt-1 block h-9 w-56 rounded-lg border border-[#cdd9e6] px-2 text-sm" />
          </label>
          <label className="text-xs font-medium text-slate-600">Salary month (CCYYMM)
            <input value={month} onChange={e => setMonth(e.target.value.replace(/\D/g, '').slice(0, 6))}
              className="mt-1 block h-9 w-32 rounded-lg border border-[#cdd9e6] px-2 text-sm" />
          </label>
          <label className="text-xs font-medium text-slate-600">Member list (CSV or Excel)
            <input type="file" accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={e => setFile(e.target.files?.[0] ?? null)}
              className="mt-1 block text-sm file:mr-2 file:rounded-lg file:border-0 file:bg-[#e8f0fb] file:px-3 file:py-2 file:text-xs file:font-semibold file:text-[#1f5eaa]" />
          </label>
          <label className="flex max-w-xs items-start gap-2 text-xs text-slate-600">
            <input type="checkbox" checked={inflation} onChange={e => setInflation(e.target.checked)} className="mt-0.5" />
            <span>Annual inflation increases. Applies the inflation flag to every premium change when the file has no inflation column (Q-Link limit: 15% or R10, whichever is higher).</span>
          </label>
          <button type="button" disabled={!!busy || !file} onClick={() => void upload()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#185ca8] px-4 text-sm font-semibold text-white disabled:opacity-50">
            {busy === 'upload' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}Check list
          </button>
          <a download="qlink-run-template.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`}
            className="text-xs font-semibold text-[#1f5eaa] underline">Download template</a>
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Columns: employee_number, reference, surname, initials, id_number, change (increase / cancel), current_premium, new_premium,
          optional inflation (Y/N) and deduction_type (defaults to 0201). Blank names or ID numbers are filled from the imported
          registers when the PERSAL number and reference match exactly one person. Q-Link's own layout (Type, Empl.no., Surname,
          Initials, ID no., Ref.no., Amount in cents, Start Date, Ded.Type) is also accepted. In an Excel workbook each sheet becomes
          its own run, and the payroll is taken from the number at the end of the sheet name (e.g. PERSAL_0001, PERSAL_BMA_94).
        </p>
      </section>

      <section className="overflow-x-auto rounded-xl border border-[#cdd9e6] bg-white">
        <table className="w-full border-collapse text-sm">
          <thead><tr className="bg-[#f2f6fb] text-left text-xs uppercase tracking-wide text-slate-600">
            {['Run', 'Payroll', 'Salary month', 'Target', 'Status', 'Ready', 'Accepted', 'Rejected', 'Unclear', 'Needs fixing', ''].map(h =>
              <th key={h} className="border border-[#d7e1eb] px-3 py-2">{h}</th>)}
          </tr></thead>
          <tbody>
            {loading ? <tr><td colSpan={11} className="border border-[#d7e1eb] px-3 py-6 text-center text-slate-500"><Loader2 className="mx-auto h-4 w-4 animate-spin" /></td></tr>
              : runs.length === 0 ? <tr><td colSpan={11} className="border border-[#d7e1eb] px-3 py-6 text-center text-slate-500">No runs yet.</td></tr>
              : runs.map(r => (
                <tr key={r.id} className={selected?.run.id === r.id ? 'bg-[#f5f9ff]' : ''}>
                  <td className="border border-[#d7e1eb] px-3 py-2 font-medium">{r.name}</td>
                  <td className="border border-[#d7e1eb] px-3 py-2 whitespace-nowrap">{payrollLabel(r.payroll)}</td>
                  <td className="border border-[#d7e1eb] px-3 py-2">{r.salaryMonth}</td>
                  <td className="border border-[#d7e1eb] px-3 py-2">{r.status === 'draft' ? '—' : r.target === 'QA' ? 'Test server' : <strong className="text-[#9a3434]">Live payroll</strong>}</td>
                  <td className="border border-[#d7e1eb] px-3 py-2 capitalize">{r.status}</td>
                  {(['ready', 'accepted', 'rejected', 'unknown', 'invalid'] as QlinkItemStatus[]).map(s =>
                    <td key={s} className="border border-[#d7e1eb] px-3 py-2 text-right tabular-nums">{r.counts?.[s] ?? 0}</td>)}
                  <td className="border border-[#d7e1eb] px-3 py-2"><button type="button" onClick={() => void open(r.id)} className="text-xs font-semibold text-[#1f5eaa] underline">Open</button></td>
                </tr>))}
          </tbody>
        </table>
      </section>

      {selected && (
        <section className="rounded-xl border border-[#cdd9e6] bg-white">
          <div className="flex flex-wrap items-center gap-3 border-b border-[#d7e1eb] px-4 py-3">
            <div className="mr-auto">
              <h3 className="text-sm font-semibold text-[#1f3b5a]">{selected.run.name} · {payrollLabel(selected.run.payroll)} · salary month {selected.run.salaryMonth}</h3>
              <p className="text-xs text-slate-500">
                {count('ready')} ready · {items.filter(i => i.response?.warnings?.length).length} with warnings · {count('accepted')} accepted · {count('rejected')} rejected · {count('unknown') + count('sending')} unclear · {count('invalid')} need fixing
              </p>
            </div>
            <button type="button" onClick={() => void open(selected.run.id)} className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#cdd9e6] px-3 text-xs font-semibold text-slate-600"><RefreshCw className="h-3.5 w-3.5" />Refresh</button>
            {selected.run.status === 'draft' && <>
              <button type="button" disabled={!!busy} onClick={() => void act('delete', async () => { await deleteQlinkRun(selected.run.id); setSelected(null); await loadRuns() })}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#e4bcbc] px-3 text-xs font-semibold text-[#9a3f3f]"><Trash2 className="h-3.5 w-3.5" />Delete draft</button>
              {!CONFIRMED_PAYROLLS.includes(selected.run.payroll) && <span className="rounded-lg bg-[#fff1d6] px-2 py-1 text-xs font-semibold text-[#8a4b00]">On hold until Q-Link confirms payroll {selected.run.payroll}</span>}
              <button type="button" disabled={!!busy || count('ready') === 0 || !CONFIRMED_PAYROLLS.includes(selected.run.payroll)}
                onClick={() => void act('approve', async () => {
                  if (!window.confirm(`Approve ${count('ready')} line(s) for the Q-Link test server? Lines that need fixing will be skipped.`)) return
                  setSelected(await approveQlinkRun(selected.run.id, 'QA')); await loadRuns()
                })}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#1d6b3c] px-3 text-xs font-semibold text-white disabled:opacity-50"><CheckCircle2 className="h-3.5 w-3.5" />Approve for test server</button>
              <button type="button" title={liveReason || undefined}
                disabled={!!busy || count('ready') === 0 || !CONFIRMED_PAYROLLS.includes(selected.run.payroll) || !liveReady}
                onClick={() => void act('approve', async () => {
                  const typed = window.prompt(`Approve ${count('ready')} line(s) for LIVE PERSAL payroll, salary month ${selected.run.salaryMonth}? This changes real member deductions once sent. Type LIVE to approve.`)
                  if (typed?.trim() !== 'LIVE') return
                  setSelected(await approveQlinkRun(selected.run.id, 'LIVE')); await loadRuns()
                })}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#9a3434] px-3 text-xs font-semibold text-white disabled:opacity-50"><CheckCircle2 className="h-3.5 w-3.5" />Approve for live payroll</button>
            </>}
            {(selected.run.status === 'approved' || (selected.run.status === 'sending' && count('ready') > 0)) &&
              <button type="button" disabled={!!busy}
                onClick={() => void act('send', async () => {
                  const where = selected.run.target === 'LIVE' ? 'LIVE PERSAL payroll' : 'the Q-Link test server'
                  if (!window.confirm(`Send ${count('ready')} line(s) to ${where} now?`)) return
                  setSelected(await sendQlinkRun(selected.run.id)); await loadRuns()
                })}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#185ca8] px-3 text-xs font-semibold text-white disabled:opacity-50">
                {busy === 'send' || selected.run.status === 'sending' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}{selected.run.target === 'LIVE' ? 'Send to live payroll' : 'Send to Q-Link test server'}</button>}
            <button type="button" onClick={() => void act('csv', () => downloadQlinkRunResults(selected.run.id, `qlink-${selected.run.name}-${selected.run.salaryMonth}.csv`))}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#cdd9e6] px-3 text-xs font-semibold text-slate-600"><Download className="h-3.5 w-3.5" />Results CSV</button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead><tr className="bg-[#f2f6fb] text-left text-xs uppercase tracking-wide text-slate-600">
                {['#', 'Change', 'PERSAL no.', 'Reference', 'Member', 'ID', 'Current', 'New', 'Status', 'Q-Link log', 'Notes'].map(h =>
                  <th key={h} className="border border-[#d7e1eb] px-3 py-2 whitespace-nowrap">{h}</th>)}
              </tr></thead>
              <tbody>
                {items.map(i => (
                  <tr key={i.id}>
                    <td className="border border-[#d7e1eb] px-3 py-2 tabular-nums">{i.lineNo}</td>
                    <td className="border border-[#d7e1eb] px-3 py-2">{i.tranType === 'QUPD' ? 'Premium change' : i.tranType === 'QDEL' ? 'Cancellation' : i.tranType || '—'}{i.inflationUpdate ? ' (inflation)' : ''}</td>
                    <td className="border border-[#d7e1eb] px-3 py-2 tabular-nums">{i.emplNo}</td>
                    <td className="border border-[#d7e1eb] px-3 py-2">{i.reference}</td>
                    <td className="border border-[#d7e1eb] px-3 py-2">{[i.initials, i.surname].filter(Boolean).join(' ') || '—'}{i.response?.identitySource === 'register' && <span className="ml-1 text-[10px] text-slate-500">(from register)</span>}</td>
                    <td className="border border-[#d7e1eb] px-3 py-2 tabular-nums">{i.idNo || '—'}</td>
                    <td className="border border-[#d7e1eb] px-3 py-2 text-right tabular-nums">{rands(i.currentCents)}</td>
                    <td className="border border-[#d7e1eb] px-3 py-2 text-right tabular-nums">{rands(i.newCents)}</td>
                    <td className="border border-[#d7e1eb] px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${statusStyle[i.status]}`}>{statusLabel[i.status]}</span></td>
                    <td className="border border-[#d7e1eb] px-3 py-2 tabular-nums">{i.qlinkLogId ?? ''}</td>
                    <td className="border border-[#d7e1eb] px-3 py-2 text-xs text-slate-600">
                      {i.errorMessage || i.resolvedNote}
                      {!!i.response?.warnings?.length && <div className="mt-0.5 text-[#8a4b00]">{i.response.warnings.join(' · ')}</div>}
                      {(i.status === 'unknown' || (i.status === 'sending' && selected.run.status !== 'sending')) && (
                        <span className="ml-2 inline-flex gap-1">
                          {(['accepted', 'rejected'] as const).map(o => (
                            <button key={o} type="button" disabled={!!busy} onClick={() => void act('resolve', async () => {
                              const note = window.prompt(`What did the Q-Link portal show? (marks this line ${o})`)
                              if (!note || note.trim().length < 3) return
                              await resolveQlinkItem(i.id, o, note.trim()); await open(selected.run.id); await loadRuns()
                            })} className="rounded border border-[#cdd9e6] px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">Mark {o}</button>))}
                        </span>)}
                    </td>
                  </tr>))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}
