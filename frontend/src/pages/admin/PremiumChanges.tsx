import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  AlertCircle, CheckCircle2, ChevronRight, Download, FileText, Info, Link2,
  Loader2, MessageCircle, RefreshCw, TrendingUp, Unlink,
} from 'lucide-react'
import {
  downloadAllPremiumLetters, downloadBatchPremiumLetters, downloadPremiumIncreasePdf,
  getPremiumChanges, getProducts, sendPremiumIncreaseWhatsApp, updateProduct,
  type PremiumChange, type Product,
} from '@/lib/api'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import Products from './Products'
import PolicyPremiumPanel from './PolicyPremiumPanel'
import QlinkPayrollRuns from './QlinkPayrollRuns'

const STORAGE_KEY = 'cortex_product_links'

type WorksheetProduct = { productName: string; currentPremium: number }
type PremiumDraft = { premium: string; effectiveDate: string; status: string; error: string }
type RateRow = WorksheetProduct & {
  baselinePremium: number
  product?: Product
  isManualLink: boolean
}

const worksheetProducts: WorksheetProduct[] = [
  { productName: 'Lifesaver 24 Basic', currentPremium: 259 },
  { productName: 'Lifesaver 24 Plus', currentPremium: 349 },
  { productName: 'Lifesaver legal Basic', currentPremium: 179 },
  { productName: 'Lifesaver legal Plus', currentPremium: 299 },
]

const money = (amount: number) =>
  `R ${Number(amount).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

function normalizeProductName(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

function createInitialDrafts() {
  return Object.fromEntries(
    worksheetProducts.map((product) => [
      product.productName,
      { premium: '', effectiveDate: '', status: '', error: '' },
    ]),
  ) as Record<string, PremiumDraft>
}

function loadSavedLinks(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
  } catch {
    return {}
  }
}

function productAutoMatch(product: Product, worksheetProduct: WorksheetProduct) {
  return normalizeProductName(product.name) === normalizeProductName(worksheetProduct.productName)
}

export default function PremiumChanges() {
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedTab = searchParams.get('tab')
  const activeTab = requestedTab === 'products' || requestedTab === 'letters' || requestedTab === 'policies' || requestedTab === 'qlink' ? requestedTab : 'rates'
  const [products, setProducts] = useState<Product[]>([])
  const [drafts, setDrafts] = useState<Record<string, PremiumDraft>>(createInitialDrafts)
  const [loadingProducts, setLoadingProducts] = useState(true)
  const [productsError, setProductsError] = useState('')
  const [manualLinks, setManualLinks] = useState<Record<string, number>>(loadSavedLinks)
  const [changes, setChanges] = useState<PremiumChange[]>([])
  const [loadingChanges, setLoadingChanges] = useState(true)
  const [changesError, setChangesError] = useState('')
  const [savingProduct, setSavingProduct] = useState('')
  const [letterBusyId, setLetterBusyId] = useState<number | null>(null)
  const [waBusyId, setWaBusyId] = useState<number | null>(null)
  const [batchBusyProduct, setBatchBusyProduct] = useState('')
  const [allLettersBusy, setAllLettersBusy] = useState(false)
  const [letterError, setLetterError] = useState('')
  const [waStatus, setWaStatus] = useState('')

  async function loadProducts() {
    setLoadingProducts(true)
    setProductsError('')
    try {
      const result = await getProducts(1, 100)
      setProducts(result.data)
    } catch (error) {
      setProducts([])
      setProductsError(error instanceof Error ? error.message : 'Product rates could not be loaded.')
    } finally {
      setLoadingProducts(false)
    }
  }

  async function loadChanges() {
    setLoadingChanges(true)
    setChangesError('')
    try {
      setChanges(await getPremiumChanges())
    } catch (error) {
      setChanges([])
      setChangesError(error instanceof Error ? error.message : 'Premium change letters could not be loaded.')
    } finally {
      setLoadingChanges(false)
    }
  }

  useEffect(() => {
    if (activeTab === 'rates') void loadProducts()
    void loadChanges()
  }, [activeTab])

  function selectTab(tab: string) {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.set('tab', tab)
      return next
    })
  }

  const rows = useMemo<RateRow[]>(() => worksheetProducts.map((worksheet) => {
    const autoMatch = products.find((product) => productAutoMatch(product, worksheet))
    const manualMatch = manualLinks[worksheet.productName]
      ? products.find((product) => product.id === manualLinks[worksheet.productName])
      : undefined
    const product = autoMatch ?? manualMatch

    return {
      ...worksheet,
      baselinePremium: worksheet.currentPremium,
      product,
      currentPremium: product?.premiumAmount ?? worksheet.currentPremium,
      isManualLink: !autoMatch && !!manualMatch,
    }
  }), [manualLinks, products])

  function updateDraft(productName: string, updates: Partial<PremiumDraft>) {
    setDrafts((current) => ({
      ...current,
      [productName]: { ...current[productName], ...updates },
    }))
  }

  function linkProduct(worksheetName: string, databaseProductId: number) {
    const nextLinks = { ...manualLinks, [worksheetName]: databaseProductId }
    setManualLinks(nextLinks)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(nextLinks))
    updateDraft(worksheetName, { error: '', status: '' })
  }

  function unlinkProduct(worksheetName: string) {
    const nextLinks = { ...manualLinks }
    delete nextLinks[worksheetName]
    setManualLinks(nextLinks)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(nextLinks))
  }

  function validateRow(row: RateRow) {
    const draft = drafts[row.productName]
    const nextPremium = Number(draft.premium)

    if (!row.product) {
      updateDraft(row.productName, { error: 'Link this worksheet line to a database product first.', status: '' })
      return null
    }
    if (!draft.premium || !Number.isFinite(nextPremium) || nextPremium <= 0) {
      updateDraft(row.productName, { error: 'Enter a valid new premium amount.', status: '' })
      return null
    }
    if (!draft.effectiveDate) {
      updateDraft(row.productName, { error: 'Select the date to print on letters.', status: '' })
      return null
    }
    return { draft, nextPremium }
  }

  async function handleUpdate(row: RateRow) {
    const valid = validateRow(row)
    if (!valid || !row.product) return

    setSavingProduct(row.productName)
    updateDraft(row.productName, { error: '', status: '' })
    try {
      const updated = await updateProduct(row.product.id, { premiumAmount: valid.nextPremium })
      setProducts((current) => current.map((product) => product.id === updated.id ? updated : product))
      updateDraft(row.productName, {
        premium: '',
        status: `Rate saved. Letter date: ${new Date(valid.draft.effectiveDate).toLocaleDateString('en-ZA')}`,
      })
    } catch {
      updateDraft(row.productName, { error: 'Could not update this premium. Please try again.', status: '' })
    } finally {
      setSavingProduct('')
    }
  }

  async function handleGenerateAllLetters(row: RateRow) {
    const valid = validateRow(row)
    if (!valid || !row.product) return

    setBatchBusyProduct(row.productName)
    updateDraft(row.productName, { error: '', status: '' })
    try {
      await downloadBatchPremiumLetters(
        {
          productId: row.product.id,
          newAmount: valid.nextPremium,
          effectiveDate: valid.draft.effectiveDate,
          reason: 'Product-wide premium update',
        },
        row.product.name,
      )
      updateDraft(row.productName, { status: 'Letters generated for affected policies.' })
      void loadChanges()
    } catch (error) {
      updateDraft(row.productName, {
        error: error instanceof Error ? error.message : 'Could not generate the letters.',
        status: '',
      })
    } finally {
      setBatchBusyProduct('')
    }
  }

  async function handleDownloadAllLetters() {
    setLetterError('')
    setAllLettersBusy(true)
    try {
      await downloadAllPremiumLetters()
    } catch (error) {
      setLetterError(error instanceof Error ? error.message : 'Could not generate the combined letters PDF.')
    } finally {
      setAllLettersBusy(false)
    }
  }

  async function handleDownloadLetter(change: PremiumChange) {
    setLetterError('')
    setLetterBusyId(change.id)
    try {
      await downloadPremiumIncreasePdf(change.id, change.policyNumber, change.source)
    } catch (error) {
      setLetterError(error instanceof Error ? error.message : 'Could not generate the letter.')
    } finally {
      setLetterBusyId(null)
    }
  }

  async function handleSendLetterWhatsApp(change: PremiumChange) {
    setLetterError('')
    setWaStatus('')
    setWaBusyId(change.id)
    try {
      const result = await sendPremiumIncreaseWhatsApp(change.id, change.source)
      setWaStatus(`Letter for ${change.policyNumber ?? `change #${change.id}`} sent via WhatsApp (${result.phone}).`)
    } catch (error) {
      setLetterError(error instanceof Error ? error.message : 'Could not send the letter via WhatsApp.')
    } finally {
      setWaBusyId(null)
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8">
      <section className="overflow-hidden rounded-[1.5rem] border border-slate-200 bg-[#f5f8fc] shadow-[0_18px_50px_-34px_rgba(15,48,89,0.45)]">
        <header className="border-b border-slate-200 bg-[linear-gradient(115deg,#fafdff_0%,#edf4ff_57%,#e7f0fc_100%)] px-5 py-6 sm:px-7">
          <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-start">
            <div className="flex gap-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-white/80 bg-[#dceafe] text-[#185ca8] shadow-sm">
                <TrendingUp className="h-6 w-6" aria-hidden="true" />
              </div>
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#3971ad]">CORTEX workspace</p>
                <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[#182b44]">Premium Rates</h1>
                <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-600">
                  Manage catalogue rates separately from individual policy premiums and customer notices.
                </p>
              </div>
            </div>
            {activeTab === 'rates' && <div className="rounded-xl border border-[#c9d9ed] bg-white/70 px-3.5 py-2 text-xs leading-5 text-slate-600">
              <span className="font-semibold text-[#1c4f87]">4 worksheet lines</span>
              <span className="mx-2 text-slate-300">|</span>
              Database rates appear only after a product is linked.
            </div>}
          </div>
        </header>

        <Tabs value={activeTab} onValueChange={selectTab} activationMode="manual" className="p-3 sm:p-5">
          <TabsList aria-label="Premium Rates sections" className="mb-5 w-full max-w-2xl border-[#d5e0ed] bg-[#e9eff7]">
            <TabsTrigger value="rates" className="data-[state=active]:bg-white data-[state=active]:text-[#185ca8]">
              Product rates
            </TabsTrigger>
            <TabsTrigger value="products" className="data-[state=active]:bg-white data-[state=active]:text-[#185ca8]">
              Products
            </TabsTrigger>
            <TabsTrigger value="policies" className="data-[state=active]:bg-white data-[state=active]:text-[#185ca8]">
              Policy premiums
            </TabsTrigger>
            <TabsTrigger value="qlink" className="data-[state=active]:bg-white data-[state=active]:text-[#185ca8]">
              Q-Link payroll
            </TabsTrigger>
            <TabsTrigger value="letters" className="data-[state=active]:bg-white data-[state=active]:text-[#185ca8]">
              Customer letters
              {changes.length > 0 && (
                <span className="rounded-full bg-[#dbeafe] px-1.5 py-0.5 text-[10px] font-bold text-[#1f5eaa]">
                  {changes.length}
                </span>
              )}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="rates" className="m-0 space-y-4 focus-visible:outline-none">
            <div className="flex flex-col gap-3 rounded-xl border border-[#cddceb] bg-[#eff6fd] px-4 py-3 text-sm text-[#355879] sm:flex-row sm:items-center">
              <Info className="h-4 w-4 shrink-0 text-[#3475b9]" aria-hidden="true" />
              <p>
                <strong className="font-semibold text-[#254b70]">Catalogue product price updates save immediately.</strong>{' '}
                They do not update any policy premium. The date on catalogue letters does not schedule a policy change; use Policy premiums for a specific client policy.
              </p>
            </div>
            {productsError ? (
              <FailurePanel message={productsError} onRetry={() => void loadProducts()} />
            ) : (
              <RatesTable
                rows={rows}
                products={products}
                drafts={drafts}
                loading={loadingProducts}
                savingProduct={savingProduct}
                batchBusyProduct={batchBusyProduct}
                onLink={linkProduct}
                onUnlink={unlinkProduct}
                onDraftChange={updateDraft}
                onUpdate={handleUpdate}
                onGenerateLetters={handleGenerateAllLetters}
              />
            )}
          </TabsContent>

          <TabsContent value="products" className="m-0 focus-visible:outline-none">
            <Products embedded onSaved={() => { void loadProducts(); void loadChanges() }} />
          </TabsContent>

          <TabsContent value="policies" className="m-0 focus-visible:outline-none">
            <PolicyPremiumPanel changes={changes} refresh={loadChanges} />
          </TabsContent>

          <TabsContent value="qlink" className="m-0 focus-visible:outline-none">
            <QlinkPayrollRuns />
          </TabsContent>

          <TabsContent value="letters" className="m-0 space-y-4 focus-visible:outline-none">
            <LettersPanel
              changes={changes}
              loading={loadingChanges}
              error={changesError}
              letterError={letterError}
              whatsappStatus={waStatus}
              allLettersBusy={allLettersBusy}
              letterBusyId={letterBusyId}
              waBusyId={waBusyId}
              onRetry={() => void loadChanges()}
              onDownloadAll={() => void handleDownloadAllLetters()}
              onDownload={(change) => void handleDownloadLetter(change)}
              onWhatsApp={(change) => void handleSendLetterWhatsApp(change)}
            />
          </TabsContent>
        </Tabs>
      </section>
    </div>
  )
}

function RatesTable({
  rows, products, drafts, loading, savingProduct, batchBusyProduct,
  onLink, onUnlink, onDraftChange, onUpdate, onGenerateLetters,
}: {
  rows: RateRow[]
  products: Product[]
  drafts: Record<string, PremiumDraft>
  loading: boolean
  savingProduct: string
  batchBusyProduct: string
  onLink: (worksheetName: string, productId: number) => void
  onUnlink: (worksheetName: string) => void
  onDraftChange: (name: string, updates: Partial<PremiumDraft>) => void
  onUpdate: (row: RateRow) => void
  onGenerateLetters: (row: RateRow) => void
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-[#cdd9e6] bg-white shadow-[0_8px_20px_-18px_rgba(20,68,115,0.7)]">
      <div className="border-b border-[#cdd9e6] bg-[#eaf1f8] px-4 py-3">
        <h2 className="text-sm font-semibold text-[#1e3854]">Product rate worksheet</h2>
        <p className="mt-0.5 text-xs text-slate-500">Baseline amounts are worksheet references. Linked database rates are the live saved amounts.</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[920px] border-collapse text-left">
          <thead className="bg-[#f6f9fc] text-[11px] font-bold uppercase tracking-[0.08em] text-[#58708a]">
            <tr>
              <th className="border border-[#d7e1eb] px-4 py-3">Worksheet product</th>
              <th className="border border-[#d7e1eb] px-4 py-3 text-right">Baseline rate</th>
              <th className="border border-[#d7e1eb] px-4 py-3 text-right">Live database rate</th>
              <th className="border border-[#d7e1eb] px-4 py-3">New premium</th>
              <th className="border border-[#d7e1eb] px-4 py-3">Letter date</th>
              <th className="border border-[#d7e1eb] px-4 py-3 text-center">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? <SkeletonRows /> : rows.map((row) => (
              <RateTableRow
                key={row.productName}
                row={row}
                products={products}
                draft={drafts[row.productName]}
                saving={savingProduct === row.productName}
                generatingLetters={batchBusyProduct === row.productName}
                onLink={onLink}
                onUnlink={onUnlink}
                onDraftChange={onDraftChange}
                onUpdate={onUpdate}
                onGenerateLetters={onGenerateLetters}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function RateTableRow({
  row, products, draft, saving, generatingLetters,
  onLink, onUnlink, onDraftChange, onUpdate, onGenerateLetters,
}: {
  row: RateRow
  products: Product[]
  draft: PremiumDraft
  saving: boolean
  generatingLetters: boolean
  onLink: (worksheetName: string, productId: number) => void
  onUnlink: (worksheetName: string) => void
  onDraftChange: (name: string, updates: Partial<PremiumDraft>) => void
  onUpdate: (row: RateRow) => void
  onGenerateLetters: (row: RateRow) => void
}) {
  const linked = !!row.product
  return (
    <tr className="align-top hover:bg-[#f8fbff]">
      <td className="border border-[#d7e1eb] px-4 py-3">
        <p className="text-sm font-semibold text-[#203850]">{row.productName}</p>
        {linked ? (
          <p className="mt-1 flex items-center gap-1 text-xs text-[#397358]">
            <CheckCircle2 className="h-3.5 w-3.5" />
            {row.product?.name}
            {row.isManualLink && (
              <button onClick={() => onUnlink(row.productName)} className="ml-1 inline-flex items-center gap-1 font-medium text-[#8b5b2d] underline underline-offset-2">
                <Unlink className="h-3 w-3" />Unlink
              </button>
            )}
          </p>
        ) : (
          <div className="mt-2 flex items-center gap-2">
            <Link2 className="h-3.5 w-3.5 text-[#8b6a2e]" />
            <select
              aria-label={`Link ${row.productName} to a database product`}
              defaultValue=""
              onChange={(event) => {
                const id = Number(event.target.value)
                if (id) onLink(row.productName, id)
              }}
              className="h-8 max-w-[230px] rounded-md border border-[#d8c795] bg-[#fffdf5] px-2 text-xs text-[#655125] focus:outline-none focus:ring-2 focus:ring-[#5b9bd5]"
            >
              <option value="" disabled>Link database product…</option>
              {products.map((product) => <option key={product.id} value={product.id}>{product.name} ({money(product.premiumAmount)})</option>)}
            </select>
          </div>
        )}
      </td>
      <td className="border border-[#d7e1eb] px-4 py-3 text-right text-sm text-slate-500">{money(row.baselinePremium)}</td>
      <td className="border border-[#d7e1eb] px-4 py-3 text-right">
        <span className={linked ? 'text-sm font-semibold text-[#193b60]' : 'text-sm text-slate-400'}>
          {linked ? money(row.currentPremium) : 'Not linked'}
        </span>
      </td>
      <td className="border border-[#d7e1eb] px-4 py-3">
        <label className="sr-only" htmlFor={`premium-${row.productName}`}>{row.productName} new premium</label>
        <div className="relative">
          <span className="absolute left-3 top-2 text-sm text-slate-400">R</span>
          <input
            id={`premium-${row.productName}`}
            type="number"
            min={0}
            step="0.01"
            disabled={!linked}
            value={draft.premium}
            onChange={(event) => onDraftChange(row.productName, { premium: event.target.value, error: '', status: '' })}
            placeholder="0.00"
            className="h-9 w-32 rounded-lg border border-[#c9d7e5] bg-white pl-7 pr-2 text-sm text-[#1c3650] outline-none transition focus:border-[#4387c9] focus:ring-2 focus:ring-[#b8d7f3] disabled:bg-slate-50 disabled:text-slate-400"
          />
        </div>
      </td>
      <td className="border border-[#d7e1eb] px-4 py-3">
        <label className="sr-only" htmlFor={`date-${row.productName}`}>{row.productName} letter date</label>
        <input
          id={`date-${row.productName}`}
          type="date"
          disabled={!linked}
          value={draft.effectiveDate}
          onChange={(event) => onDraftChange(row.productName, { effectiveDate: event.target.value, error: '', status: '' })}
          className="h-9 rounded-lg border border-[#c9d7e5] bg-white px-2 text-sm text-[#1c3650] outline-none transition focus:border-[#4387c9] focus:ring-2 focus:ring-[#b8d7f3] disabled:bg-slate-50 disabled:text-slate-400"
        />
      </td>
      <td className="border border-[#d7e1eb] px-4 py-3">
        <div className="flex flex-col items-center gap-1.5">
          <button type="button" onClick={() => onUpdate(row)} disabled={!linked || saving} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#256bb0] px-3 text-xs font-semibold text-white shadow-sm transition hover:bg-[#185a9b] disabled:cursor-not-allowed disabled:opacity-45">
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{saving ? 'Saving' : 'Update rate'}
          </button>
          <button type="button" onClick={() => onGenerateLetters(row)} disabled={!linked || generatingLetters} className="inline-flex h-7 items-center gap-1 rounded-md border border-[#bcd0e4] bg-[#f8fbff] px-2.5 text-[11px] font-semibold text-[#28649d] transition hover:bg-[#eaf4fe] disabled:cursor-not-allowed disabled:opacity-45">
            <FileText className="h-3.5 w-3.5" />{generatingLetters ? 'Generating' : 'All letters'}
          </button>
          {draft.error && <p role="alert" className="max-w-[170px] text-center text-[11px] leading-4 text-[#b23b3b]">{draft.error}</p>}
          {draft.status && <p role="status" className="max-w-[170px] text-center text-[11px] leading-4 text-[#28704d]">{draft.status}</p>}
        </div>
      </td>
    </tr>
  )
}

function LettersPanel({
  changes, loading, error, letterError, whatsappStatus, allLettersBusy, letterBusyId, waBusyId,
  onRetry, onDownloadAll, onDownload, onWhatsApp,
}: {
  changes: PremiumChange[]
  loading: boolean
  error: string
  letterError: string
  whatsappStatus: string
  allLettersBusy: boolean
  letterBusyId: number | null
  waBusyId: number | null
  onRetry: () => void
  onDownloadAll: () => void
  onDownload: (change: PremiumChange) => void
  onWhatsApp: (change: PremiumChange) => void
}) {
  return (
    <>
      <div className="flex flex-col gap-4 rounded-xl border border-[#cdd9e6] bg-white p-4 shadow-[0_8px_20px_-18px_rgba(20,68,115,0.7)] sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold text-[#1e3854]">Premium increase letters</h2>
          <p className="mt-1 text-xs text-slate-500">Download individual notices or send each available notice through WhatsApp.</p>
        </div>
        <button type="button" onClick={onDownloadAll} disabled={allLettersBusy || changes.length === 0} className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-[#b9cfe3] bg-[#f5faff] px-3.5 text-xs font-semibold text-[#27639d] transition hover:bg-[#e8f3fe] disabled:cursor-not-allowed disabled:opacity-45">
          <Download className="h-4 w-4" />{allLettersBusy ? 'Generating letters' : 'Download all letters'}
        </button>
      </div>
      {error ? <FailurePanel message={error} onRetry={onRetry} /> : loading ? <LetterSkeleton /> : changes.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#c6d5e4] bg-white px-6 py-14 text-center">
          <FileText className="mx-auto h-7 w-7 text-[#79a7d0]" />
          <h3 className="mt-3 text-sm font-semibold text-[#29425b]">No letter records yet</h3>
          <p className="mx-auto mt-1 max-w-md text-sm leading-6 text-slate-500">Generate product-wide letters from the Product rates tab once a linked product, new premium and letter date are ready.</p>
        </div>
      ) : (
        <LettersTable changes={changes} letterBusyId={letterBusyId} waBusyId={waBusyId} onDownload={onDownload} onWhatsApp={onWhatsApp} />
      )}
      {letterError && <p role="alert" className="rounded-lg border border-[#efcaca] bg-[#fff6f6] px-3 py-2 text-xs text-[#a23434]">{letterError}</p>}
      {whatsappStatus && <p role="status" className="rounded-lg border border-[#c6e3d0] bg-[#f2faf5] px-3 py-2 text-xs text-[#29704c]">{whatsappStatus}</p>}
    </>
  )
}

function LettersTable({ changes, letterBusyId, waBusyId, onDownload, onWhatsApp }: {
  changes: PremiumChange[]
  letterBusyId: number | null
  waBusyId: number | null
  onDownload: (change: PremiumChange) => void
  onWhatsApp: (change: PremiumChange) => void
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-[#cdd9e6] bg-white shadow-[0_8px_20px_-18px_rgba(20,68,115,0.7)]">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[700px] border-collapse">
          <thead className="bg-[#eaf1f8] text-left text-[11px] font-bold uppercase tracking-[0.08em] text-[#58708a]">
            <tr>
              <th className="border border-[#d7e1eb] px-4 py-3">Policy / product</th>
              <th className="border border-[#d7e1eb] px-4 py-3">Change detail</th>
              <th className="border border-[#d7e1eb] px-4 py-3 text-right">Notice actions</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((change) => (
              <tr key={`${change.source}-${change.id}`} className="hover:bg-[#f8fbff]">
                <td className="border border-[#d7e1eb] px-4 py-3">
                  <p className="text-sm font-semibold text-[#203850]">
                    {change.policyNumber ?? `Policy #${change.policyId ?? '—'}`}
                  </p>
                  {change.productName && <p className="mt-0.5 text-xs text-slate-500">{change.productName}</p>}
                </td>
                <td className="border border-[#d7e1eb] px-4 py-3 text-xs leading-5 text-slate-600">
                  {money(Number(change.currentAmount))}
                  <ChevronRight className="mx-1 inline h-3.5 w-3.5 text-[#6492bd]" />
                  {money(Number(change.newAmount))}
                  <br />
                      Effective date: {change.effectiveDate ? new Date(change.effectiveDate).toLocaleDateString('en-ZA') : '—'}
                  <span className="mx-1 text-slate-300">|</span>
                  {change.status}
                </td>
                <td className="border border-[#d7e1eb] px-4 py-3">
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => onDownload(change)}
                      disabled={letterBusyId === change.id}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#bcd0e4] px-3 text-xs font-semibold text-[#28649d] hover:bg-[#eff7ff] disabled:opacity-45"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {letterBusyId === change.id ? 'Generating' : 'PDF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onWhatsApp(change)}
                      disabled={waBusyId === change.id || change.source === 'native'}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#b9d9c8] bg-[#f4fbf7] px-3 text-xs font-semibold text-[#28704d] hover:bg-[#e8f6ee] disabled:opacity-45"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      {change.source === 'native' ? 'Use policy notice status' : waBusyId === change.id ? 'Sending' : 'WhatsApp'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function FailurePanel({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div role="alert" className="rounded-xl border border-[#edc8c8] bg-[#fff8f8] px-5 py-8 text-center"><AlertCircle className="mx-auto h-6 w-6 text-[#bc5151]" /><p className="mt-3 text-sm font-semibold text-[#7c3030]">This section could not be loaded</p><p className="mt-1 text-sm text-[#925151]">{message}</p><button type="button" onClick={onRetry} className="mt-4 inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#e4bcbc] bg-white px-3 text-xs font-semibold text-[#9a3f3f] hover:bg-[#fff1f1]"><RefreshCw className="h-3.5 w-3.5" />Try again</button></div>
}

function SkeletonRows() {
  return <>{Array.from({ length: 4 }, (_, index) => <tr key={index}>{Array.from({ length: 6 }, (_, cell) => <td key={cell} className="border border-[#d7e1eb] px-4 py-4"><div className="h-4 animate-pulse rounded bg-[#e8eff6]" /></td>)}</tr>)}</>
}

function LetterSkeleton() {
  return <div className="overflow-hidden rounded-xl border border-[#cdd9e6] bg-white">{Array.from({ length: 3 }, (_, index) => <div key={index} className="flex items-center justify-between border-b border-[#d7e1eb] px-4 py-4 last:border-0"><div className="space-y-2"><div className="h-4 w-40 animate-pulse rounded bg-[#e8eff6]" /><div className="h-3 w-60 animate-pulse rounded bg-[#eef3f8]" /></div><div className="h-8 w-28 animate-pulse rounded bg-[#e8eff6]" /></div>)}</div>
}