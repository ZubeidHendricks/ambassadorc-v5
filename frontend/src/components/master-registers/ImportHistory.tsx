import { useMemo, useState } from 'react'
import { type HistoricalRegisterImport } from '@/lib/api'

type HistoryFilters = {
  register: string
  source: string
  rows: string
  warnings: string
  committed: string
  fingerprint: string
}

type Props = {
  imports: HistoricalRegisterImport[]
  loading: boolean
  error?: string
}

const emptyFilters: HistoryFilters = {
  register: '',
  source: '',
  rows: '',
  warnings: '',
  committed: '',
  fingerprint: '',
}

const registerName = (registerType: HistoricalRegisterImport['registerType']) => (
  registerType === 'LIFESAVER_24' ? 'LifeSaver 24' : 'Legal'
)

export function ImportHistory({ imports, loading, error }: Props) {
  const [filters, setFilters] = useState<HistoryFilters>(emptyFilters)

  const rows = useMemo(() => imports.filter((item) => {
    const values: Record<keyof HistoryFilters, string> = {
      register: registerName(item.registerType),
      source: item.sourceName,
      rows: `${item.retainedRows.toLocaleString()} / ${item.dataRows.toLocaleString()}`,
      warnings: item.warningCount.toLocaleString(),
      committed: new Date(item.committedAt).toLocaleString(),
      fingerprint: item.contentHash.slice(0, 12),
    }

    return (Object.keys(filters) as Array<keyof HistoryFilters>).every((key) => (
      values[key].toLocaleLowerCase().includes(filters[key].trim().toLocaleLowerCase())
    ))
  }), [filters, imports])

  function updateFilter(key: keyof HistoryFilters, value: string) {
    setFilters((current) => ({ ...current, [key]: value }))
  }

  const headerInputClass = 'mt-1.5 h-8 w-full min-w-[115px] rounded-md border border-[#aebfd1] bg-white px-2 text-center text-xs font-normal normal-case tracking-normal text-slate-700 outline-none focus:border-[#3971ad] focus:ring-2 focus:ring-blue-100'

  return (
    <section className="overflow-hidden rounded-xl border border-[#cdd9e6] bg-white shadow-sm">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-[#cdd9e6] bg-[#eaf1f8] p-4">
        <div>
          <h2 className="font-semibold text-[#1e3854]">Import history</h2>
          <p className="mt-1 text-xs text-slate-500">
            Latest 100 imports only. Column filters apply locally to this returned list, not the full archive.
          </p>
        </div>
        {Object.values(filters).some(Boolean) && (
          <button
            type="button"
            className="text-xs font-medium text-[#28649f] hover:underline"
            onClick={() => setFilters(emptyFilters)}
          >
            Clear column filters
          </button>
        )}
      </header>

      {error ? (
        <div role="alert" className="border-b border-red-200 bg-red-50 p-5 text-center text-sm text-red-800">
          {error}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[950px] border-collapse text-center text-sm">
            <thead className="bg-[#e5edf6] text-xs font-semibold uppercase tracking-wide text-[#294967]">
              <tr>
                <th className="border border-[#b9cadb] p-2 align-top">
                  <label>
                    Register
                    <input
                      className={headerInputClass}
                      aria-label="Filter import register"
                      value={filters.register}
                      onChange={(event) => updateFilter('register', event.target.value)}
                    />
                  </label>
                </th>
                <th className="border border-[#b9cadb] p-2 align-top">
                  <label>
                    Source
                    <input
                      className={headerInputClass}
                      aria-label="Filter import source"
                      value={filters.source}
                      onChange={(event) => updateFilter('source', event.target.value)}
                    />
                  </label>
                </th>
                <th className="border border-[#b9cadb] p-2 align-top">
                  <label>
                    Rows retained / data
                    <input
                      className={headerInputClass}
                      aria-label="Filter retained and data rows"
                      value={filters.rows}
                      onChange={(event) => updateFilter('rows', event.target.value)}
                    />
                  </label>
                </th>
                <th className="border border-[#b9cadb] p-2 align-top">
                  <label>
                    Warnings
                    <input
                      className={headerInputClass}
                      aria-label="Filter import warnings"
                      value={filters.warnings}
                      onChange={(event) => updateFilter('warnings', event.target.value)}
                    />
                  </label>
                </th>
                <th className="border border-[#b9cadb] p-2 align-top">
                  <label>
                    Committed
                    <input
                      className={headerInputClass}
                      aria-label="Filter committed date"
                      value={filters.committed}
                      onChange={(event) => updateFilter('committed', event.target.value)}
                    />
                  </label>
                </th>
                <th className="border border-[#b9cadb] p-2 align-top">
                  <label>
                    Fingerprint
                    <input
                      className={headerInputClass}
                      aria-label="Filter workbook fingerprint"
                      value={filters.fingerprint}
                      onChange={(event) => updateFilter('fingerprint', event.target.value)}
                    />
                  </label>
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={6} className="border border-[#b9cadb] p-8 text-slate-500">
                    Loading import history…
                  </td>
                </tr>
              ) : rows.length ? rows.map((item) => (
                <tr className="even:bg-[#f7faff]" key={item.id}>
                  <td className="border border-[#b9cadb] p-2">{registerName(item.registerType)}</td>
                  <td className="border border-[#b9cadb] p-2">{item.sourceName}</td>
                  <td className="border border-[#b9cadb] p-2">
                    {item.retainedRows.toLocaleString()} / {item.dataRows.toLocaleString()}
                  </td>
                  <td className="border border-[#b9cadb] p-2">{item.warningCount.toLocaleString()}</td>
                  <td className="border border-[#b9cadb] p-2">{new Date(item.committedAt).toLocaleString()}</td>
                  <td className="border border-[#b9cadb] p-2 font-mono text-xs">
                    {item.contentHash.slice(0, 12)}…
                  </td>
                </tr>
              )) : (
                <tr>
                  <td colSpan={6} className="border border-[#b9cadb] p-8 text-slate-500">
                    {imports.length
                      ? 'No imports match the six column filters.'
                      : 'No historical registers have been imported.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}