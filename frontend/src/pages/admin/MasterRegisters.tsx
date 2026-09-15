import { ChangeEvent, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AlertCircle, CheckCircle2, FileLock2, Loader2, RefreshCw, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  commitMasterRegister,
  getHistoricalRegisterImports,
  getHistoricalRegisterRow,
  getHistoricalRegisterRows,
  previewMasterRegister,
  type HistoricalRegisterDetail,
  type HistoricalRegisterImport,
  type HistoricalRegisterRow,
  type MasterRegisterPreview,
  type MasterRegisterType,
  type PaginationInfo,
} from '@/lib/api'

type Notice = { type: 'success' | 'error' | 'info'; text: string }
type Action = 'preview' | 'commit' | null
const emptyPagination: PaginationInfo = { page: 1, limit: 25, total: 0, totalPages: 1 }

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'object') {
    const typed = value as { iso?: string; text?: string }
    return typed.iso || typed.text || JSON.stringify(value)
  }
  return String(value)
}

function flagLabel(flag: string) {
  if (flag.startsWith('DUPLICATE_ID_NUMBER:')) return 'Duplicate ID number in this workbook'
  return flag.replaceAll('_', ' ')
}

function isMonthlyHeader(value: unknown) {
  const label = cellText(value).trim()
  return /^(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s*[-/,]?\s*(?:19|20)\d{2})?$/i.test(label)
    || /^(?:19|20)\d{2}[-/](?:0?[1-9]|1[0-2])(?:[-/]\d{1,2})?$/.test(label)
}

export default function MasterRegisters() {
  const [searchParams] = useSearchParams()
  const [file, setFile] = useState<File | null>(null)
  const [password, setPassword] = useState('')
  const [registerType, setRegisterType] = useState<MasterRegisterType>('LIFESAVER_24')
  const [preview, setPreview] = useState<MasterRegisterPreview | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [action, setAction] = useState<Action>(null)
  const [imports, setImports] = useState<HistoricalRegisterImport[]>([])
  const [records, setRecords] = useState<HistoricalRegisterRow[]>([])
  const [pagination, setPagination] = useState<PaginationInfo>(emptyPagination)
  const [search, setSearch] = useState('')
  const [filterType, setFilterType] = useState<MasterRegisterType | ''>('')
  const [sheet, setSheet] = useState('')
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [detail, setDetail] = useState<HistoricalRegisterDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const openedDeepLink = useRef<number | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [history, rows] = await Promise.all([
        getHistoricalRegisterImports(),
        getHistoricalRegisterRows({ page, limit: 25, search, registerType: filterType, sheet }),
      ])
      setImports(history)
      setRecords(rows.records)
      setPagination(rows.pagination)
    } catch (error) {
      setNotice({ type: 'error', text: message(error, 'Could not load historical registers.') })
    } finally {
      setLoading(false)
    }
  }, [filterType, page, search, sheet])

  useEffect(() => { void refresh() }, [refresh])

  useEffect(() => {
    const rowId = Number(searchParams.get('rowId'))
    if (!Number.isSafeInteger(rowId) || rowId < 1 || openedDeepLink.current === rowId) return
    openedDeepLink.current = rowId
    void openDetail(rowId)
  }, [searchParams])

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0] || null
    setFile(selected)
    setPreview(null)
    setConfirmed(false)
    setNotice(null)
  }

  async function previewWorkbook() {
    if (!file || !password) {
      setNotice({ type: 'error', text: 'Choose the encrypted XLSX file and enter its password to create a preview.' })
      return
    }
    if (!/\.xlsx$/i.test(file.name)) {
      setNotice({ type: 'error', text: 'Only password-encrypted XLSX files can be imported.' })
      return
    }
    setAction('preview')
    setNotice(null)
    try {
      const result = await previewMasterRegister(file, password, registerType)
      setPreview(result)
      setConfirmed(false)
    } catch (error) {
      setPreview(null)
      setNotice({ type: 'error', text: message(error, 'The workbook could not be previewed.') })
    } finally {
      setAction(null)
    }
  }

  async function commitWorkbook() {
    if (!file || !preview || !confirmed) {
      setNotice({ type: 'error', text: 'Preview the workbook and explicitly confirm that all rows, including warnings, must be retained.' })
      return
    }
    setAction('commit')
    setNotice(null)
    try {
      const result = await commitMasterRegister(file, password, registerType, preview.previewToken)
      setNotice({
        type: 'success',
        text: result.duplicate
          ? 'This exact workbook was already imported. No duplicate historical rows were created.'
          : `${result.retainedRows.toLocaleString()} retained row(s) committed atomically. No clients, policies, sales, collections, commissions, or attribution changed.`,
      })
      setFile(null)
      setPassword('')
      setPreview(null)
      setConfirmed(false)
      setPage(1)
      await refresh()
    } catch (error) {
      setNotice({ type: 'error', text: message(error, 'The historical register could not be committed; no rows were saved.') })
    } finally {
      setAction(null)
    }
  }

  async function openDetail(id: number) {
    setDetailLoading(true)
    try {
      setDetail(await getHistoricalRegisterRow(id))
    } catch (error) {
      setNotice({ type: 'error', text: message(error, 'Could not load the retained row detail.') })
    } finally {
      setDetailLoading(false)
    }
  }

  const availableSheets = [...new Set(imports.flatMap((item) => item.sheetSummary?.map((entry) => entry.name) || []))].sort()
  const busy = action !== null || detailLoading

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-primary">Admin archive</p>
          <h1 className="text-2xl font-bold">Master Registers</h1>
          <p className="max-w-4xl text-sm text-gray-600">
            Password-encrypted legacy registers are retained as searchable historical records. They are <b>not activated new sales</b> and importing them never creates or changes clients, policies, collections, commissions, earnings, or sale attribution.
          </p>
        </div>
        <Button variant="outline" onClick={() => void refresh()} disabled={loading || busy}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          Refresh archive
        </Button>
         <Button asChild variant="secondary">
           <Link to="/admin/ask-registers">Ask archive</Link>
         </Button>
      </header>

      {notice && (
        <div role={notice.type === 'error' ? 'alert' : 'status'} className={`flex gap-2 rounded border p-3 text-sm ${notice.type === 'error' ? 'border-red-200 bg-red-50 text-red-900' : notice.type === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-blue-200 bg-blue-50 text-blue-900'}`}>
          {notice.type === 'error' ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
          <span className="flex-1">{notice.text}</span>
          <button type="button" aria-label="Dismiss notice" onClick={() => setNotice(null)}>×</button>
        </div>
      )}

      <section className="rounded-xl border border-amber-200 bg-amber-50 p-5 shadow-sm">
        <div className="flex items-start gap-3">
          <FileLock2 className="mt-0.5 h-5 w-5 shrink-0 text-amber-800" />
          <div>
            <h2 className="font-semibold text-amber-950">Historical-only import boundary</h2>
            <p className="mt-1 text-sm text-amber-900">
              The workbook password is sent only over the authenticated request to decrypt in memory; it is never logged, saved, or included in import history. Every retained source cell is encrypted at rest with the configured secure-storage key. Warnings identify data quality without rejecting or silently dropping records.
            </p>
          </div>
        </div>
      </section>

      <section className="rounded-xl border bg-white p-5 shadow-sm">
        <h2 className="font-semibold">1. Preview password-encrypted workbook</h2>
        <p className="mt-1 text-sm text-gray-600">
          Select the historical register category only for archive organization. It does not interpret product, deduction, payment, or policy meaning.
        </p>
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <label className="text-sm font-medium text-gray-700">
            Historical register
            <select className="mt-1 block w-full rounded border p-2" value={registerType} disabled={busy} onChange={(event) => { setRegisterType(event.target.value as MasterRegisterType); setPreview(null); setConfirmed(false) }}>
              <option value="LIFESAVER_24">LifeSaver 24</option>
              <option value="LEGAL">Legal</option>
            </select>
          </label>
          <label className="text-sm font-medium text-gray-700">
            Password-encrypted XLSX
            <input className="mt-1 block w-full text-sm" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={chooseFile} disabled={busy} />
          </label>
          <label className="text-sm font-medium text-gray-700">
            Workbook password
            <input className="mt-1 block w-full rounded border p-2" type="password" autoComplete="off" value={password} onChange={(event) => { setPassword(event.target.value); setPreview(null); setConfirmed(false) }} disabled={busy} />
          </label>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span className="text-sm text-gray-600">{file ? `${file.name} · ${(file.size / 1024 / 1024).toFixed(2)} MB` : 'No workbook selected'}</span>
          <Button onClick={() => void previewWorkbook()} disabled={!file || !password || busy}>
            {action === 'preview' && <Loader2 className="h-4 w-4 animate-spin" />}
            {action === 'preview' ? 'Decrypting preview…' : 'Preview all retained rows'}
          </Button>
        </div>

        {preview && (
          <div className="mt-5 rounded border border-blue-200 bg-blue-50 p-4">
            <h3 className="font-semibold text-blue-950">Preview complete</h3>
            <p className="mt-1 text-sm text-blue-950">{preview.notice}</p>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Count label="Retained source rows" value={preview.retainedRows} />
              <Count label="Historical data rows" value={preview.dataRows} />
              <Count label="Warnings retained" value={preview.warningCount} />
              <Count label="Sheets (including hidden)" value={preview.sheets.length} />
            </div>
            <div className="mt-3 overflow-auto">
              <table className="min-w-full text-left text-xs">
                <thead><tr className="border-b"><th className="p-2">Sheet</th><th>State</th><th>Header row</th><th>Columns</th><th>Retained / data rows</th></tr></thead>
                <tbody>{preview.sheets.map((entry) => <tr key={`${entry.name}-${entry.state}`} className="border-b"><td className="p-2">{entry.name}</td><td>{entry.state}</td><td>{entry.headerRow || 'Not recognized'}</td><td>{entry.columns}</td><td>{entry.retainedRows} / {entry.dataRows}</td></tr>)}</tbody>
              </table>
            </div>
            {preview.warnings.length > 0 && (
              <details className="mt-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                <summary className="cursor-pointer font-medium">{preview.warningCount} preserved warning(s) — view first {preview.warnings.length}</summary>
                <ul className="mt-2 list-inside list-disc">{preview.warnings.map((warning, index) => <li key={`${warning.sheet}-${warning.row}-${warning.flag}-${index}`}>{warning.sheet}, row {warning.row}: {flagLabel(warning.flag)}</li>)}</ul>
                {preview.warningsTruncated && <p className="mt-2 text-xs">The archive will retain all warnings; this preview intentionally lists only the first 100.</p>}
              </details>
            )}
            <label className="mt-4 flex items-start gap-2 text-sm text-blue-950">
              <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={busy} />
              <span>I confirm that <b>all</b> previewed rows, including duplicate, incomplete, malformed, hidden-sheet, formula, and warning rows, must be retained as historical records. I understand this does not activate sales or change operations.</span>
            </label>
            <Button className="mt-3" onClick={() => void commitWorkbook()} disabled={!confirmed || busy}>
              {action === 'commit' && <Loader2 className="h-4 w-4 animate-spin" />}
              {action === 'commit' ? 'Committing atomically…' : 'Confirm and retain all historical rows'}
            </Button>
          </div>
        )}
      </section>

      <section className="rounded-xl border bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div><h2 className="font-semibold">2. Search retained historical records</h2><p className="text-sm text-gray-600">Search uses selected normalized fields; open a row to inspect every original cell, type, number format, formula and cached value.</p></div>
          <span className="text-sm text-gray-500">{pagination.total.toLocaleString()} retained row(s)</span>
        </div>
        <div className="mt-4 flex flex-wrap items-end gap-2">
          <label className="text-xs font-medium text-gray-700">Search
            <span className="relative mt-1 block"><Search className="absolute left-2 top-2 h-4 w-4 text-gray-400" /><input className="rounded border py-2 pl-8 pr-2 text-sm" placeholder="ID, name, Persal, phone, email" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} /></span>
          </label>
          <label className="text-xs font-medium text-gray-700">Register
            <select className="mt-1 rounded border p-2 text-sm" value={filterType} onChange={(event) => { setFilterType(event.target.value as MasterRegisterType | ''); setPage(1) }}><option value="">All archives</option><option value="LIFESAVER_24">LifeSaver 24</option><option value="LEGAL">Legal</option></select>
          </label>
          <label className="text-xs font-medium text-gray-700">Sheet
            <select className="mt-1 rounded border p-2 text-sm" value={sheet} onChange={(event) => { setSheet(event.target.value); setPage(1) }}><option value="">All sheets</option>{availableSheets.map((name) => <option value={name} key={name}>{name}</option>)}</select>
          </label>
        </div>
        <div className="mt-4 overflow-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="border-b text-xs uppercase text-gray-500"><tr><th className="p-2">Archive / provenance</th><th>Historical person / ID</th><th>Product / agent</th><th>Reference</th><th>Warnings</th><th><span className="sr-only">Detail</span></th></tr></thead>
            <tbody>
              {records.map((row) => <tr className="border-b align-top" key={row.id}>
                <td className="p-2"><b>{row.registerType === 'LIFESAVER_24' ? 'LifeSaver 24' : 'Legal'}</b><br /><span className="text-xs text-gray-500">{row.sourceSheet} ({row.sourceSheetState}) · row {row.sourceRowNumber} · {row.rowKind}</span></td>
                <td>{[row.firstName, row.surname].filter(Boolean).join(' ') || '—'}<br /><span className="font-mono text-xs">{row.idNumber || 'No ID'}</span></td>
                <td>{row.productType || '—'}<br /><span className="text-xs text-gray-500">{row.salesAgent || 'No sales agent'}</span></td>
                <td>{row.persalNetcashRef || row.persalNumber || '—'}</td>
                <td>{row.validationFlags?.length ? <span className="text-xs text-amber-800">{row.validationFlags.length} warning(s)</span> : '—'}</td>
                <td><Button size="sm" variant="outline" onClick={() => void openDetail(row.id)} disabled={busy}>Detail</Button></td>
              </tr>)}
              {!loading && !records.length && <tr><td colSpan={6} className="p-5 text-center text-sm text-gray-500">No retained historical rows match these filters.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex items-center justify-end gap-2 text-sm"><span>Page {pagination.page} of {pagination.totalPages}</span><Button size="sm" variant="outline" disabled={loading || page <= 1} onClick={() => setPage((current) => current - 1)}>Previous</Button><Button size="sm" variant="outline" disabled={loading || page >= pagination.totalPages} onClick={() => setPage((current) => current + 1)}>Next</Button></div>
      </section>

      <section className="rounded-xl border bg-white p-5 shadow-sm">
        <h2 className="font-semibold">Import history</h2>
        <div className="mt-3 overflow-auto"><table className="min-w-full text-left text-sm"><thead className="border-b text-xs uppercase text-gray-500"><tr><th className="p-2">Register</th><th>Source</th><th>Rows retained / data</th><th>Warnings</th><th>Committed</th><th>Fingerprint</th></tr></thead><tbody>
          {imports.map((item) => <tr className="border-b" key={item.id}><td className="p-2">{item.registerType === 'LIFESAVER_24' ? 'LifeSaver 24' : 'Legal'}</td><td>{item.sourceName}</td><td>{item.retainedRows} / {item.dataRows}</td><td>{item.warningCount}</td><td>{new Date(item.committedAt).toLocaleString()}</td><td className="font-mono text-xs">{item.contentHash.slice(0, 12)}…</td></tr>)}
          {!loading && !imports.length && <tr><td colSpan={6} className="p-4 text-center text-sm text-gray-500">No historical registers have been imported.</td></tr>}
        </tbody></table></div>
      </section>

      {detail && <RegisterDetail detail={detail} onClose={() => setDetail(null)} />}
    </div>
  )
}

function Count({ label, value }: { label: string; value: number }) {
  return <div className="rounded bg-white/70 p-3 text-center"><div className="text-xl font-bold">{value.toLocaleString()}</div><div className="text-xs text-gray-600">{label}</div></div>
}

function RegisterDetail({ detail, onClose }: { detail: HistoricalRegisterDetail; onClose: () => void }) {
  const headerByColumn = new Map(detail.rawPayload.headers.map((cell) => [cell.column, cellText(cell.value)]))
  const monthlyCells = detail.rawPayload.cells.filter((cell) => isMonthlyHeader(headerByColumn.get(cell.column)))
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="historical-row-title" className="fixed inset-0 z-50 overflow-auto bg-black/40 p-4">
      <div className="mx-auto max-w-5xl rounded-xl bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3"><div><h2 id="historical-row-title" className="font-bold">Historical register row</h2><p className="text-sm text-gray-600">{detail.sourceName} · {detail.sourceSheet} ({detail.sourceSheetState}) · source row {detail.sourceRowNumber}</p></div><Button variant="ghost" onClick={onClose}><X className="h-4 w-4" />Close</Button></div>
        <p className="mt-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">{detail.linkageNotice}</p>
        {detail.clientCandidate && <p className="mt-3 rounded border border-blue-200 bg-blue-50 p-3 text-sm text-blue-950">Read-only exact client-ID candidate: #{detail.clientCandidate.id} {detail.clientCandidate.firstName} {detail.clientCandidate.lastName}. This archive row is not linked and nothing was changed.</p>}
        {detail.validationFlags?.length > 0 && <div className="mt-3 text-sm"><b>Preserved warnings:</b> {detail.validationFlags.map(flagLabel).join('; ')}</div>}
        <h3 className="mt-5 font-semibold">Monthly history (2026 source columns)</h3>
        {monthlyCells.length ? <div className="mt-2 overflow-auto"><table className="min-w-full text-left text-sm"><thead className="border-b"><tr><th className="p-2">Month column</th><th>Original value</th><th>Type / format</th><th>Cached formula value</th></tr></thead><tbody>{monthlyCells.map((cell) => <tr className="border-b" key={cell.column}><td className="p-2">{headerByColumn.get(cell.column)}</td><td>{cellText(cell.value)}</td><td>{cell.dataType} · {cell.numberFormat}</td><td>{cellText(cell.cachedValue)}</td></tr>)}</tbody></table></div> : <p className="mt-1 text-sm text-gray-500">No recognized January–December 2026 source columns on this row.</p>}
        <h3 className="mt-5 font-semibold">All original source cells</h3>
        <p className="text-xs text-gray-500">Values below are preserved source values, not policy, payment, or sales interpretation.</p>
        <div className="mt-2 max-h-[45vh] overflow-auto"><table className="min-w-full text-left text-xs"><thead className="sticky top-0 border-b bg-white"><tr><th className="p-2">Column</th><th>Original value</th><th>Original type</th><th>Number format</th><th>Cached formula value</th><th>Style</th></tr></thead><tbody>{detail.rawPayload.cells.map((cell) => <tr className="border-b align-top" key={cell.column}><td className="p-2 font-medium">{headerByColumn.get(cell.column) || `Column ${cell.column}`}</td><td className="whitespace-pre-wrap break-words">{cellText(cell.value)}</td><td>{cell.dataType}</td><td>{cell.numberFormat}</td><td className="whitespace-pre-wrap break-words">{cellText(cell.cachedValue)}</td><td>{cell.hasStyle ? 'Yes' : 'No'}</td></tr>)}</tbody></table></div>
      </div>
    </div>
  )
}