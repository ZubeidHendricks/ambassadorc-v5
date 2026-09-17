import { useState, useEffect } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import * as Tabs from '@radix-ui/react-tabs'
import { downloadEarningsReport, downloadOperationsReport, type OperationsReportType } from '@/lib/api'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { FileDown, Users, CheckCircle2, FileSpreadsheet, BarChart3, BookOpen, Gauge } from 'lucide-react'
import GlobalBookReport from './GlobalBookReport'

const reportTabs = [
  { value: 'export-status', label: 'Export Status', icon: Gauge },
  { value: 'monthly-premium', label: 'Monthly Premium', icon: BarChart3 },
  { value: 'global-book', label: 'Global Book', icon: BookOpen },
  { value: 'activation-ledger', label: 'Activation Ledger', icon: FileSpreadsheet },
] as const

const monthlyPremiumRows = [
  {
    productName: 'Lifesaver 24 Basic',
    premiumAmount: 259,
    exportedSales: 400,
    debitOrder: 150,
    debitSuccessful: 130,
    debitRevenue: 33670,
    debitFailed: 20,
    debitLostRevenue: 5180,
    persal: 250,
    persalSuccessful: 230,
    persalRevenue: 59570,
    persalFailed: 20,
    persalLostRevenue: 5180,
  },
  {
    productName: 'Lifesaver 24 Plus',
    premiumAmount: 349,
    exportedSales: 5,
    debitOrder: 1,
    debitSuccessful: 1,
    debitRevenue: 349,
    debitFailed: 0,
    debitLostRevenue: 0,
    persal: 4,
    persalSuccessful: 4,
    persalRevenue: 1396,
    persalFailed: 0,
    persalLostRevenue: 0,
  },
  {
    productName: 'Lifesaver legal Basic',
    premiumAmount: 179,
    exportedSales: 65,
    debitOrder: 40,
    debitSuccessful: 35,
    debitRevenue: 6265,
    debitFailed: 5,
    debitLostRevenue: 895,
    persal: 25,
    persalSuccessful: 20,
    persalRevenue: 3580,
    persalFailed: 5,
    persalLostRevenue: 895,
  },
  {
    productName: 'Lifesaver legal Plus',
    premiumAmount: 299,
    exportedSales: 1,
    debitOrder: 0,
    debitSuccessful: 0,
    debitRevenue: 0,
    debitFailed: 0,
    debitLostRevenue: 0,
    persal: 1,
    persalSuccessful: 1,
    persalRevenue: 299,
    persalFailed: 0,
    persalLostRevenue: 0,
  },
]

function formatWorksheetNumber(value: number) {
  return value === 0 ? '' : value.toLocaleString('en-US', { maximumFractionDigits: 0 })
}

export default function Reports() {
  const [searchParams, setSearchParams] = useSearchParams()
  const { hash } = useLocation()
  const requestedTab = searchParams.get('tab')
  const legacyTab = hash === '#monthly-premium-preview' ? 'monthly-premium'
    : hash === '#global-book-preview' ? 'global-book' : 'export-status'
  const activeTab = reportTabs.find((tab) => tab.value === requestedTab)?.value ?? legacyTab

  useEffect(() => {
    if (window.location.hash) {
      const id = window.location.hash.replace('#', '')
      const timer = setTimeout(() => {
        const el = document.getElementById(id)
        if (el) el.scrollIntoView({ behavior: 'auto', block: 'start' })
      }, 300)
      return () => clearTimeout(timer)
    }
  }, [activeTab, hash])

  const [downloading, setDownloading] = useState(false)
  const [operationsDownload, setOperationsDownload] = useState<OperationsReportType | null>(null)
  const [reportYear, setReportYear] = useState(new Date().getFullYear())
  const [reportMonth, setReportMonth] = useState(0)
  const [downloadError, setDownloadError] = useState('')
  const monthOptions = Array.from({ length: 12 }, (_, index) => ({
    value: index + 1,
    label: new Date(2000, index, 1).toLocaleString('en-ZA', { month: 'long' }),
  }))
  const selectedPeriodLabel = reportMonth
    ? `${monthOptions.find((month) => month.value === reportMonth)?.label} ${reportYear}`
    : `Full year ${reportYear}`
  const monthlyPremiumTotals = monthlyPremiumRows.reduce(
    (totals, row) => ({
      exportedSales: totals.exportedSales + row.exportedSales,
      debitRevenue: totals.debitRevenue + row.debitRevenue,
      debitLostRevenue: totals.debitLostRevenue + row.debitLostRevenue,
      persalRevenue: totals.persalRevenue + row.persalRevenue,
      persalLostRevenue: totals.persalLostRevenue + row.persalLostRevenue,
    }),
    {
      exportedSales: 0,
      debitRevenue: 0,
      debitLostRevenue: 0,
      persalRevenue: 0,
      persalLostRevenue: 0,
    }
  )
  const totalBankedRevenue = monthlyPremiumTotals.debitRevenue + monthlyPremiumTotals.persalRevenue
  const totalLostRevenue = monthlyPremiumTotals.debitLostRevenue + monthlyPremiumTotals.persalLostRevenue
  async function handleDownload() {
    setDownloading(true)
    setDownloadError('')
    try {
      await downloadEarningsReport({
        year: reportYear,
        month: reportMonth || undefined,
      })
    } catch {
      setDownloadError('The activation ledger report could not be generated. Please try again.')
    } finally {
      setDownloading(false)
    }
  }

  async function handleOperationsDownload(type: OperationsReportType) {
    setOperationsDownload(type)
    setDownloadError('')
    try {
      await downloadOperationsReport(type, {
        year: reportYear,
        month: reportMonth || undefined,
      })
    } catch {
      console.error('Failed to download operations report')
      setDownloadError('The report could not be generated. Please try again, or ask an admin to check the report service.')
    } finally {
      setOperationsDownload(null)
    }
  }

  function operationsDownloadButton(type: OperationsReportType, label: string) {
    return (
      <Button onClick={() => handleOperationsDownload(type)} disabled={operationsDownload !== null}>
        <FileDown className="mr-2 h-4 w-4" />
        {operationsDownload === type ? 'Generating...' : `Download ${label}`}
      </Button>
    )
  }

  return (
    <div className="mx-auto min-w-0 max-w-7xl px-4 py-8 sm:px-6">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-gray-900">Operations Exports</h1>
        <p className="mt-1 text-sm text-gray-500">
          Generate operational reports and audit activation-ledger remuneration
        </p>
      </div>

      <Tabs.Root className="min-w-0" value={activeTab} onValueChange={(value) => {
        const next = new URLSearchParams(searchParams)
        next.set('tab', value)
        setSearchParams(next)
      }}>
        <Tabs.List aria-label="Operations export reports" className="mb-6 grid grid-cols-2 gap-1 rounded-xl border bg-gray-100 p-1 sm:grid-cols-4">
          {reportTabs.map(({ value, label, icon: Icon }) => (
            <Tabs.Trigger key={value} value={value} className="flex min-h-11 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-gray-600 transition-colors hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary data-[state=active]:bg-white data-[state=active]:text-primary data-[state=active]:shadow-sm">
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>

        <div className="mb-6 rounded-xl border border-gray-200 bg-gray-50 p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="operations-report-month">Reporting month</label>
              <select id="operations-report-month" value={reportMonth} onChange={(event) => setReportMonth(Number(event.target.value))}
                className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary">
                <option value={0}>All months in selected year</option>
                {monthOptions.map((month) => <option key={month.value} value={month.value}>{month.label}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="operations-report-year">Reporting year</label>
              <input id="operations-report-year" type="number" min={2000} max={2100} value={reportYear}
                onChange={(event) => setReportYear(Number(event.target.value) || new Date().getFullYear())}
                className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary" />
            </div>
          </div>
          <p className="mt-3 text-sm text-gray-600">Downloads will use: <span className="font-medium text-gray-900">{selectedPeriodLabel}</span></p>
        </div>

        {downloadError && <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{downloadError}</div>}

      <div className="grid min-w-0 gap-6">
        <Tabs.Content className="min-w-0" value="activation-ledger">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-green-600" />
              Activation Ledger Report
            </CardTitle>
            <CardDescription>
              Audit workbook for {selectedPeriodLabel}. Earnings are included only for explicitly
              attributed, successfully activated policies.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="mb-6 grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border bg-blue-50 p-4 text-center">
                <Users className="mx-auto mb-1 h-5 w-5 text-blue-600" />
                <p className="text-sm font-semibold text-blue-700">Sheet 1</p>
                <p className="text-xs text-blue-600 mt-1">Activation Ledger Summary</p>
                <p className="text-xs text-gray-500 mt-1">Activations · earnings · bonus · payment state</p>
              </div>
              <div className="rounded-lg border bg-purple-50 p-4 text-center">
                <CheckCircle2 className="mx-auto mb-1 h-5 w-5 text-purple-600" />
                <p className="text-sm font-semibold text-purple-700">Sheet 2</p>
                <p className="text-xs text-purple-600 mt-1">Policy Activations</p>
                <p className="text-xs text-gray-500 mt-1">Attributed sale and referral audit trail</p>
              </div>
              <div className="rounded-lg border bg-sky-50 p-4 text-center">
                <Users className="mx-auto mb-1 h-5 w-5 text-sky-600" />
                <p className="text-sm font-semibold text-sky-700">Sheet 3</p>
                <p className="text-xs text-sky-600 mt-1">Monthly Bonuses</p>
                <p className="text-xs text-gray-500 mt-1">11+ activation bonus and payment state</p>
              </div>
            </div>

            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 mb-6">
              <p className="text-sm text-amber-800">
                <strong>Audit report only:</strong> This workbook does not initiate payments.
                Generate the exact FNB recipient file and mark completed runs from the Ambassador Payments page.
              </p>
            </div>

            <Button
              onClick={handleDownload}
              disabled={downloading}
              className="w-full sm:w-auto"
              size="lg"
            >
              <FileDown className="mr-2 h-5 w-5" />
              {downloading ? 'Generating...' : 'Download Activation Ledger (.xlsx)'}
            </Button>
          </CardContent>
        </Card>
        </Tabs.Content>

        <Card className="min-w-0" hidden={activeTab === 'activation-ledger'}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-emerald-600" />
              {reportTabs.find((tab) => tab.value === activeTab)?.label}
            </CardTitle>
            <CardDescription>
              {activeTab === 'global-book'
                ? `Read-only reporting from imported historical LifeSaver registers for ${selectedPeriodLabel}.`
                : <>Download an Excel workbook using live operations data for {selectedPeriodLabel}.
                  Workbook previews show illustrative layout values, not live totals.</>}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Tabs.Content value="export-status" className="space-y-6">
              <div className="rounded-lg border bg-emerald-50 p-6">
                <Gauge className="mx-auto mb-1 h-5 w-5 text-emerald-600" />
                <p className="text-center text-sm font-semibold text-emerald-700">Export Status Workbook</p>
                <p className="mt-2 text-center text-sm text-gray-600">FoxPro groups, raw statuses, and the status dictionary for the selected reporting period.</p>
              </div>
              {operationsDownloadButton('export-status', 'Export Status')}
            </Tabs.Content>

            <Tabs.Content className="min-w-0" value="monthly-premium">
            <p className="mb-3 text-sm text-gray-500">Scroll inside the table to view all columns.</p>
            <div id="monthly-premium-preview" className="mb-6 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
              <div className="border-b border-gray-200 bg-gray-50 px-6 py-4">
                <p className="text-xs font-semibold uppercase tracking-[0.25em] text-primary">Monthly Premium Page</p>
                <h3 className="mt-1 text-lg font-bold text-gray-900">Monthly Premium</h3>
                <p className="mt-1 text-sm text-gray-500">Exported sales, Debit Order banked revenue, Persal banked revenue, failed counts, and lost revenue.</p>
              </div>
              <div role="region" aria-label="Monthly Premium table" tabIndex={0} className="max-w-full overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
                <table className="min-w-[1200px] w-full border-collapse text-sm">
                  <thead className="bg-gray-50 text-xs font-bold uppercase tracking-wide text-gray-600">
                    <tr>
                      <th className="border-b border-gray-200 px-4 py-3 text-left">Product</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Prem</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Exported Sales</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Debit Order</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Successful</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Banked Revenue</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Failed</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Lost Revenue</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Persal</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Successful</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Banked Revenue</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Failed</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Lost Revenue</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Total Banked</th>
                      <th className="border-b border-gray-200 px-4 py-3 text-right">Total Lost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlyPremiumRows.map((row) => (
                      <tr key={row.productName} className="border-b border-gray-100 hover:bg-gray-50">
                        <td className="px-4 py-3 font-medium text-gray-900">{row.productName}</td>
                        <td className="px-4 py-3 text-right text-gray-700">{formatWorksheetNumber(row.premiumAmount)}</td>
                        <td className="px-4 py-3 text-right text-gray-700">{formatWorksheetNumber(row.exportedSales)}</td>
                        <td className="px-4 py-3 text-right text-gray-700">{formatWorksheetNumber(row.debitOrder)}</td>
                        <td className="px-4 py-3 text-right text-gray-700">{formatWorksheetNumber(row.debitSuccessful)}</td>
                        <td className="px-4 py-3 text-right text-gray-700">{formatWorksheetNumber(row.debitRevenue)}</td>
                        <td className="px-4 py-3 text-right text-red-600">{formatWorksheetNumber(row.debitFailed)}</td>
                        <td className="px-4 py-3 text-right text-red-600">{formatWorksheetNumber(row.debitLostRevenue)}</td>
                        <td className="px-4 py-3 text-right text-gray-700">{formatWorksheetNumber(row.persal)}</td>
                        <td className="px-4 py-3 text-right text-gray-700">{formatWorksheetNumber(row.persalSuccessful)}</td>
                        <td className="px-4 py-3 text-right text-gray-700">{formatWorksheetNumber(row.persalRevenue)}</td>
                        <td className="px-4 py-3 text-right text-red-600">{formatWorksheetNumber(row.persalFailed)}</td>
                        <td className="px-4 py-3 text-right text-red-600">{formatWorksheetNumber(row.persalLostRevenue)}</td>
                        <td className="px-4 py-3 text-right text-gray-700"></td>
                        <td className="px-4 py-3 text-right text-gray-700"></td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-gray-300 bg-gray-50 font-semibold text-gray-900">
                      <td className="px-4 py-3">Actual Revenue</td>
                      <td className="px-4 py-3 text-right"></td>
                      <td className="px-4 py-3 text-right">{formatWorksheetNumber(monthlyPremiumTotals.exportedSales)}</td>
                      <td className="px-4 py-3 text-right"></td>
                      <td className="px-4 py-3 text-right"></td>
                      <td className="px-4 py-3 text-right">{formatWorksheetNumber(monthlyPremiumTotals.debitRevenue)}</td>
                      <td className="px-4 py-3 text-right"></td>
                      <td className="px-4 py-3 text-right text-red-600">{formatWorksheetNumber(monthlyPremiumTotals.debitLostRevenue)}</td>
                      <td className="px-4 py-3 text-right"></td>
                      <td className="px-4 py-3 text-right"></td>
                      <td className="px-4 py-3 text-right">{formatWorksheetNumber(monthlyPremiumTotals.persalRevenue)}</td>
                      <td className="px-4 py-3 text-right"></td>
                      <td className="px-4 py-3 text-right text-red-600">{formatWorksheetNumber(monthlyPremiumTotals.persalLostRevenue)}</td>
                      <td className="px-4 py-3 text-right">{formatWorksheetNumber(totalBankedRevenue)}</td>
                      <td className="px-4 py-3 text-right text-red-600">{formatWorksheetNumber(totalLostRevenue)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            {operationsDownloadButton('monthly-premium', 'Monthly Premium')}
            </Tabs.Content>

            <Tabs.Content className="min-w-0" value="global-book">
              <GlobalBookReport year={reportYear} month={reportMonth} />
            </Tabs.Content>
          </CardContent>
        </Card>
      </div>
      </Tabs.Root>
    </div>
  )
}
