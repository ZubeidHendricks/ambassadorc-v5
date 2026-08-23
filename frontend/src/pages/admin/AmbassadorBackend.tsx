import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { AlertTriangle, Banknote, CheckCircle2, Download, Pencil, RefreshCw, Search, ShieldCheck, Users, X } from 'lucide-react'
import {
  downloadFnbExport, generateAmbassadorPayments, getAmbassadorOperations, markAmbassadorPaymentPaid,
  updateAmbassadorFnbRecipientProfile, type AmbassadorOperationsRow, type AmbassadorOperationsSummary, type FnbRecipientProfile,
} from '@/lib/api'
import { Button } from '@/components/ui/button'

const money = (value?: number) => `R${Number(value || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2 })}`
const emptySummary: AmbassadorOperationsSummary = { referralsSubmitted: 0, activations: 0, activationEarnings: 0, bonus: 0, pendingAmount: 0, paidAmount: 0, totalPayment: 0, dataFee: 0, unmatchedActiveSales: 0 }
const rowName = (row: AmbassadorOperationsRow) => `${row.name} ${row.surname}`.trim()
const latestPayment = (row: AmbassadorOperationsRow) => row.payments[0]

export default function AmbassadorBackend() {
  const [rows, setRows] = useState<AmbassadorOperationsRow[]>([])
  const [summary, setSummary] = useState<AmbassadorOperationsSummary>(emptySummary)
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7))
  const [query, setQuery] = useState('')
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  const [loading, setLoading] = useState(true)
  const [working, setWorking] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)
  const [editing, setEditing] = useState<AmbassadorOperationsRow | null>(null)

  async function load() {
    setLoading(true)
    try {
      const data = await getAmbassadorOperations(month)
      setRows(data.rows)
      setSummary(data.summary)
      setSelectedIds(new Set())
    } catch (error) {
      setRows([])
      setSummary(emptySummary)
      setNotice({ text: error instanceof Error ? error.message : 'Referral operations could not be loaded.', error: true })
    } finally { setLoading(false) }
  }
  useEffect(() => { void load() }, [month])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle ? rows.filter((row) => `${rowName(row)} ${row.mobileNo}`.toLowerCase().includes(needle)) : rows
  }, [query, rows])

  async function run(action: string, task: () => Promise<void>, success: string) {
    setWorking(action); setNotice(null)
    try { await task(); setNotice({ text: success }); await load() }
    catch (error) { setNotice({ text: error instanceof Error ? error.message : 'The operation could not be completed.', error: true }) }
    finally { setWorking(null) }
  }

  const exportableIds = filtered.filter((row) => row.recipientProfileComplete && row.pendingAmount > 0).map((row) => row.ambassadorId)
  const selectedExportIds = exportableIds.filter((id) => selectedIds.has(id))
  const totalUnpaidEligible = summary.totalPayment - summary.paidAmount
  function toggle(id: number) { setSelectedIds((current) => { const next = new Set(current); next.has(id) ? next.delete(id) : next.add(id); return next }) }
  function toggleEligible() { setSelectedIds((current) => selectedExportIds.length === exportableIds.length ? new Set() : new Set(exportableIds)) }
  async function exportSelected() {
    if (!selectedExportIds.length) { setNotice({ text: 'Select one or more recipient-complete ambassadors with pending payments before exporting FNB.', error: true }); return }
    await run('export', async () => { await downloadFnbExport(selectedExportIds) }, 'FNB export downloaded.')
  }

  return (
    <div className="mx-auto max-w-[1500px] space-y-5 px-4 py-7 sm:px-6 lg:px-8">
      <section className="rounded-2xl bg-[#073C54] px-6 py-6 text-white shadow-[0_18px_45px_rgba(4,58,84,.16)]">
        <div className="flex flex-col justify-between gap-5 xl:flex-row xl:items-end">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[.18em] text-[#B9E4E8]">LifeSaver / referral operations</p>
            <h1 className="mt-2 text-2xl font-bold tracking-tight">Activation reconciliation & ambassador payments</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-white/70">Reconcile attributed policy activations, resolve recipient details, then create an FNB-ready payment run. R100 is earned only after a successful policy activation. The R1,000 bonus applies only after more than 10 activations in a month.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" className="border-white/25 bg-white/10 text-white hover:bg-white/20 hover:text-white" onClick={load} disabled={loading || !!working}><RefreshCw className="mr-2 h-4 w-4" />Refresh</Button>
            <Button className="bg-[#E7A56F] text-[#18323C] hover:bg-[#f0b985]" onClick={() => run('generate', async () => { await generateAmbassadorPayments(month) }, 'Payment run generated from eligible referral activations.')} disabled={!!working || (summary.activations === 0 && totalUnpaidEligible <= 0)}><Banknote className="mr-2 h-4 w-4" />Generate payments</Button>
            <Button className="bg-white text-[#073C54] hover:bg-[#E5F3F5]" onClick={exportSelected} disabled={!!working}><Download className="mr-2 h-4 w-4" />Export selected FNB</Button>
          </div>
        </div>
      </section>

      {notice && <div className={`flex items-center justify-between rounded-xl border px-4 py-3 text-sm ${notice.error ? 'border-red-200 bg-red-50 text-red-700' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}><span>{notice.text}</span><button onClick={() => setNotice(null)} aria-label="Dismiss notification"><X className="h-4 w-4" /></button></div>}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <Metric label="Referrals submitted" value={summary.referralsSubmitted} icon={<Users className="h-4 w-4" />} />
        <Metric label="Successful activations" value={summary.activations} icon={<ShieldCheck className="h-4 w-4" />} />
        <Metric label="Activation earnings" value={money(summary.activationEarnings)} icon={<Banknote className="h-4 w-4" />} />
        <Metric label="R5 data fees" value={money(summary.dataFee)} icon={<Banknote className="h-4 w-4" />} />
        <Metric label="Unmatched active sales" value={summary.unmatchedActiveSales} icon={<AlertTriangle className="h-4 w-4" />} warning={summary.unmatchedActiveSales > 0} />
      </div>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-[#FEFEFB] shadow-sm">
        <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 md:flex-row md:items-center md:justify-between">
          <div><h2 className="font-semibold text-slate-900">Monthly activation ledger</h2><p className="mt-0.5 text-xs text-slate-500">Operational figures update from reconciled policy records.</p></div>
          <div className="flex flex-wrap gap-2">
            <label className="flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-500"><span>Month</span><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="bg-transparent font-medium text-slate-700 outline-none" /></label>
            <label className="flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3"><Search className="h-3.5 w-3.5 text-slate-400" /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search ambassador" className="w-40 bg-transparent text-xs outline-none placeholder:text-slate-400" /></label>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-[1260px] w-full text-left text-xs">
            <thead className="bg-[#EFF6F6] text-[10px] font-bold uppercase tracking-[.1em] text-[#49727B]"><tr>
              <th className="w-10 px-3 py-3"><input type="checkbox" checked={exportableIds.length > 0 && selectedExportIds.length === exportableIds.length} onChange={toggleEligible} aria-label="Select eligible export rows" /></th>
              <th className="px-4 py-3">Ambassador</th><th className="px-3 py-3">Submitted</th><th className="px-3 py-3">Activations</th><th className="px-3 py-3">R100 earnings</th><th className="px-3 py-3">Monthly bonus</th><th className="px-3 py-3">Data fee</th><th className="px-3 py-3">Pending / paid</th><th className="px-3 py-3">Total payment</th><th className="px-3 py-3">Reconciliation</th><th className="px-3 py-3">FNB recipient</th><th className="px-3 py-3">Action</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? <SkeletonRows /> : filtered.length === 0 ? <tr><td colSpan={12} className="px-5 py-16 text-center text-slate-500">No referral activation records match this month and search.</td></tr> : filtered.map((row) => {
                const profileIssues = !row.recipientProfileComplete || row.recipientProfileErrors.length > 0
                const payment = latestPayment(row)
                const paymentId = payment?.id
                const exportable = row.recipientProfileComplete && row.pendingAmount > 0
                return <tr key={row.ambassadorId} className="hover:bg-[#F7FBFA]">
                  <td className="px-3 py-3"><input type="checkbox" checked={selectedIds.has(row.ambassadorId)} disabled={!exportable} onChange={() => toggle(row.ambassadorId)} aria-label={`Select ${rowName(row)} for FNB export`} /></td>
                  <td className="px-4 py-3"><p className="font-semibold text-slate-800">{rowName(row)}</p><p className="mt-0.5 font-mono text-[10px] text-slate-500">{row.mobileNo}</p></td>
                  <td className="px-3 py-3 font-medium text-slate-700">{row.referralsSubmitted}</td><td className="px-3 py-3 font-semibold text-[#075E80]">{row.activations}</td>
                  <td className="px-3 py-3">{money(row.activationEarnings)}</td><td className="px-3 py-3">{money(row.bonus)}</td><td className="px-3 py-3 text-slate-500">{money(row.dataFee)}</td>
                  <td className="px-3 py-3"><p className="font-medium text-[#9A561D]">{money(row.pendingAmount)}</p><p className="mt-0.5 text-[10px] text-slate-500">paid {money(row.paidAmount)}</p></td><td className="px-3 py-3 font-bold text-slate-800">{money(row.totalPayment)}</td>
                  <td className="px-3 py-3">{row.unmatchedActiveSales ? <span className="inline-flex rounded-full bg-amber-100 px-2 py-1 font-semibold text-amber-800">{row.unmatchedActiveSales} unmatched</span> : <span className="inline-flex items-center gap-1 text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" />Matched</span>}</td>
                  <td className="px-3 py-3">{profileIssues ? <div><span className="font-semibold text-red-700">Needs attention</span><p className="mt-0.5 max-w-36 truncate text-[10px] text-red-600">{row.recipientProfileErrors.join(', ') || 'Recipient details incomplete'}</p></div> : <span className="inline-flex items-center gap-1 text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" />Complete</span>}</td>
                  <td className="px-3 py-3"><div className="flex gap-1"><button onClick={() => setEditing(row)} className="rounded-md p-1.5 text-[#075E80] hover:bg-[#E5F3F5]" title="Edit FNB recipient"><Pencil className="h-3.5 w-3.5" /></button>{paymentId && payment?.status === 'PENDING' && <button onClick={() => run(`paid-${paymentId}`, async () => { await markAmbassadorPaymentPaid(paymentId) }, `${rowName(row)} marked paid.`)} disabled={!!working} className="rounded-md bg-[#075E80] px-2 py-1 text-[10px] font-bold text-white disabled:opacity-50">{working === `paid-${paymentId}` ? 'Saving' : 'Mark paid'}</button>}</div></td>
                </tr>
              })}
            </tbody>
          </table>
        </div>
      </section>
      {editing && <RecipientDialog row={editing} onClose={() => setEditing(null)} onSave={async (payload) => { await run(`profile-${editing.ambassadorId}`, async () => { await updateAmbassadorFnbRecipientProfile(editing.ambassadorId, payload) }, 'FNB recipient profile updated.'); setEditing(null) }} />}
    </div>
  )
}

function Metric({ label, value, icon, warning }: { label: string; value: string | number; icon: ReactNode; warning?: boolean }) { return <div className="rounded-xl border border-slate-200 bg-[#FEFEFB] p-4"><div className={`mb-3 inline-flex rounded-lg p-2 ${warning ? 'bg-amber-100 text-amber-700' : 'bg-[#E5F3F5] text-[#075E80]'}`}>{icon}</div><p className="text-xl font-bold tracking-tight text-slate-900">{value}</p><p className="mt-1 text-[10px] font-bold uppercase tracking-[.1em] text-slate-500">{label}</p></div> }
function SkeletonRows() { return <>{Array.from({ length: 5 }).map((_, i) => <tr key={i}>{Array.from({ length: 12 }).map((_, j) => <td key={j} className="px-3 py-4"><div className="h-3 animate-pulse rounded bg-slate-100" /></td>)}</tr>)}</> }
function RecipientDialog({ row, onClose, onSave }: { row: AmbassadorOperationsRow; onClose: () => void; onSave: (payload: FnbRecipientProfile) => Promise<void> }) {
  const [form, setForm] = useState<FnbRecipientProfile>(() => {
    const profile = row.recipientProfile ?? {}
    const dateInput = (value?: string) => value ? new Date(value).toISOString().slice(0, 10) : ''
    return { ...profile, dateOfBirth: dateInput(profile.dateOfBirth), permitStartDate: dateInput(profile.permitStartDate), permitEndDate: dateInput(profile.permitEndDate) }
  })
  const [saving, setSaving] = useState(false)
  const set = (key: keyof FnbRecipientProfile, value: string) => setForm((current) => ({ ...current, [key]: value }))
  async function submit(e: FormEvent) { e.preventDefault(); setSaving(true); try { await onSave(form) } finally { setSaving(false) } }
  const required = new Set<keyof FnbRecipientProfile>(['payWalletName', 'title', 'initials', 'idType', 'idNumber', 'countryOfIssue', 'nationality', 'dateOfBirth', 'streetAddress', 'suburb', 'areaCode', 'country', 'ethnicGroup', 'gender', 'documentationStatus', 'accessViaCellphone', 'accessViaCardAndPin', 'residencyStatus'])
  const fields: [keyof FnbRecipientProfile, string, 'text' | 'date' | 'select', string[]?][] = [
    ['payWalletName','Pay wallet name','text'], ['title','Title','select',['MR','MRS','MS','DR']], ['initials','Initials','text'], ['middleNames','Middle name(s)','text'], ['idType','Type of ID','select',['SOUTH AFRICAN ID','PASSPORT','ASYLUM SEEKER']], ['idNumber','ID / passport number','text'], ['countryOfIssue','Country of issue','text'], ['nationality','Nationality','text'], ['dateOfBirth','Date of birth','date'], ['homeTelephoneCode','Home telephone code','text'], ['homeTelephoneNumber','Home telephone number','text'], ['careOfBuilding','C/O building','text'], ['streetAddress','Street address / P.O. box','text'], ['suburb','Suburb','text'], ['areaCode','Area code','text'], ['country','Country','text'], ['ethnicGroup','Ethnic group','text'], ['gender','Gender','select',['MALE','FEMALE','OTHER']], ['documentationStatus','Documentation status','select',['ORIGINAL','COPY','PENDING']], ['accessViaCellphone','Access via cellphone','select',['YES']], ['accessViaCardAndPin','Access via card and PIN','select',['NO']], ['residencyStatus','Residency status','select',['SOUTH AFRICAN CITIZEN','PERMANENT RESIDENT','TEMPORARY RESIDENT']], ['permitStartDate','Permit start date','date'], ['permitEndDate','Permit end date','date'],
  ]
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 p-4"><form onSubmit={submit} className="max-h-[90dvh] w-full max-w-3xl overflow-y-auto rounded-2xl bg-[#FEFEFB] p-6 shadow-2xl"><div className="flex items-start justify-between"><div><p className="text-[10px] font-bold uppercase tracking-[.15em] text-[#075E80]">FNB recipient profile</p><h3 className="mt-1 font-semibold text-slate-900">{rowName(row)}</h3><p className="mt-1 text-xs text-slate-500">Fields marked required are validated for FNB export. Permit dates are required for non-SA ID recipients.</p></div><button type="button" onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button></div><div className="mt-5 grid gap-3 sm:grid-cols-2">{fields.map(([key,label,type,options]) => <label key={key} className={key === 'streetAddress' ? 'sm:col-span-2' : ''}><span className="mb-1 block text-xs font-medium text-slate-600">{label}{required.has(key) && <span className="ml-1 text-red-600">*</span>}</span>{type === 'select' ? <select required={required.has(key)} value={form[key] || ''} onChange={(e) => set(key, e.target.value)} className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:border-[#1686A8]"><option value="">Select…</option>{options?.map((option) => <option key={option}>{option}</option>)}</select> : <input type={type} required={required.has(key)} value={form[key] || ''} onChange={(e) => set(key, e.target.value)} className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:border-[#1686A8]" />}</label>)}</div><div className="mt-6 flex justify-end gap-2"><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save recipient'}</Button></div></form></div>
}