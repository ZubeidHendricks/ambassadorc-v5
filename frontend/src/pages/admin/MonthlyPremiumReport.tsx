import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { downloadOperationsReport } from '@/lib/api'

interface Preview {
  year: number
  month: number | null
  generatedAt: string
  source: string
  unavailable: string
  rows: Array<{ productName: string; premiumAmount: string | null; collectionMethod: string; capturedSales: number }>
}

export default function MonthlyPremiumReport({ year, month }: { year: number; month: number }) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    setPreview(null)
    setError('')
    setLoading(true)
    const params = new URLSearchParams({ year: String(year) })
    if (month) params.set('month', String(month))
    const token = localStorage.getItem('ambassador_token')
    fetch(`/api/reports/operations/monthly-premium/preview?${params}`, {
      signal: controller.signal,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(async (response) => {
        const result = await response.json()
        if (!response.ok || !result.success || !result.data) throw new Error(result.error || 'The monthly premium preview could not be loaded.')
        return result.data as Preview
      })
      .then((data) => { if (!controller.signal.aborted) setPreview(data) })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'The monthly premium preview could not be loaded.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [year, month, retry])

  const current = preview?.year === year && preview.month === (month || null) ? preview : null
  async function download() {
    setDownloading(true)
    setDownloadError('')
    try {
      await downloadOperationsReport('monthly-premium', { year, month: month || undefined })
    } catch (cause) {
      setDownloadError(cause instanceof Error ? cause.message : 'Monthly Premium download failed.')
    } finally {
      setDownloading(false)
    }
  }
  return <div id="monthly-premium-preview" className="space-y-4">
    <p className="text-sm text-gray-600">Period-specific native capture preview. Debit Order (teal, provider unverified) and PERSAL (violet) are captured methods, not settlement results. Netcash attribution is unavailable without verified provider evidence.</p>
    {loading && <p role="status" className="rounded-lg bg-blue-50 p-4 text-sm text-blue-900">Loading monthly premium source data…</p>}
    {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900">{error} <Button size="sm" variant="outline" onClick={() => setRetry((value) => value + 1)}>Retry</Button></div>}
    {current && <>
      <p className="text-xs text-gray-600">Source: {current.source} · Updated {new Date(current.generatedAt).toLocaleString('en-ZA')}</p>
      <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">{current.unavailable}</p>
      {current.rows.length === 0 ? <p className="rounded-lg bg-gray-50 p-5 text-sm text-gray-700">No native sales capture records in this period. No sample values substituted.</p> :
        <div role="region" aria-label="Monthly Premium native capture table" tabIndex={0} className="overflow-x-auto rounded-xl border focus-visible:ring-2 focus-visible:ring-primary">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-gray-100 text-left text-gray-800"><tr><th className="px-4 py-3">Product</th><th className="px-4 py-3 text-right">Quoted premium (R)</th><th className="px-4 py-3">Collection method (captured)</th><th className="px-4 py-3 text-right">Captured sales</th></tr></thead>
            <tbody>{current.rows.map((row, index) => <tr key={index} className="border-t">
              <td className="px-4 py-3 font-medium">{row.productName}</td>
              <td className="px-4 py-3 text-right">{row.premiumAmount === null ? 'Unknown' : Number(row.premiumAmount).toLocaleString('en-ZA', { minimumFractionDigits: 2 })}</td>
              <td className="px-4 py-3"><span className={`inline-flex rounded-md px-2 py-1 font-semibold ${row.collectionMethod === 'PERSAL' ? 'bg-violet-100 text-violet-950' : row.collectionMethod.startsWith('Debit Order') ? 'bg-teal-100 text-teal-950' : 'bg-gray-100 text-gray-800'}`}>{row.collectionMethod}</span></td>
              <td className="px-4 py-3 text-right">{row.capturedSales.toLocaleString('en-ZA')}</td>
            </tr>)}</tbody>
            <tfoot><tr className="border-t-2 bg-gray-50 font-bold"><td className="px-4 py-3" colSpan={3}>Total captured sales (not banked revenue)</td><td className="px-4 py-3 text-right">{current.rows.reduce((sum, row) => sum + row.capturedSales, 0).toLocaleString('en-ZA')}</td></tr></tfoot>
          </table>
        </div>}
      <Button onClick={() => void download()} disabled={downloading}>{downloading ? 'Generating…' : 'Download Monthly Premium (.xlsx)'}</Button>
      {downloadError && <p role="alert" className="text-sm text-red-800">{downloadError}</p>}
    </>}
  </div>
}