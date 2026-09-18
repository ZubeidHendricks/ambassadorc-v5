import { Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { type HistoricalRegisterRow, type MasterRegisterType, type PaginationInfo } from '@/lib/api'

export type ArchiveFilters = {
  archive: string
  person: string
  productAgent: string
  reference: string
  warnings: '' | 'with' | 'without'
}

type Props = {
  records: HistoricalRegisterRow[]
  pagination: PaginationInfo
  loading: boolean
  error: string
  search: string
  filterType: MasterRegisterType | ''
  sheet: string
  sheets: string[]
  filters: ArchiveFilters
  busy: boolean
  onSearch: (value: string) => void
  onType: (value: MasterRegisterType | '') => void
  onSheet: (value: string) => void
  onFilter: (key: keyof ArchiveFilters, value: string) => void
  onClear: () => void
  onDetail: (id: number) => void
  onRetry: () => void
  onPage: (page: number) => void
}

const registerName = (type: MasterRegisterType) => type === 'LIFESAVER_24' ? 'LifeSaver 24' : 'Legal'

function effectiveWarnings(row: HistoricalRegisterRow) {
  return row.verifiedCorrection?.identityType === 'PASSPORT'
    ? row.validationFlags.filter((flag) => flag !== 'MALFORMED_ID_NUMBER')
    : row.validationFlags
}

export function ArchiveSearch({
  records,
  pagination,
  loading,
  error,
  search,
  filterType,
  sheet,
  sheets,
  filters,
  busy,
  onSearch,
  onType,
  onSheet,
  onFilter,
  onClear,
  onDetail,
  onRetry,
  onPage,
}: Props) {
  const controlClass = 'mt-1.5 h-9 rounded-lg border border-[#bccddd] bg-white px-3 text-center text-sm text-slate-700 shadow-sm outline-none focus:border-[#3971ad] focus:ring-2 focus:ring-blue-100'
  const headerInputClass = 'mt-1.5 h-8 w-full min-w-[130px] rounded-md border border-[#aebfd1] bg-white px-2 text-center text-xs font-normal normal-case tracking-normal text-slate-700 outline-none focus:border-[#3971ad] focus:ring-2 focus:ring-blue-100'

  return (
    <section className="space-y-4">
      <div className="rounded-xl border border-[#cdd9e6] bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-semibold text-[#1e3854]">Search retained historical records</h2>
            <p className="mt-1 text-sm text-slate-600">
              Search normalized fields, then open a row to inspect every original source value and its evidence.
            </p>
          </div>
          <span className="rounded-full bg-[#e7f0fa] px-3 py-1 text-sm font-medium text-[#285f96]">
            {pagination.total.toLocaleString()} matching retained row(s)
          </span>
        </div>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-center text-xs font-medium text-slate-700">
            Search all fields
            <span className="relative mt-1.5 block">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" aria-hidden="true" />
              <input
                className={`${controlClass} mt-0 min-w-[260px] pl-8`}
                placeholder="ID, name, Persal, phone, email"
                value={search}
                onChange={(event) => onSearch(event.target.value)}
              />
            </span>
          </label>
          <label className="text-center text-xs font-medium text-slate-700">
            Register
            <select
              className={controlClass}
              value={filterType}
              onChange={(event) => onType(event.target.value as MasterRegisterType | '')}
            >
              <option value="">All archives</option>
              <option value="LIFESAVER_24">LifeSaver 24</option>
              <option value="LEGAL">Legal</option>
            </select>
          </label>
          <label className="text-center text-xs font-medium text-slate-700">
            Sheet
            <select className={controlClass} value={sheet} onChange={(event) => onSheet(event.target.value)}>
              <option value="">All sheets</option>
              {sheets.map((name) => (
                <option value={name} key={name}>{name}</option>
              ))}
            </select>
          </label>
          <Button type="button" variant="outline" size="sm" onClick={onClear}>
            Clear filters
          </Button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-center text-sm text-red-800">
          <p>{error}</p>
          <Button className="mt-3" size="sm" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[#b9cadb] bg-white shadow-sm">
          <table className="w-full min-w-[1100px] border-collapse text-center text-sm">
            <thead className="bg-[#e5edf6] text-xs font-semibold uppercase tracking-wide text-[#294967]">
              <tr>
                <th className="border border-[#b9cadb] p-2 align-top">
                  <label>
                    Archive / provenance
                    <input
                      className={headerInputClass}
                      aria-label="Filter archive or provenance"
                      value={filters.archive}
                      onChange={(event) => onFilter('archive', event.target.value)}
                    />
                  </label>
                </th>
                <th className="border border-[#b9cadb] p-2 align-top">
                  <label>
                    Historical person / ID
                    <input
                      className={headerInputClass}
                      aria-label="Filter historical person or ID"
                      value={filters.person}
                      onChange={(event) => onFilter('person', event.target.value)}
                    />
                  </label>
                </th>
                <th className="border border-[#b9cadb] p-2 align-top">
                  <label>
                    Product / agent
                    <input
                      className={headerInputClass}
                      aria-label="Filter product or agent"
                      value={filters.productAgent}
                      onChange={(event) => onFilter('productAgent', event.target.value)}
                    />
                  </label>
                </th>
                <th className="border border-[#b9cadb] p-2 align-top">
                  <label>
                    Reference
                    <input
                      className={headerInputClass}
                      aria-label="Filter reference"
                      value={filters.reference}
                      onChange={(event) => onFilter('reference', event.target.value)}
                    />
                  </label>
                </th>
                <th className="border border-[#b9cadb] p-2 align-top">
                  <label>
                    Warnings
                    <select
                      className={headerInputClass}
                      aria-label="Filter warnings"
                      value={filters.warnings}
                      onChange={(event) => onFilter('warnings', event.target.value)}
                    >
                      <option value="">All</option>
                      <option value="with">With warnings</option>
                      <option value="without">Without warnings</option>
                    </select>
                  </label>
                </th>
                <th className="border border-[#b9cadb] p-2 align-middle">
                  <span className="sr-only">Record detail</span>
                  Record
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={6} className="border border-[#b9cadb] p-8 text-slate-500">
                    Loading archive…
                  </td>
                </tr>
              ) : records.length ? records.map((row) => (
                <tr className="align-top even:bg-[#f7faff]" key={row.id}>
                  <td className="border border-[#b9cadb] p-3">
                    <b>{registerName(row.registerType)}</b>
                    <div className="mt-1 text-xs leading-5 text-slate-500">
                      {row.sourceName}
                      <br />
                      {row.sourceSheet} ({row.sourceSheetState}) · row {row.sourceRowNumber} · {row.rowKind}
                    </div>
                  </td>
                  <td className="border border-[#b9cadb] p-3">
                    {[row.firstName, row.surname].filter(Boolean).join(' ') || '—'}
                    <div className="mt-1 font-mono text-xs text-slate-500">{row.idNumber || 'No ID'}</div>
                    {row.verifiedCorrection?.identityType === 'PASSPORT' && <span className="mt-1 inline-flex rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-bold uppercase text-blue-800">Verified passport · identity review</span>}
                  </td>
                  <td className="border border-[#b9cadb] p-3">
                    {row.productType || '—'}
                    <div className="mt-1 text-xs text-slate-500">{row.verifiedCorrection?.salesAgent || row.salesAgent || 'No sales agent'}</div>
                    {row.verifiedCorrection?.salesAgent && <div className="mt-1 text-[10px] font-bold uppercase text-emerald-700">Confirmed correction · source preserved</div>}
                  </td>
                  <td className="border border-[#b9cadb] p-3">
                    {row.persalNetcashRef || row.persalNumber || '—'}
                  </td>
                  <td className="border border-[#b9cadb] p-3">
                    {effectiveWarnings(row).length
                      ? <span className="text-xs text-amber-800">{effectiveWarnings(row).length} warning(s)</span>
                      : '—'}
                  </td>
                  <td className="border border-[#b9cadb] p-3">
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => onDetail(row.id)}>
                      Detail
                    </Button>
                  </td>
                </tr>
              )) : (
                <tr>
                  <td colSpan={6} className="border border-[#b9cadb] p-8 text-slate-500">
                    No retained historical rows match the archive-wide filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 text-sm text-slate-600">
        <span>Page {pagination.page} of {pagination.totalPages}</span>
        <Button
          size="sm"
          variant="outline"
          disabled={loading || pagination.page <= 1}
          onClick={() => onPage(pagination.page - 1)}
        >
          Previous
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={loading || pagination.page >= pagination.totalPages}
          onClick={() => onPage(pagination.page + 1)}
        >
          Next
        </Button>
      </div>
    </section>
  )
}