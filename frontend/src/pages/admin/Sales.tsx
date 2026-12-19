import { useCallback, useEffect, useMemo, useState } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger, tabListClassName, tabTriggerClassName } from '@/components/ui/tabs'
import { Link, useSearchParams } from 'react-router-dom'
import { getSales, updateSaleStatus, getProducts, captureSale, getSaleAgents, reassignSaleAgent, type Sale, type Product, type PaginationInfo, type CaptureSalePayload, type SaleAgentOption, type RegisterAgentOption } from '@/lib/api'
import { nativeAgentKey, parseSaleAgentKey, registerAgentKey, saleAgentKey } from '@/lib/sale-agents'
import { useAuth } from '@/context/AuthContext'
import { getSalesTab, salesTabs, salesTabSearch, type SalesTab } from '@/lib/sales-navigation'
import { SalesDashboard } from './SalesDashboard'
import { SalesPipeline } from './SalesPipeline'
import { SalesCapture, type CaptureForm, type Validation } from './SalesCapture'
import './sales.css'

const PAGE_SIZE = 20
const initialForm: CaptureForm = {
  clientFirstName: '', clientSurname: '', clientId: '', clientMobile: '', clientAddress: '',
  clientPersal: '', clientDepartment: '', clientFirstDebitDate: '', dependants: '',
  validationAgentName: '', productId: '', collectionMethod: 'PERSAL', assignedAgentId: '',
}
const updateMap: Record<string, string> = {
  new: 'NEW', qa_pending: 'QA_PENDING', qa_passed: 'QA_APPROVED',
  exported_awaiting_outcome: 'QA_APPROVED', qlink_uploaded: 'QA_APPROVED',
  repair: 'QA_REJECTED', cancelled: 'CANCELLED',
}
function validate(form: CaptureForm): Validation {
  return {
    id: form.clientId.replace(/\D/g, '').length === 13,
    mobile: form.clientMobile.replace(/\D/g, '').length === 10,
    spelling: form.clientSurname.trim().length >= 2 && form.clientAddress.trim().length >= 6 && !/\s{2,}/.test(`${form.clientSurname} ${form.clientAddress}`),
  }
}

export default function Sales() {
 const { user } = useAuth()
 const [params, setParams] = useSearchParams()
 const tab = getSalesTab(params)
 const lead = params.get('leadId')
 const leadId = lead && /^\d+$/.test(lead) && Number(lead) > 0 ? Number(lead) : null
 const [products, setProducts] = useState<Product[]>([])
 const [productError, setProductError] = useState('')
 const [summary, setSummary] = useState<Sale[]>([])
 const [summaryTotal, setSummaryTotal] = useState(0)
 const [summaryLoading, setSummaryLoading] = useState(true)
 const [summaryError, setSummaryError] = useState('')
 const [sales, setSales] = useState<Sale[]>([])
 const [loading, setLoading] = useState(true)
 const [error, setError] = useState('')
 const [agentFilter, setAgentFilter] = useState('')
 const [showFormer, setShowFormer] = useState(false)
 const [view, setView] = useState<'kanban' | 'table'>('kanban')
 const [page, setPage] = useState(1)
 const [pagination, setPagination] = useState<PaginationInfo>({ page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 })
 const freshForm = useCallback((): CaptureForm => ({
   ...initialForm,
   validationAgentName: user ? `${user.firstName} ${user.lastName}` : '',
   // Admins / QA officers must pick the agent; agents are always credited themselves.
   assignedAgentId: '',
 }), [user])
 const [form, setForm] = useState<CaptureForm>(freshForm)
 const [saleAgents, setSaleAgents] = useState<SaleAgentOption[]>([])
 const [registerAgents, setRegisterAgents] = useState<RegisterAgentOption[]>([])
 const [canAssign, setCanAssign] = useState(false)
 const [reassigningId, setReassigningId] = useState<number | null>(null)
 const [reassignMessage, setReassignMessage] = useState('')
 const [stage, setStage] = useState<'capture' | 'validation' | 'qa-bay'>('capture')
 const [status, setStatus] = useState<'Draft' | 'A' | 'T'>('Draft')
 const [message, setMessage] = useState('Capture the sale details, then submit for validation.')
 const [capturing, setCapturing] = useState(false)
 const validation = validate(form)
 // The logged-in user loads asynchronously; prefill the validation agent name.
 useEffect(() => {
   if (!user) return
   setForm((previous) => ({
     ...previous,
     validationAgentName: previous.validationAgentName || `${user.firstName} ${user.lastName}`,
   }))
 }, [user])
 useEffect(() => {
   getSaleAgents()
     .then((result) => { setSaleAgents(result.agents); setRegisterAgents(result.registerAgents); setCanAssign(result.canAssign) })
     .catch(() => { setSaleAgents([]); setCanAssign(false) })
 }, [])
 useEffect(() => {
   getProducts(1, 100)
     .then((result) => setProducts(result.data))
     .catch(() => setProductError('Products could not be loaded. Refresh the page and try again.'))
 }, [])
 const loadSummary = useCallback(async () => {
   setSummaryLoading(true); setSummaryError('')
   try {
     const result = await getSales({ ...parseSaleAgentKey(agentFilter), includeFormer: showFormer }, 1, 200)
     setSummary(result.data)
     setSummaryTotal(result.pagination.total)
   } catch (caught: any) {
     setSummaryError(caught?.message || 'The sales summary is unavailable.')
   } finally { setSummaryLoading(false) }
 }, [agentFilter, showFormer])
 const loadPipeline = useCallback(async () => {
   setLoading(true); setError('')
   try {
     const result = await getSales({ ...parseSaleAgentKey(agentFilter), includeFormer: showFormer }, view === 'table' ? page : 1, view === 'table' ? PAGE_SIZE : 200)
     setSales(result.data); setPagination(result.pagination)
   } catch (caught: any) {
     setError(caught?.message || 'The pipeline could not be loaded.')
   } finally { setLoading(false) }
 }, [agentFilter, showFormer, page, view])
 useEffect(() => { loadSummary() }, [loadSummary])
 useEffect(() => { loadPipeline() }, [loadPipeline])
 useEffect(() => { setPage(1) }, [agentFilter, showFormer, view])
 const changeTab = (value: string) => setParams(salesTabSearch(params, value as SalesTab))
 const change = (key: keyof CaptureForm, value: string) => {
   setForm((previous) => ({ ...previous, [key]: value }))
   if (stage === 'qa-bay') { setStage('validation'); setStatus('A') }
 }
 const submitSale = () => {
   const issue = canAssign && !form.assignedAgentId
     ? 'Choose the agent this sale belongs to in "Assign to agent".'
     : !form.productId
     ? 'Select a Product before submitting.'
     : !form.clientFirstName.trim()
       ? 'Capture the Client First Name before submitting.'
       : !validation.id || !validation.mobile || !validation.spelling
         ? 'Submit Sale blocked: validate the ID, mobile number, and spelling checks.'
         : null
   if (issue) {
     setStage('capture')
     setStatus('Draft')
     setMessage(issue)
     return
   }
   setStage('validation')
   setStatus('A')
   setMessage('Review all details, capture the Validation Agent Name, then submit validation.')
 }
 const submitValidation = async () => {
   const mobile = form.clientMobile.replace(/\D/g, '')
   const issue = !validation.id || !validation.mobile || !validation.spelling || !form.validationAgentName.trim()
     ? 'Validation cannot submit until all checks pass and Validation Agent Name is captured.'
     : !form.clientFirstName.trim() ? 'Capture the Client First Name before submitting.'
     : !form.clientSurname.trim() ? 'Capture the Client Surname before submitting.'
     : !form.productId ? 'Select a Product before submitting.'
     : !/^0\d{9}$/.test(mobile) ? 'Client Mobile Number must be 10 digits starting with 0.'
     : form.collectionMethod === 'PERSAL' && (!form.clientPersal.trim() || !form.clientDepartment.trim())
       ? 'Persal sales need the Client Persal number and Client Department. Capture them, or switch Collection Method to Debit Order.'
     : canAssign && !form.assignedAgentId ? 'Select the agent this sale is assigned to.'
     : null
   if (issue) { setMessage(issue); return }
   const payload: CaptureSalePayload = {
     productId: Number(form.productId),
     collectionMethod: form.collectionMethod,
     firstName: form.clientFirstName.trim(),
     lastName: form.clientSurname.trim(),
     idNumber: form.clientId.replace(/\D/g, ''),
     cellphone: mobile,
     address1: form.clientAddress.trim() || undefined,
     firstDebitDate: form.clientFirstDebitDate || undefined,
     department: form.collectionMethod === 'PERSAL' ? form.clientDepartment.trim() || undefined : undefined,
     persalNumber: form.collectionMethod === 'PERSAL' ? form.clientPersal.trim() || undefined : undefined,
     validationAgent: form.validationAgentName.trim(),
     agentId: canAssign && form.assignedAgentId ? Number(form.assignedAgentId) : undefined,
     dependants: form.dependants.trim() ? form.dependants.split('\n').map((name) => ({ name: name.trim() })).filter((x) => x.name) : undefined,
     ...(leadId ? { leadId } : {}),
   }
   setCapturing(true)
   try {
     const result = await captureSale(payload)
     setStage('qa-bay'); setStatus('T'); setMessage(result.message)
     setForm(freshForm())
     loadSummary(); loadPipeline()
   } catch (caught: any) {
     setMessage(caught?.message || 'Capture failed. The sale was not saved.')
   } finally { setCapturing(false) }
 }
 const reassign = async (sale: Sale, agentId: number) => {
   setReassigningId(sale.id); setReassignMessage('')
   try {
     const result = await reassignSaleAgent(sale.id, agentId)
     const update = (list: Sale[]) => list.map((item) => item.id === sale.id && item.origin !== 'sync'
       ? { ...item, agentId: result.agentId, agentName: result.agentName } : item)
     setSales(update); setSummary(update)
     setReassignMessage(`Sale for ${sale.clientName} is now assigned to ${result.agentName}.`)
   } catch (caught: any) {
     setReassignMessage(caught?.message || 'The sale could not be reassigned.')
   } finally { setReassigningId(null) }
 }
 const clearLead = () => {
   const next = new URLSearchParams(params)
   ;['leadId', 'name', 'contact'].forEach((key) => next.delete(key))
   setParams(next)
 }
 const changeStatus = async (id: number, newStatus: string) => {
   try {
     await updateSaleStatus(id, updateMap[newStatus] || newStatus)
     setSales((previous) => previous.map((sale) => sale.id === id ? { ...sale, status: newStatus } : sale))
     setSummary((previous) => previous.map((sale) => sale.id === id ? { ...sale, status: newStatus } : sale))
   } catch (caught: any) {
     setError(caught?.message || 'The sale stage could not be updated.')
   }
 }
 // Filter options: app agents (sales captured in Cortex), agents named in the
 // historical register, and FoxPro agents seen in the loaded sales.
 const agentGroups = useMemo(() => {
   const app = saleAgents.map((agent) => ({ key: nativeAgentKey(agent.id), name: agent.name }))
   const register = registerAgents
     .filter((agent) => showFormer || !agent.former)
     .map((agent) => ({ key: registerAgentKey(agent.name), name: `${agent.name}${agent.former ? ' (former)' : ''} (${agent.sales.toLocaleString()})` }))
   const known = new Set([...app, ...register].map((a) => a.key))
   const other = new Map<string, { key: string; name: string }>()
   summary.forEach((sale) => {
     const key = saleAgentKey(sale)
     if (known.has(key) || other.has(key)) return
     other.set(key, { key, name: sale.origin === 'sync' ? `${sale.agentName || 'Agent'} (FoxPro)` : sale.agentName || 'Unassigned' })
   })
   const byName = (a: { name: string }, b: { name: string }) => (a.name ?? '').localeCompare(b.name ?? '')
   return { app: app.sort(byName), register: register.sort(byName), other: [...other.values()].sort(byName) }
 }, [saleAgents, registerAgents, summary, showFormer])
 return (
   <div className="sales-workspace mx-auto min-w-0 max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
     <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
       <div>
         <p className="text-xs font-semibold uppercase tracking-[.16em] text-primary">LifeSaver operations</p>
         <h1 className="mt-1 text-2xl font-semibold">Sales</h1>
       </div>
       {user?.role !== 'AGENT' && <Link to="/admin/qa" className="rounded-lg border border-primary/30 bg-white px-3 py-2 text-sm font-semibold text-primary hover:bg-primary/5">Next: QA Validation</Link>}
     </div>
     <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
       <label className="text-sm font-semibold">Agent
         <select value={agentFilter} onChange={(event) => setAgentFilter(event.target.value)} className="sales-field ml-2 h-9 max-w-[280px] px-2 text-sm">
           <option value="">All agents</option>
           {agentGroups.app.length > 0 && <optgroup label="Captured in Cortex">{agentGroups.app.map((agent) => <option key={agent.key} value={agent.key}>{agent.name}</option>)}</optgroup>}
           {agentGroups.register.length > 0 && <optgroup label="Historical register">{agentGroups.register.map((agent) => <option key={agent.key} value={agent.key}>{agent.name}</option>)}</optgroup>}
           {agentGroups.other.length > 0 && <optgroup label="Other sources">{agentGroups.other.map((agent) => <option key={agent.key} value={agent.key}>{agent.name}</option>)}</optgroup>}
         </select>
       </label>
       <label className="flex items-center gap-2 text-sm text-gray-700">
         <input
           type="checkbox"
           checked={showFormer}
           onChange={(event) => {
             const checked = event.target.checked
             setShowFormer(checked)
             if (!checked && registerAgents.some((agent) => agent.former && registerAgentKey(agent.name) === agentFilter)) setAgentFilter('')
           }}
         />
         Show former agents
       </label>
       {productError && <p role="alert" className="text-sm text-error">{productError}</p>}
     </div>
     <Tabs value={tab} onValueChange={changeTab} className="min-w-0">
       <TabsList aria-label="Sales sections" className={`${tabListClassName} mb-5`}>
         {salesTabs.map((salesTab) => <TabsTrigger key={salesTab.value} value={salesTab.value} className={tabTriggerClassName(tab === salesTab.value)}>{salesTab.label}</TabsTrigger>)}
       </TabsList>
       <TabsContent value="dashboard" className="min-w-0">
         {!summaryLoading && !summaryError && summaryTotal > summary.length && (
           <p className="mb-4 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
             This summary covers the latest {summary.length.toLocaleString()} of {summaryTotal.toLocaleString()} records, not the entire book. Use Pipeline table view to browse all records; Operations Overview shows the full imported counts.
           </p>
         )}
         <SalesDashboard sales={summary} loading={summaryLoading} error={summaryError} agentFilter={agentFilter} onAgentFilter={setAgentFilter} />
       </TabsContent>
       <TabsContent value="capture" className="min-w-0"><SalesCapture form={form} products={products} validation={validation} stage={stage} status={status} message={message} capturing={capturing} attribution={leadId ? { id: leadId, name: params.get('name'), contact: params.get('contact') } : null} agents={saleAgents} canAssign={canAssign} currentUser={user ? { id: user.id, name: `${user.firstName} ${user.lastName}`.trim() } : null} onChange={change} onSubmitSale={submitSale} onEdit={() => { setStage('capture'); setStatus('Draft'); setMessage('Make corrections, then submit the sale again.') }} onSubmitValidation={submitValidation} onClear={clearLead} /></TabsContent>
       <TabsContent value="pipeline" className="min-w-0">
         {view === 'kanban' && !loading && !error && pagination.total > sales.length && (
           <p className="mb-4 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">Board shows the latest {sales.length.toLocaleString()} of {pagination.total.toLocaleString()} records. Switch to table view to browse every page.</p>
         )}
         {reassignMessage && <p role="status" className="mb-3 rounded-lg border border-black/10 bg-white px-3 py-2 text-sm">{reassignMessage}</p>}
         <SalesPipeline sales={sales} view={view} setView={setView} pagination={pagination} setPage={setPage} loading={loading} error={error} onStatus={changeStatus} reassign={{ canAssign, agents: saleAgents, reassigningId, onReassign: reassign }} />
       </TabsContent>
     </Tabs>
   </div>
 )
}