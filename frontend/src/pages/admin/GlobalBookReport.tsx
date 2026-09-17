import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Archive, FileDown, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/context/AuthContext'
import {
  downloadOperationsReport,
  getGlobalBookPreview,
  type GlobalBookPreview,
} from '@/lib/api'

interface GlobalBookReportProps {
  year: number
  month: number
}

function countValue(counts: Record<string, number>, key: string) {
  return Object.prototype.hasOwnProperty.call(counts, key)
    ? counts[key].toLocaleString('en-ZA')
    : 'Unknown'
}

function premiumValue(totals: Record<string, string | null>, key: string) {
  if (!Object.prototype.hasOwnProperty.call(totals, key) || totals[key] === null) {
    return 'Unknown'
  }
  return totals[key]
}

export default function GlobalBookReport({ year, month }: GlobalBookReportProps) {
  const { user, loading: authLoading } = useAuth()
  const isAdmin = user?.role === 'ADMIN'
  const [data, setData] = useState<GlobalBookPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState('')

  useEffect(() => {
    setData(null)
    setError('')
    setDownloadError('')
    if (authLoading || !isAdmin) return

    const controller = new AbortController()
    setLoading(true)
    getGlobalBookPreview(
      { year, month: month || undefined },
      controller.signal,
    )
      .then((preview) => {
        if (!controller.signal.aborted) setData(preview)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : 'The historical Global Book could not be loaded.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })

    return () => controller.abort()
  }, [authLoading, isAdmin, month, refreshKey, year])

  async function download() {
    if (!data || data.year !== year || data.month !== (month || null)) return
    setDownloading(true)
    setDownloadError('')
    try {
      await downloadOperationsReport('global-book', { year, month: month || undefined })
    } catch {
      setDownloadError('The historical Global Book workbook could not be generated. Please try again.')
    } finally {
      setDownloading(false)
    }
  }

  if (authLoading) {
    return <p className="py-10 text-center text-sm text-gray-600">Checking Global Book access…</p>
  }

  if (!isAdmin) {
    return (
      <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
        <p className="font-semibold">Admin-only historical archive</p>
        <p className="mt-1">Global Book uses retained LifeSaver register data and is available to administrators only.</p>
      </div>
    )
  }

  const preview = data?.year === year && data.month === (month || null) ? data : null
  const empty = preview !== null && preview.dataRows === 0
  const scope = month
    ? new Date(2000, month - 1, 1).toLocaleString('en-ZA', { month: 'long' }) + ` ${year}`
    : `Full year ${year}`

  return (
    <div id="global-book-preview" className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Historical registers</p>
          <h3 className="mt-1 text-lg font-bold text-gray-900">Global Book register summary</h3>
          <p className="mt-1 text-sm text-gray-600">Read-only archive scope: <b>{scope}</b>. This is not live operational policy or collection data.</p>
        </div>
        <Button type="button" variant="outline" onClick={() => setRefreshKey((value) => value + 1)} disabled={loading}>
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh archive
        </Button>
      </div>

      {loading && (
        <div role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-5 text-sm text-blue-800">
          Loading retained register rows for {scope}…
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-5 text-sm text-red-800">
          <p className="font-semibold">Global Book could not be loaded</p>
          <p className="mt-1">{error}</p>
          <Button className="mt-3" size="sm" variant="outline" onClick={() => setRefreshKey((value) => value + 1)}>Retry</Button>
        </div>
      )}

      {empty && (
        <div className="rounded-lg border border-gray-200 bg-gray-50 p-6 text-center">
          <Archive className="mx-auto h-7 w-7 text-gray-500" />
          <p className="mt-2 font-semibold text-gray-900">No retained register data for {scope}</p>
          <p className="mt-1 text-sm text-gray-600">No sample or live operational values are substituted.</p>
          <Button asChild className="mt-4" variant="outline"><Link to="/admin/master-registers">Open Historical Registers</Link></Button>
        </div>
      )}

      {preview && !empty && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border bg-gray-50 p-4"><p className="text-xs font-semibold uppercase text-gray-500">Archive sources</p><p className="mt-1 text-2xl font-bold text-gray-900">{preview.imports.length}</p></div>
            <div className="rounded-lg border bg-gray-50 p-4"><p className="text-xs font-semibold uppercase text-gray-500">Retained data rows</p><p className="mt-1 text-2xl font-bold text-gray-900">{preview.dataRows.toLocaleString('en-ZA')}</p></div>
            <div className="rounded-lg border bg-gray-50 p-4"><p className="text-xs font-semibold uppercase text-gray-500">Selected scope</p><p className="mt-2 font-semibold text-gray-900">{scope}</p></div>
          </div>

          <section>
            <h4 className="font-semibold text-gray-900">Archive imports</h4>
            <p className="mt-1 text-sm text-gray-600">Source filenames, sheets, and retained DATA-row evidence included by the archive.</p>
            <ul className="mt-3 divide-y rounded-lg border bg-white">
              {preview.imports.map((item) => {
                const sheets = preview.sourceSheets.filter((sheet) => sheet.importId === item.id)
                return (
                <li key={item.id} className="px-4 py-3 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="break-all font-medium text-gray-900">{item.sourceName}</span>
                    <span className="text-gray-600">{item.registerType} · {item.dataRows.toLocaleString('en-ZA')} rows · {sheets.length} {sheets.length === 1 ? 'sheet' : 'sheets'}</span>
                  </div>
                  {sheets.length > 0 && (
                    <details className="mt-2 text-xs text-gray-600">
                      <summary className="cursor-pointer font-medium text-primary">Sheet evidence</summary>
                      <ul className="mt-2 space-y-1 pl-3">
                        {sheets.map((sheet) => <li key={`${sheet.importId}-${sheet.sheet}`}>{sheet.sheet}: {sheet.dataRows.toLocaleString('en-ZA')} retained rows</li>)}
                      </ul>
                    </details>
                  )}
                </li>
                )
              })}
            </ul>
          </section>

          <section>
            <h4 className="font-semibold text-gray-900">Monthly status-column coverage</h4>
            <p className="mt-1 text-sm text-gray-600">Recorded rows are source rows with a nonblank monthly status—not unique active policies or payments. Zero is recorded as 0; “missing column” means the source did not provide that month’s status column.</p>
            <div role="region" aria-label="Monthly status column coverage" tabIndex={0} className="mt-3 max-w-full overflow-x-auto rounded-lg border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              <table className="min-w-[720px] w-full text-sm">
                <thead className="bg-gray-50 text-xs uppercase text-gray-600"><tr><th className="px-4 py-3 text-left">Month</th><th className="px-4 py-3 text-right">Recorded rows</th><th className="px-4 py-3 text-right">Blank status rows</th><th className="px-4 py-3 text-right">Missing column rows</th></tr></thead>
                <tbody>{preview.monthly.map((row) => <tr key={row.month} className="border-t"><td className="px-4 py-3 font-medium">{preview.months.find((item) => item.key === row.month)?.label ?? row.month}</td><td className="px-4 py-3 text-right">{row.recordedRows.toLocaleString('en-ZA')}</td><td className="px-4 py-3 text-right">{row.blankRows.toLocaleString('en-ZA')}</td><td className="px-4 py-3 text-right">{row.missingColumnRows.toLocaleString('en-ZA')}</td></tr>)}</tbody>
              </table>
            </div>
          </section>

          <section>
            <h4 className="font-semibold text-gray-900">Premium field coverage</h4>
            <p className="mt-1 text-sm text-gray-600">Missing and invalid source values are excluded from the known listed subtotals below. Coverage makes partial subtotals explicit.</p>
            <div role="region" aria-label="Premium field coverage" tabIndex={0} className="mt-3 max-w-full overflow-x-auto rounded-lg border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              <table className="min-w-[900px] w-full text-sm">
                <thead className="bg-gray-50 text-xs uppercase text-gray-600"><tr><th className="px-4 py-3 text-left" rowSpan={2}>Month</th><th className="px-4 py-3 text-center" colSpan={3}>PREMIUM rows</th><th className="px-4 py-3 text-center" colSpan={3}>GR PREMIUM rows</th></tr><tr className="border-t"><th className="px-4 py-2 text-right">Usable</th><th className="px-4 py-2 text-right">Missing</th><th className="px-4 py-2 text-right">Invalid</th><th className="px-4 py-2 text-right">Usable</th><th className="px-4 py-2 text-right">Missing</th><th className="px-4 py-2 text-right">Invalid</th></tr></thead>
                <tbody>{preview.premiumCoverage.map((row) => <tr key={row.month} className="border-t"><td className="px-4 py-3 font-medium">{preview.months.find((item) => item.key === row.month)?.label ?? row.month}</td><td className="px-4 py-3 text-right">{row.premiumUsableRows.toLocaleString('en-ZA')}</td><td className="px-4 py-3 text-right">{row.premiumMissingRows.toLocaleString('en-ZA')}</td><td className="px-4 py-3 text-right">{row.premiumInvalidRows.toLocaleString('en-ZA')}</td><td className="px-4 py-3 text-right">{row.grPremiumUsableRows.toLocaleString('en-ZA')}</td><td className="px-4 py-3 text-right">{row.grPremiumMissingRows.toLocaleString('en-ZA')}</td><td className="px-4 py-3 text-right">{row.grPremiumInvalidRows.toLocaleString('en-ZA')}</td></tr>)}</tbody>
              </table>
            </div>
          </section>

          <section>
            <h4 className="font-semibold text-gray-900">Raw monthly statuses</h4>
            <p className="mt-1 text-sm text-gray-600">Status text is shown verbatim from the imported registers; cancellation and other values are not inferred into collection codes.</p>
            <div role="region" aria-label="Raw monthly statuses" tabIndex={0} className="mt-3 max-w-full overflow-x-auto rounded-lg border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              <table className="w-full border-collapse text-sm" style={{ minWidth: `${Math.max(720, 360 + preview.months.length * 110)}px` }}>
                <thead className="bg-gray-50 text-xs uppercase text-gray-600"><tr><th className="px-4 py-3 text-left">Collection/source</th><th className="px-4 py-3 text-left">Status (verbatim)</th>{preview.months.map((item) => <th key={item.key} className="px-4 py-3 text-right">{item.label}</th>)}</tr></thead>
                <tbody>{preview.statusRows.map((row, index) => <tr key={`${row.collectionMethod}-${row.status}-${index}`} className="border-t"><td className="px-4 py-3">{row.collectionMethod}</td><td className="px-4 py-3 font-medium">{row.status}</td>{preview.months.map((item) => <td key={item.key} className="px-4 py-3 text-right">{countValue(row.counts, item.key)}</td>)}</tr>)}</tbody>
              </table>
            </div>
          </section>

          <section>
            <h4 className="font-semibold text-gray-900">Product/source premium summary</h4>
            <p className="mt-1 text-sm text-gray-600">Known listed PREMIUM and GR PREMIUM subtotals are source values for rows with a nonblank monthly status. They are not revenue or actual money collected. “Unknown” is distinct from a recorded zero; consult coverage for excluded missing or invalid values.</p>
            <div role="region" aria-label="Product and source premium summary" tabIndex={0} className="mt-3 max-w-full overflow-x-auto rounded-lg border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
              <table className="w-full border-collapse text-sm" style={{ minWidth: `${Math.max(1100, 360 + preview.months.length * 330)}px` }}>
                <thead className="bg-gray-50 text-xs uppercase text-gray-600"><tr><th className="px-4 py-3 text-left">Register source</th><th className="px-4 py-3 text-left">Product</th>{preview.months.map((item) => <th key={item.key} className="px-4 py-3 text-center" colSpan={3}>{item.label}</th>)}</tr><tr className="border-t bg-gray-50 text-xs text-gray-500"><th /><th />{preview.months.flatMap((item) => [<th key={`${item.key}-count`} className="px-4 py-2 text-right">Status rows</th>, <th key={`${item.key}-premium`} className="px-4 py-2 text-right">Known PREMIUM subtotal</th>, <th key={`${item.key}-gr-premium`} className="px-4 py-2 text-right">Known GR PREMIUM subtotal</th>])}</tr></thead>
                <tbody>{preview.productRows.map((row, index) => <tr key={`${row.registerType}-${row.product}-${index}`} className="border-t"><td className="px-4 py-3">{row.registerType}</td><td className="px-4 py-3 font-medium">{row.product}</td>{preview.months.flatMap((item) => [<td key={`${item.key}-count`} className="px-4 py-3 text-right">{countValue(row.counts, item.key)}</td>, <td key={`${item.key}-premium`} className="px-4 py-3 text-right text-primary">{premiumValue(row.premiumTotals, item.key)}</td>, <td key={`${item.key}-gr-premium`} className="px-4 py-3 text-right text-primary">{premiumValue(row.grPremiumTotals, item.key)}</td>])}</tr>)}</tbody>
              </table>
            </div>
          </section>

          {preview.warnings.length > 0 && <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><p className="font-semibold">Archive warnings</p><ul className="mt-2 list-disc space-y-1 pl-5">{preview.warnings.map((warning, index) => <li key={`${warning}-${index}`}>{warning}</li>)}</ul></div>}
        </>
      )}

      {downloadError && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{downloadError}</div>}
      <Button onClick={download} disabled={loading || !!error || !preview || empty || downloading}>
        <FileDown className="h-4 w-4" />
        {downloading ? 'Generating…' : 'Download Global Book'}
      </Button>
    </div>
  )
}