import { useCallback, useEffect, useState } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger, tabListClassName, tabTriggerClassName } from '@/components/ui/tabs'
import { Link, useSearchParams } from 'react-router-dom'
import { getSales, updateSaleStatus, getProducts, captureSale, type Sale, type Product, type PaginationInfo, type CaptureSalePayload } from '@/lib/api'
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
  validationAgentName: '', productId: '', collectionMethod: 'PERSAL',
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
 const [view, setView] = useState<'kanban' | 'table'>('kanban')
 const [page, setPage] = useState(1)
 const [pagination, setPagination] = useState<PaginationInfo>({ page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 })
 const [form, setForm] = useState<CaptureForm>({ ...initialForm, validationAgentName: user ? `${user.firstName} ${user.lastName}` : '' })
 const [stage, setStage] = useState<'capture' | 'validation' | 'qa-bay'>('capture')
 const [status, setStatus] = useState<'Draft' | 'A' | 'T'>('Draft')
 const [message, setMessage] = useState('Capture the sale details, then submit for validation.')
 const [capturing, setCapturing] = useState(false)
 const validation = validate(form)
 useEffect(() => {
   getProducts(1, 100)
     .then((result) => setProducts(result.data))
     .catch(() => setProductError('Products could not be loaded. Refresh the page and try again.'))
 }, [])
 const loadSummary = useCallback(async () => {
   setSummaryLoading(true); setSummaryError('')
   try {
     const result = await getSales({ agentId: agentFilter ? Number(agentFilter) : undefined }, 1, 200)
     setSummary(result.data)
     setSummaryTotal(result.pagination.total)
   } catch (caught: any) {
     setSummaryError(caught?.message || 'The sales summary is unavailable.')
   } finally { setSummaryLoading(false) }
 }, [agentFilter])
 const loadPipeline = useCallback(async () => {
   setLoading(true); setError('')
   try {
     const result = await getSales({ agentId: agentFilter ? Number(agentFilter) : undefined }, view === 'table' ? page : 1, view === 'table' ? PAGE_SIZE : 200)
     setSales(result.data); setPagination(result.pagination)
   } catch (caught: any) {
     setError(caught?.message || 'The pipeline could not be loaded.')
   } finally { setLoading(false) }
 }, [agentFilter, page, view])
 useEffect(() => { loadSummary() }, [loadSummary])
 useEffect(() => { loadPipeline() }, [loadPipeline])
 useEffect(() => { setPage(1) }, [agentFilter, view])
 const changeTab = (value: string) => setParams(salesTabSearch(params, value as SalesTab))
 const change = (key: keyof CaptureForm, value: string) => {
   setForm((previous) => ({ ...previous, [key]: value }))
   if (stage === 'qa-bay') { setStage('validation'); setStatus('A') }
 }
 const submitSale = () => {
   const issue = !form.productId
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
 const submitValidation=async()=>{if(!validation.id||!validation.mobile||!validation.spelling||!form.validationAgentName.trim()){setMessage('Validation cannot submit until all checks pass and Validation Agent Name is captured.');return}if(!form.clientFirstName.trim()){setMessage('Capture the Client First Name before submitting.');return}if(!form.productId){setMessage('Select a Product before submitting.');return}const payload:CaptureSalePayload={productId:Number(form.productId),collectionMethod:form.collectionMethod,firstName:form.clientFirstName.trim(),lastName:form.clientSurname.trim(),idNumber:form.clientId.replace(/\D/g,''),cellphone:form.clientMobile.replace(/\D/g,''),address1:form.clientAddress.trim()||undefined,firstDebitDate:form.clientFirstDebitDate||undefined,department:form.collectionMethod==='PERSAL'?form.clientDepartment.trim()||undefined:undefined,persalNumber:form.collectionMethod==='PERSAL'?form.clientPersal.trim()||undefined:undefined,validationAgent:form.validationAgentName.trim(),dependants:form.dependants.trim()?form.dependants.split('\n').map(name=>({name:name.trim()})).filter(x=>x.name):undefined,...(leadId?{leadId}:{})};setCapturing(true);try{const r=await captureSale(payload);setStage('qa-bay');setStatus('T');setMessage(r.message);setForm({...initialForm,validationAgentName:user?`${user.firstName} ${user.lastName}`:''});loadSummary();loadPipeline()}catch(e:any){setMessage(e?.message||'Capture failed — the sale was not saved.')}finally{setCapturing(false)}}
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
 const agents = [...new Map(summary.map((sale) => [sale.agentId, { id: sale.agentId, name: sale.agentName }])).values()]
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
         <select value={agentFilter} onChange={(event) => setAgentFilter(event.target.value)} className="sales-field ml-2 h-9 max-w-[180px] px-2 text-sm">
           <option value="">All agents</option>
           {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
         </select>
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
       <TabsContent value="capture" className="min-w-0"><SalesCapture form={form} products={products} validation={validation} stage={stage} status={status} message={message} capturing={capturing} attribution={leadId ? { id: leadId, name: params.get('name'), contact: params.get('contact') } : null} onChange={change} onSubmitSale={submitSale} onEdit={() => { setStage('capture'); setStatus('Draft'); setMessage('Make corrections, then submit the sale again.') }} onSubmitValidation={submitValidation} onClear={clearLead} /></TabsContent>
       <TabsContent value="pipeline" className="min-w-0">
         {view === 'kanban' && !loading && !error && pagination.total > sales.length && (
           <p className="mb-4 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">Board shows the latest {sales.length.toLocaleString()} of {pagination.total.toLocaleString()} records. Switch to table view to browse every page.</p>
         )}
         <SalesPipeline sales={sales} view={view} setView={setView} pagination={pagination} setPage={setPage} loading={loading} error={error} onStatus={changeStatus} />
       </TabsContent>
     </Tabs>
   </div>
 )
}