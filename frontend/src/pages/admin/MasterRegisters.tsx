import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AlertCircle, CheckCircle2, FileLock2, Loader2, RefreshCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ArchiveSearch, type ArchiveFilters } from '@/components/master-registers/ArchiveSearch'
import { ImportPanel } from '@/components/master-registers/ImportPanel'
import { ImportHistory } from '@/components/master-registers/ImportHistory'
import { RegisterDetail } from '@/components/master-registers/RegisterDetail'
import { RegisterPromotion } from '@/components/master-registers/RegisterPromotion'
import { RegisterCorrections } from '@/components/master-registers/RegisterCorrections'
import {
  commitMasterRegister, getHistoricalRegisterImports, getHistoricalRegisterRow, getHistoricalRegisterRows,
  previewMasterRegister, type HistoricalRegisterDetail, type HistoricalRegisterImport, type HistoricalRegisterRow,
  type MasterRegisterPreview, type MasterRegisterType, type PaginationInfo,
} from '@/lib/api'

type Notice = { type: 'success' | 'error' | 'info'; text: string }
type Action = 'preview' | 'commit' | null
const emptyPagination: PaginationInfo = { page: 1, limit: 25, total: 0, totalPages: 1 }
const emptyFilters: ArchiveFilters = { archive: '', person: '', productAgent: '', reference: '', warnings: '' }

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

export default function MasterRegisters() {
  const [searchParams] = useSearchParams()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const openedDeepLink = useRef<number | null>(null)
  const requestVersion = useRef(0)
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
  const [filters, setFilters] = useState<ArchiveFilters>(emptyFilters)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [detail, setDetail] = useState<HistoricalRegisterDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  const refresh = useCallback(async () => {
    const version = ++requestVersion.current
    setLoading(true)
    setLoadError('')
    try {
      const [history, rows] = await Promise.all([
        getHistoricalRegisterImports(),
        getHistoricalRegisterRows({ page, limit: 25, search, registerType: filterType, sheet, ...filters }),
      ])
      if (version !== requestVersion.current) return
      setImports(history)
      setRecords(rows.records)
      setPagination(rows.pagination)
    } catch (error) {
      if (version !== requestVersion.current) return
      setImports([])
      setRecords([])
      setPagination(emptyPagination)
      setLoadError(errorMessage(error, 'Could not load historical registers.'))
    } finally {
      if (version === requestVersion.current) setLoading(false)
    }
  }, [filterType, filters, page, search, sheet])

  useEffect(() => {
    void refresh()
    return () => { requestVersion.current++ }
  }, [refresh])
  useEffect(() => {
    const rowId = Number(searchParams.get('rowId'))
    if (!Number.isSafeInteger(rowId) || rowId < 1 || openedDeepLink.current === rowId) return
    openedDeepLink.current = rowId
    void openDetail(rowId)
  }, [searchParams])

  async function openDetail(id: number) {
    setDetailLoading(true)
    try {
      setDetail(await getHistoricalRegisterRow(id))
    } catch (error) {
      setNotice({ type: 'error', text: errorMessage(error, 'Could not load the retained row detail.') })
    } finally {
      setDetailLoading(false)
    }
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
      setPreview(await previewMasterRegister(file, password, registerType))
      setConfirmed(false)
    } catch (error) {
      setPreview(null)
      setNotice({ type: 'error', text: errorMessage(error, 'The workbook could not be previewed.') })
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
      setNotice({ type: 'success', text: result.duplicate ? 'This exact workbook was already imported. No duplicate historical rows were created.' : `${result.retainedRows.toLocaleString()} retained row(s) committed atomically. No live insurance operations changed.` })
      setFile(null)
      setPassword('')
      setPreview(null)
      setConfirmed(false)
      setPage(1)
      if (fileInputRef.current) fileInputRef.current.value = ''
      if (page === 1) await refresh()
    } catch (error) {
      setNotice({ type: 'error', text: errorMessage(error, 'The historical register could not be committed; no rows were saved.') })
    } finally {
      setAction(null)
    }
  }

  const sheets = useMemo(() => [...new Set(imports.flatMap((item) => item.sheetSummary?.map((entry) => entry.name) || []))].sort(), [imports])
  const busy = action !== null || detailLoading

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
      <section className="overflow-hidden rounded-[1.5rem] border border-slate-200 bg-[#f5f8fc] shadow-[0_18px_50px_-34px_rgba(15,48,89,0.45)]">
        <header className="border-b border-slate-200 bg-[linear-gradient(115deg,#fafdff_0%,#edf4ff_57%,#e7f0fc_100%)] px-5 py-6 sm:px-7">
          <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-start">
            <div className="flex gap-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-white/80 bg-[#dceafe] text-[#185ca8] shadow-sm">
                <FileLock2 className="h-6 w-6" aria-hidden="true" />
              </div>
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#3971ad]">Document archive workspace</p>
                <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#182b44]">Master Registers</h1>
                <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-600">
                  Preserve encrypted LifeSaver and Legal workbooks as searchable historical evidence, separate from live insurance operations.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => void refresh()} disabled={loading || busy}>
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                Refresh archive
              </Button>
              <Button asChild variant="secondary">
                <Link to="/admin/ask-registers">Ask archive</Link>
              </Button>
            </div>
          </div>
          <details className="mt-5 rounded-xl border border-[#c9d9ed] bg-white/75 px-3.5 py-2 text-xs leading-5 text-slate-600">
            <summary className="cursor-pointer font-semibold text-[#1c4f87]">Historical-only archive — no changes to live operations</summary>
            <p className="mt-2">
              Imports never create or alter clients, policies, collections, commissions, earnings, sales, or attribution.
              The workbook password is sent only over the authenticated request to decrypt in memory; it is never logged, saved, or included in import history.
              Every retained source cell is encrypted at rest with the configured secure-storage key.
              Warnings identify data quality without rejecting or silently dropping records.
            </p>
          </details>
        </header>
        {notice && (
          <div
            role={notice.type === 'error' ? 'alert' : 'status'}
            className={`mx-5 mt-5 flex gap-2 rounded-lg border p-3 text-sm sm:mx-7 ${
              notice.type === 'error' ? 'border-red-200 bg-red-50 text-red-900' : 'border-emerald-200 bg-emerald-50 text-emerald-900'
            }`}
          >
            {notice.type === 'error' ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
            <span className="flex-1">{notice.text}</span>
            <button type="button" aria-label="Dismiss notice" onClick={() => setNotice(null)}>
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        <RegisterPromotion />
        <RegisterCorrections onApplied={refresh} />
        <Tabs defaultValue="search" className="p-3 sm:p-5">
          <TabsList aria-label="Master register sections" className="mb-5 w-full max-w-2xl border-[#d5e0ed] bg-[#e9eff7]">
            <TabsTrigger value="search">Archive search</TabsTrigger>
            <TabsTrigger value="import">Workbook import</TabsTrigger>
            <TabsTrigger value="history">Import history</TabsTrigger>
          </TabsList>
          <TabsContent value="search">
            <ArchiveSearch
              records={records} pagination={pagination} loading={loading} error={loadError}
              search={search} filterType={filterType} sheet={sheet} sheets={sheets} filters={filters} busy={busy}
              onSearch={(value) => { setSearch(value); setPage(1) }}
              onType={(value) => { setFilterType(value); setPage(1) }}
              onSheet={(value) => { setSheet(value); setPage(1) }}
              onFilter={(key, value) => { setFilters((current) => ({ ...current, [key]: value })); setPage(1) }}
              onClear={() => { setSearch(''); setFilterType(''); setSheet(''); setFilters(emptyFilters); setPage(1) }}
              onDetail={(id) => void openDetail(id)}
              onRetry={() => void refresh()}
              onPage={setPage}
            />
          </TabsContent>
          <TabsContent value="import" forceMount className="data-[state=inactive]:hidden">
            <ImportPanel
              fileInputRef={fileInputRef} file={file} password={password} registerType={registerType}
              preview={preview} confirmed={confirmed} action={action} busy={busy}
              onFile={(event) => { setFile(event.target.files?.[0] || null); setPreview(null); setConfirmed(false); setNotice(null) }}
              onPassword={(value) => { setPassword(value); setPreview(null); setConfirmed(false) }}
              onType={(value) => { setRegisterType(value); setPreview(null); setConfirmed(false) }}
              onPreview={() => void previewWorkbook()}
              onConfirm={setConfirmed}
              onCommit={() => void commitWorkbook()}
            />
          </TabsContent>
          <TabsContent value="history" forceMount className="data-[state=inactive]:hidden">
            <ImportHistory imports={imports.slice(0, 100)} loading={loading} error={loadError} />
          </TabsContent>
        </Tabs>
      </section>
      {detail && <RegisterDetail detail={detail} onClose={() => setDetail(null)} />}
    </div>
  )
}