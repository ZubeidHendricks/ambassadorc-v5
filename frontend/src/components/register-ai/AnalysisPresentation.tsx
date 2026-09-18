import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { BarChart3, ChevronDown, Database, Lightbulb, TableProperties } from 'lucide-react'
import { tabListClassName, tabTriggerClassName } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import type { RegisterAiAnswer, RegisterAiChartSpec, RegisterAiTableSpec } from '@/lib/api'

const chartColors = ['#0067C0', '#0AB3CC', '#8264E3', '#D6803B']

export function formatChartTick(value: number, unit: 'rows' | 'ZAR') {
  const compact = new Intl.NumberFormat('en-ZA', {
    notation: Math.abs(value) >= 1000 ? 'compact' : 'standard',
    maximumFractionDigits: 1,
  }).format(value)
  return unit === 'ZAR' ? `R${compact}` : compact
}

export function formatValue(value: string | number | null, unit: 'text' | 'rows' | 'ZAR') {
  if (value == null || value === '') return '—'
  if (unit === 'ZAR') {
    const raw = String(value)
    const [integer, decimal] = raw.replace(/^-/, '').split('.')
    const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
    return `${raw.startsWith('-') ? '-' : ''}R ${grouped}${decimal === undefined ? '' : `.${decimal}`}`
  }
  if (unit === 'rows' && typeof value === 'number') return value.toLocaleString('en-ZA')
  return String(value)
}

export function EvidenceTable({ table }: { table: RegisterAiTableSpec }) {
  return <div tabIndex={0} aria-label={`Scrollable ${table.title} table`} className="max-w-full overflow-x-auto rounded-xl border border-slate-200 bg-white focus-visible:ring-2 focus-visible:ring-primary">
    <table className="w-full min-w-[540px] text-left text-sm">
      <caption className="sr-only">{table.title}</caption>
      <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-600"><tr>{table.columns.map((column) => <th key={column.key} scope="col" className="px-4 py-3 font-semibold">{column.label}</th>)}</tr></thead>
      <tbody>{table.rows.map((row, rowIndex) => <tr key={`${table.id}-${rowIndex}`} className="hover:bg-primary-50/50">{table.columns.map((column) => <td key={column.key} className="px-4 py-3 text-slate-700">{formatValue(row[column.key], column.unit)}</td>)}</tr>)}</tbody>
    </table>
  </div>
}

export function TrustedChart({ chart, table }: { chart: RegisterAiChartSpec; table: RegisterAiTableSpec }) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const data = useMemo(() => table.rows.map((row) => {
    const drawingRow: Record<string, string | number | null> = { ...row }
    chart.series.forEach((series) => {
      const value = row[series.key]
      if (typeof value === 'string') drawingRow[series.key] = Number(value)
    })
    return drawingRow
  }), [chart.series, table.rows])
  const Chart = chart.kind === 'line' ? LineChart : BarChart
  return <section className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h3 className="font-semibold text-slate-900">{chart.title}</h3><p className="mt-1 text-xs text-slate-600">{chart.scope}{chart.period ? ` · ${chart.period}` : ''} · {chart.unit === 'ZAR' ? 'South African rand' : 'Rows'}</p></div>
      <div className={cn(tabListClassName, 'w-full sm:w-auto')} role="group" aria-label={`View ${chart.title} as chart or table`}>
        <button type="button" aria-pressed={view === 'chart'} className={cn(tabTriggerClassName(view === 'chart'), 'flex-1 sm:flex-none')} onClick={() => setView('chart')}><BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />Chart</button>
        <button type="button" aria-pressed={view === 'table'} className={cn(tabTriggerClassName(view === 'table'), 'flex-1 sm:flex-none')} onClick={() => setView('table')}><TableProperties className="h-3.5 w-3.5" aria-hidden="true" />Table</button>
      </div>
    </div>
    {view === 'table' ? <div className="mt-4"><EvidenceTable table={table} /></div> : <div className="mt-4 h-72 min-w-0" role="img" aria-label={`${chart.title}. Use the table toggle for an accessible data table.`}>
      <ResponsiveContainer width="100%" height="100%">
        <Chart data={data} margin={{ top: 8, right: 10, left: 2, bottom: 8 }}>
          <CartesianGrid vertical={false} stroke="#dbe6ea" />
          <XAxis dataKey={chart.categoryKey} tick={{ fill: '#4b6470', fontSize: 12 }} axisLine={false} tickLine={false} />
          <YAxis width={72} tick={{ fill: '#4b6470', fontSize: 12 }} axisLine={false} tickLine={false} tickFormatter={(value) => formatChartTick(Number(value), chart.unit)} />
          <Tooltip formatter={(value, _name, item) => {
            const exact = table.rows.find(row => row[chart.categoryKey] === item.payload?.[chart.categoryKey])
            return formatValue(exact?.[String(item.dataKey)] ?? String(value), chart.unit)
          }} contentStyle={{ borderRadius: 12, borderColor: '#cbdde3' }} />
          <Legend />
          {chart.series.map((series, index) => chart.kind === 'line'
            ? <Line key={series.key} type="linear" connectNulls={false} dataKey={series.key} name={series.label} stroke={chartColors[index % chartColors.length]} strokeWidth={2.5} dot={{ r: 3 }} />
            : <Bar key={series.key} dataKey={series.key} name={series.label} fill={chartColors[index % chartColors.length]} stackId={chart.kind === 'stacked-bar' ? 'series' : undefined} radius={[4, 4, 0, 0]} />)}
        </Chart>
      </ResponsiveContainer>
    </div>}
  </section>
}

export function AnalysisPresentation({ answer }: { answer: RegisterAiAnswer }) {
  const { presentation } = answer
  const tableById = new Map(presentation.tables.map((table) => [table.id, table]))
  return <div className="space-y-5">
    <section className="rounded-2xl border border-primary-100 bg-primary-50/70 p-5"><p className="text-xs font-bold uppercase tracking-[0.16em] text-primary">Historical finding</p><p className="mt-2 whitespace-pre-wrap text-[15px] leading-7 text-slate-800">{presentation.directAnswer || answer.answer}</p></section>
    {presentation.kpis.length > 0 && <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{presentation.kpis.map((kpi) => <div key={`${kpi.label}-${kpi.value}`} className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs font-medium text-slate-600">{kpi.label}</p><p className="mt-1 text-xl font-semibold text-slate-900">{kpi.unit === 'ZAR' ? formatValue(kpi.value, 'ZAR') : kpi.value}</p><p className="text-xs text-slate-500">{kpi.unit === 'rows' ? 'rows' : kpi.unit === 'ZAR' ? 'ZAR' : ''}</p></div>)}</section>}
    {presentation.observations.length > 0 && <section className="rounded-2xl border border-teal-100 bg-teal-50/60 p-5"><h3 className="flex items-center gap-2 font-semibold text-slate-900"><Lightbulb className="h-4 w-4 text-teal-700" />What the retained data shows</h3><ul className="mt-3 space-y-2 text-sm leading-6 text-slate-700">{presentation.observations.map((item) => <li key={item} className="flex gap-2"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-teal-600" />{item}</li>)}</ul></section>}
    {presentation.charts.map((chart) => { const table = tableById.get(chart.tableId); return table ? <TrustedChart key={chart.id} chart={chart} table={table} /> : null })}
    {presentation.tables.filter((table) => !presentation.charts.some((chart) => chart.tableId === table.id)).map((table) => <section key={table.id}><h3 className="mb-2 font-semibold text-slate-900">{table.title}</h3><EvidenceTable table={table} /></section>)}
    <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950"><b>Historical data only.</b> {answer.provenance.historicalNotice}</div>
    <details className="rounded-xl border border-slate-200 bg-slate-50 p-4">
      <summary className="cursor-pointer font-medium text-slate-800"><span className="inline-flex items-center gap-3">Technical plan & import scope <ChevronDown className="h-4 w-4" /></span></summary>
      <div className="mt-4 space-y-3 text-sm text-slate-700">
        <p><b>Scope:</b> {answer.provenance.dataRowsMatched.toLocaleString('en-ZA')} matching DATA rows across {answer.provenance.imports.toLocaleString('en-ZA')} archived imports.</p>
        <p><b>Registers:</b> {answer.plan.registerTypes?.map(type => type === 'LEGAL' ? 'Legal' : 'LifeSaver 24').join(', ') || 'Captured archive'}</p>
        <p><b>Plan:</b> {answer.plan.metric} · {answer.plan.dimensions.join(', ') || 'no grouping'}{answer.plan.premiumField ? ` · field: ${answer.plan.premiumField}` : ''}{answer.plan.period ? ` · ${answer.plan.period.start} to ${answer.plan.period.end}` : ''}</p>
        {Object.entries(answer.plan.filters).map(([key, value]) => <p key={key} className="break-words"><b>{key}:</b> {value}</p>)}
        {answer.provenance.importSet?.map(item => <p key={item.id} className="break-words text-xs">Import #{item.id} · {item.registerType === 'LEGAL' ? 'Legal' : 'LifeSaver 24'} · retained {new Date(item.committedAt).toLocaleString('en-ZA')} · fingerprint {item.contentHash}</p>)}
      </div>
    </details>
  </div>
}

export function WaitingEvidence() {
  return <section aria-live="polite" className="win11-card animate-fade-in p-5"><div className="flex items-center gap-3"><Database className="h-5 w-5 text-primary" /><div><h2 className="font-semibold text-slate-900">Checking retained register evidence</h2><p className="mt-1 text-sm text-slate-600">The server is selecting a permitted read-only analysis and computing the result.</p></div></div><div className="mt-5 space-y-3"><div className="h-4 w-3/4 animate-pulse rounded bg-slate-200" /><div className="h-4 w-1/2 animate-pulse rounded bg-slate-200" /></div></section>
}