import type { ReactNode } from 'react'
import type { Sale } from '@/lib/api'
import { saleAgentKey } from '@/lib/sale-agents'
import { cn } from '@/lib/utils'

type Props = {
  sales: Sale[]
  loading: boolean
  error: string
  agentFilter: string
  onAgentFilter: (id: string) => void
}

const money = (value: number) =>
  `R${value.toLocaleString('en-ZA', { maximumFractionDigits: 0 })}`

export function SalesDashboard({
  sales,
  loading,
  error,
  agentFilter,
  onAgentFilter,
}: Props) {
  const products = new Map<string, { name: string; count: number; value: number; knownPremiums: number }>()
  const agents = new Map<string, { name: string; count: number; value: number; knownPremiums: number }>()

  sales.forEach((sale) => {
    const productName = sale.productName || 'Unspecified product'
    const product = products.get(productName) || { name: productName, count: 0, value: 0, knownPremiums: 0 }
    product.count += 1
    if (sale.premiumAmount != null) {
      product.value += sale.premiumAmount
      product.knownPremiums += 1
    }
    products.set(productName, product)

    const agentKey = saleAgentKey(sale)
    const agent = agents.get(agentKey) || {
      name: sale.agentName || 'Unassigned agent',
      count: 0,
      value: 0,
      knownPremiums: 0,
    }
    agent.count += 1
    if (sale.premiumAmount != null) {
      agent.value += sale.premiumAmount
      agent.knownPremiums += 1
    }
    agents.set(agentKey, agent)
  })

  const knownSales = sales.filter((sale) => sale.premiumAmount != null)
  const total = knownSales.reduce((sum, sale) => sum + sale.premiumAmount!, 0)

  if (loading) {
    return (
      <section className="sales-surface rounded-2xl p-6">
        <div className="h-5 w-44 animate-pulse rounded bg-gray-200" />
        <div className="mt-5 h-44 animate-pulse rounded-xl bg-gray-100" />
      </section>
    )
  }

  if (error) {
    return (
      <section role="alert" className="sales-surface rounded-2xl border-error/30 p-6 text-sm text-error">
        Unable to load dashboard records. {error}
      </section>
    )
  }

  if (!sales.length) {
    return (
      <section className="sales-surface rounded-2xl p-8 text-center">
        <p className="text-base font-semibold">No sales records in this view</p>
        <p className="mt-1 text-sm text-gray-500">Capture a sale to begin building the operational summary.</p>
      </section>
    )
  }

  return (
    <section className="sales-surface min-w-0 overflow-hidden rounded-2xl">
      <header className="border-b border-black/7 bg-[#f8fbfc] px-5 py-4">
        <p className="text-xs font-semibold uppercase tracking-[.16em] text-primary">Loaded-record summary</p>
        <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold">Sales Dashboard</h2>
            <p className="mt-1 text-sm text-gray-500">
              Summary of {sales.length} loaded records{agentFilter ? ' for the selected agent' : ''}; not a company-wide total.
            </p>
          </div>
          <p className="text-lg font-semibold text-primary">
             {knownSales.length ? money(total) : 'Not recorded'} <span className="text-xs font-normal text-gray-500">known listed monthly premium{knownSales.length < sales.length ? ` · ${sales.length - knownSales.length} not recorded` : ''}</span>
          </p>
        </div>
      </header>
      <div className="grid min-w-0 lg:grid-cols-2">
        <SummaryTable
          title="Product spread"
          headers={['Product', 'Sales', 'Value']}
          rows={[...products.values()]
            .sort((a, b) => b.count - a.count)
            .map((product) => [product.name, String(product.count), product.knownPremiums ? money(product.value) : 'Not recorded'])}
        />
        <SummaryTable
          title="Active agents"
          headers={['Agent', 'Sales', 'Value']}
          rows={[...agents.entries()]
            .sort((a, b) => b[1].count - a[1].count)
            .map(([id, agent]) => [
              <button
                key={id}
                onClick={() => onAgentFilter(id)}
                className={cn('text-left font-semibold text-primary hover:underline', agentFilter === id && 'underline')}
              >
                {agent.name}
              </button>,
              String(agent.count),
               agent.knownPremiums ? money(agent.value) : 'Not recorded',
            ])}
        />
      </div>
    </section>
  )
}

function SummaryTable({ title, headers, rows }: { title: string; headers: string[]; rows: ReactNode[][] }) {
  return (
    <div className="min-w-0 border-b border-black/7 p-5 last:border-b-0 lg:border-b-0 lg:first:border-r">
      <h3 className="mb-3 text-sm font-semibold">{title}</h3>
      <div tabIndex={0} className="sales-scroll max-w-full overflow-x-auto">
        <table className="min-w-[420px] w-full text-left text-sm">
          <thead>
            <tr className="text-xs uppercase tracking-wide text-gray-500">
              {headers.map((header) => (
                <th key={header} className="border-b border-black/8 px-2 py-2 first:pl-0 last:text-right">{header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((value, cellIndex) => (
                  <td key={cellIndex} className="border-b border-black/5 px-2 py-3 first:pl-0 last:text-right">{value}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}