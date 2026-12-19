const API_BASE = '/api'

export interface AvsPreflight {
  configured: boolean
  credentialConfigured: boolean
  supportedBanks: string[]
  source: string
  blockedUntil: number
  serviceEnablement: string
  charges: string
}
export interface AvsResult {
  verificationType: 'AVS'
  responseCode: string
  ownershipVerified: boolean
  message: string
  checks: Record<string, 'confirmed' | 'not_confirmed' | 'unavailable'>
}
export async function getAvsPreflight() {
  return (await request<AvsPreflight>('/integrations/netcash/avs/preflight')).data!
}
export async function verifyAvs(input: Record<string, unknown>) {
  return (await request<AvsResult>('/integrations/netcash/avs', {
    method: 'POST', body: JSON.stringify(input),
  })).data!
}

interface ApiResponse<T = unknown> {
  success: boolean
  data?: T
  error?: string
  retryable?: boolean
  details?: string | string[]
}

function getToken(): string | null {
  return localStorage.getItem('ambassador_token')
}

export function setToken(token: string): void {
  localStorage.setItem('ambassador_token', token)
}

export function clearToken(): void {
  localStorage.removeItem('ambassador_token')
}

async function request<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<ApiResponse<T>> {
  const token = getToken()
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  }

  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }

  const res = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers,
  })

  let json: ApiResponse<T>
  try {
    json = await res.json()
  } catch {
    throw new Error(`The server returned an invalid or empty response (${res.status}).`)
  }

  if (!res.ok || !json.success) {
    const details = Array.isArray(json.details) ? json.details.join(' ') : json.details
    throw new Error([json.error, details].filter(Boolean).join(' ') || `Request failed with status ${res.status}`)
  }

  return json
}

function utf8Base64(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  bytes.forEach((byte) => { binary += String.fromCharCode(byte) })
  return btoa(binary)
}

async function masterRegisterUpload<T>(
  endpoint: '/master-registers/preview' | '/master-registers/commit',
  file: File,
  password: string,
  registerType: MasterRegisterType,
  confirmed = false,
  previewToken?: string,
): Promise<T> {
  const token = getToken()
  const response = await fetch(`${API_BASE}${endpoint}`, {
    method: 'POST',
    body: file,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Master-Register-Password-B64': utf8Base64(password),
      'X-Master-Register-Type': registerType,
      'X-Master-Register-Filename': encodeURIComponent(file.name),
      ...(confirmed ? { 'X-Master-Register-Confirmation': 'PRESERVE_ALL_ROWS' } : {}),
      ...(previewToken ? { 'X-Master-Register-Preview-Token': previewToken } : {}),
    },
  })
  let json: ApiResponse<T>
  try { json = await response.json() } catch { throw new Error('The server returned an invalid response.') }
  if (!response.ok || !json.success) throw new Error(json.error || 'Historical register request failed.')
  return json.data!
}

// Auth
export interface LoginPayload {
  mobileNo: string
  password: string
}

export interface SetupAdminAvailability {
  available: boolean
  status: 'READY' | 'NOT_CONFIGURED' | 'UNAVAILABLE'
}

export interface SetupAdminPayload {
  setupKey: string
  firstName: string
  lastName: string
  mobileNo: string
  password: string
  email?: string
}

export async function getSetupAdminAvailability() {
  const res = await request<SetupAdminAvailability>('/auth/setup-admin')
  return res.data!
}

export async function setupAdmin(payload: SetupAdminPayload) {
  const res = await request<{ id: number; role: UserRole; isActive: boolean }>(
    '/auth/setup-admin',
    { method: 'POST', body: JSON.stringify(payload) }
  )
  return res.data!
}

export type UserRole = 'AMBASSADOR' | 'AGENT' | 'ADMIN' | 'QA_OFFICER'

// ─── Historical master registers (admin-only, read-only archive) ───────────

export type MasterRegisterType = 'LIFESAVER_24' | 'LEGAL'

export interface HistoricalRegisterVerifiedCorrection {
  salesAgent?: string | null
  identityType?: string | null
  confirmedStatus?: string | null
  note?: string | null
  verifiedAt?: string | null
}

export interface MasterRegisterSheet {
  name: string
  state: string
  headerRow: number | null
  columns: number
  retainedRows: number
  dataRows: number
}

export interface MasterRegisterPreview {
  registerType: MasterRegisterType
  contentHash: string
  retainedRows: number
  dataRows: number
  warningCount: number
  warnings: Array<{ sheet: string; row: number; flag: string }>
  warningsTruncated: boolean
  sheets: MasterRegisterSheet[]
  notice: string
  previewToken: string
}

export interface HistoricalRegisterImport {
  id: number
  registerType: MasterRegisterType
  contentHash: string
  sourceName: string
  sheetSummary: MasterRegisterSheet[]
  retainedRows: number
  dataRows: number
  warningCount: number
  committedAt: string
}

export interface HistoricalRegisterRow {
  id: number
  importId: number
  registerType: MasterRegisterType
  sourceName: string
  sourceSheet: string
  sourceSheetState: string
  sourceRowNumber: number
  rowKind: 'HEADER' | 'DATA' | 'NON_DATA'
  validationFlags: string[]
  salesAgent?: string | null
  productType?: string | null
  deductionType?: string | null
  persalNetcashRef?: string | null
  persalNumber?: string | null
  surname?: string | null
  firstName?: string | null
  idNumber?: string | null
  cellNo?: string | null
  email?: string | null
  inceptionDateText?: string | null
  groupName?: string | null
  verifiedCorrection?: HistoricalRegisterVerifiedCorrection | null
  committedAt: string
}

export interface HistoricalRegisterDetail extends HistoricalRegisterRow {
  rawPayload: {
    headers: Array<{ column: number; value: unknown }>
    cells: Array<{ column: number; value: unknown; cachedValue: unknown; dataType: string; numberFormat: string; hasStyle: boolean; comment?: string | null; hyperlink?: { target?: string | null; location?: string | null; display?: string | null } | null }>
  }
  clientCandidate?: { id: number; firstName: string; lastName: string; idNumber: string } | null
  linkageNotice: string
}

export async function previewMasterRegister(file: File, password: string, registerType: MasterRegisterType) {
  return masterRegisterUpload<MasterRegisterPreview>('/master-registers/preview', file, password, registerType)
}

export async function commitMasterRegister(file: File, password: string, registerType: MasterRegisterType, previewToken: string) {
  return masterRegisterUpload<{ id: number; retainedRows: number; dataRows: number; warningCount: number; committedAt: string; duplicate: boolean }>(
    '/master-registers/commit', file, password, registerType, true, previewToken,
  )
}

export async function getHistoricalRegisterImports() {
  const response = await request<{ imports: HistoricalRegisterImport[] }>('/master-registers/imports')
  return response.data!.imports
}

export async function getHistoricalRegisterRows(filters: { page?: number; limit?: number; search?: string; registerType?: MasterRegisterType | ''; sheet?: string; archive?: string; person?: string; productAgent?: string; reference?: string; warnings?: '' | 'with' | 'without' } = {}) {
  const query = new URLSearchParams()
  query.set('page', String(filters.page ?? 1))
  query.set('limit', String(filters.limit ?? 25))
  if (filters.search) query.set('search', filters.search)
  if (filters.registerType) query.set('registerType', filters.registerType)
  if (filters.sheet) query.set('sheet', filters.sheet)
  if (filters.archive) query.set('archive', filters.archive)
  if (filters.person) query.set('person', filters.person)
  if (filters.productAgent) query.set('productAgent', filters.productAgent)
  if (filters.reference) query.set('reference', filters.reference)
  if (filters.warnings) query.set('warnings', filters.warnings)
  const response = await request<{ records: HistoricalRegisterRow[]; pagination: PaginationInfo }>(`/master-registers/rows?${query}`)
  return response.data!
}

// ─── Promote retained register rows into native operations (admin-only) ─────

export interface RegisterPromotionPreview {
  sourceRows: number
  alreadyImported: number
  eligibleRows: number
  clientsToCreate: number
  productsToCreate: number
  salesToCreate: number
  policiesToCreate: number
  reviewRows: number
  skippedRows: number
  warnings: string[]
  fingerprint: string
}

export interface RegisterPromotionResult {
  sourceRows: number
  clientsCreated: number
  productsCreated: number
  salesCreated: number
  policiesCreated: number
  alreadyImported: number
  skippedRows: number
  reviewRows: number
}

export interface RegisterPromotionStatus {
  sourceRows: number
  importedSales: number
  importedPolicies: number
  clients: number
  products: number
  legacyDisabled: true
}

export async function getRegisterPromotionPreview() {
  const response = await request<RegisterPromotionPreview>('/register-promotion/preview')
  return response.data!
}

export async function commitRegisterPromotion(fingerprint: string) {
  const response = await request<RegisterPromotionResult>('/register-promotion/commit', {
    method: 'POST',
    body: JSON.stringify({ confirmation: 'IMPORT_UNVERIFIED_RECORDS', fingerprint }),
  })
  return response.data!
}

export async function getRegisterPromotionStatus() {
  const response = await request<RegisterPromotionStatus>('/register-promotion/status')
  return response.data!
}

// ─── Confirmed register corrections (admin-only, additive evidence) ──────────

export interface RegisterCorrectionItem {
  sourceRowId: number
  registerType: MasterRegisterType
  sourceSheet: string
  sourceRowNumber: number
  salesAgent: string | null
  identityType: string | null
  confirmedStatus: string | null
  note: string
  applied: boolean
}

export interface RegisterCorrectionStatus {
  items: RegisterCorrectionItem[]
  appliedCount: number
  pendingCount: number
}

export async function getRegisterCorrections() {
  const response = await request<RegisterCorrectionStatus>('/register-corrections')
  return response.data!
}

export async function applyRegisterCorrections() {
  const response = await request<RegisterCorrectionStatus>('/register-corrections/apply', {
    method: 'POST',
    body: JSON.stringify({ confirmation: 'APPLY_CONFIRMED_REGISTER_CORRECTIONS' }),
  })
  return response.data!
}

export async function getHistoricalRegisterRow(id: number) {
  const response = await request<HistoricalRegisterDetail>(`/master-registers/rows/${id}`)
  return response.data!
}

// ─── Ask Registers (admin-only, historical archive retrieval) ───────────────

export type RegisterAiMode = 'AUTO' | 'REGISTER_ANALYST' | 'RECORD_RESEARCHER' | 'DATA_QUALITY'

export interface RegisterAiStatus {
  configured: boolean
  provider: string
  model: string | null
  message: string
}

export interface RegisterAiCitation {
  number: number
  rowId: number
  sourceSheet: string
  sourceRowNumber: number
  registerType: MasterRegisterType
}

export interface RegisterAiTableSpec {
  id: string
  title: string
  columns: Array<{ key: string; label: string; unit: 'text' | 'rows' | 'ZAR' }>
  rows: Array<Record<string, string | number | null>>
}

export interface RegisterAiChartSpec {
  id: string
  title: string
  kind: 'bar' | 'stacked-bar' | 'line'
  scope: string
  period?: string
  unit: 'rows' | 'ZAR'
  tableId: string
  categoryKey: string
  series: Array<{ key: string; label: string }>
}

export interface RegisterAiAnswer {
  answer: string
  facts: {
    matchingDataRows: number
    caveats: string[]
    [key: string]: unknown
  }
  citations: RegisterAiCitation[]
  provenance: {
    imports: number
    importSet?: Array<{ id: number; contentHash: string; registerType: MasterRegisterType; committedAt: string }>
    dataRowsMatched: number
    sampleOnly: boolean
    historicalNotice: string
  }
  plan: {
    intent: string
    metric: string
    dimensions: string[]
    filters: Record<string, string>
    registerTypes?: MasterRegisterType[]
    premiumField?: 'GRPREMIUM' | 'PREMIUM'
    period?: { start: string; end: string }
  }
  presentation: {
    directAnswer: string
    observations: string[]
    caveats: string[]
    suggestions: string[]
    kpis: Array<{ label: string; value: string; unit: 'rows' | 'ZAR' | 'text' }>
    tables: RegisterAiTableSpec[]
    charts: RegisterAiChartSpec[]
    generated: boolean
  }
  specialists: Array<{ id: RegisterAiMode | 'PRESENTATION'; status: 'completed'; description: string }>
}

export interface ConversationTurn {
  conversationId: string
  expiresAt: string
  turn: number
  status: 'complete' | 'facts_only' | 'clarification' | 'empty'
  result?: RegisterAiAnswer
  clarification?: { message: string; suggestions: string[] }
  warning?: string
}

export async function getRegisterAiStatus() {
  const token = getToken()
  const response = await fetch(`${API_BASE}/register-ai/status`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  let payload: ApiResponse<RegisterAiStatus>
  try { payload = await response.json() } catch { throw new RegisterAiRequestError('The server returned an invalid response.', response.status) }
  if (response.ok && payload.success && payload.data) return payload.data
  throw new RegisterAiRequestError(payload.error || `Request failed with status ${response.status}`, response.status)
}

export class RegisterAiRequestError extends Error {
  constructor(message: string, readonly status?: number, readonly retryable = true) {
    super(message)
    this.name = 'RegisterAiRequestError'
  }
}

export async function askRegisters(question: string, mode: RegisterAiMode, conversationId?: string): Promise<ConversationTurn> {
  const token = getToken()
  const response = await fetch(`${API_BASE}/register-ai/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ question, mode, ...(conversationId ? { conversationId } : {}) }),
  })
  let payload: ApiResponse<ConversationTurn>
  try { payload = await response.json() } catch { throw new Error('The server returned an invalid response.') }
  if (response.ok && payload.success && payload.data) return payload.data
  throw new RegisterAiRequestError(payload.error || `Request failed with status ${response.status}`, response.status, payload.retryable)
}

export async function resetRegisterAiConversation(conversationId: string): Promise<void> {
  const token = getToken()
  const response = await fetch(`${API_BASE}/register-ai/conversations/${encodeURIComponent(conversationId)}`, {
    method: 'DELETE',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  let payload: ApiResponse<{ cleared: boolean }>
  try { payload = await response.json() } catch { throw new Error('The server returned an invalid response.') }
  if (response.ok && payload.success && payload.data?.cleared) return
  throw new RegisterAiRequestError(payload.error || `Request failed with status ${response.status}`, response.status)
}

export interface Ambassador {
  id: number
  firstName: string
  lastName: string
  mobileNo: string
  province: string
  department: string
  role: UserRole
  tier?: string
  status: string
  createdAt: string
}

export async function login(payload: LoginPayload) {
  const res = await request<{ token: string; ambassador: Ambassador }>(
    '/auth/login',
    { method: 'POST', body: JSON.stringify(payload) }
  )
  return res.data!
}

export async function getMe() {
  const res = await request<Ambassador>('/auth/me')
  return res.data!
}

// Referrals
export interface ReferralEntry {
  name: string
  contactNo: string
}

export interface ReferralBatchPayload {
  batchName: string
  referrals: ReferralEntry[]
}

export interface ReferralBatch {
  id: number
  batchName: string
  referralCount: number
  status: string
  createdAt: string
  referrals?: Referral[]
}

export interface Referral {
  id: number
  name: string
  contactNo: string
  status: string
  createdAt: string
}

export async function submitReferralBatch(payload: ReferralBatchPayload) {
  const res = await request<ReferralBatch>('/referrals/batch', {
    method: 'POST',
    body: JSON.stringify({
      batchName: payload.batchName,
      referrals: payload.referrals.map((referral) => ({
        refName: referral.name,
        refContactNo: referral.contactNo,
      })),
    }),
  })
  return res.data!
}

export async function getReferralBatches() {
  const res = await request<{ batches: ReferralBatch[]; pagination: any }>('/referrals/batches')
  return res.data!.batches
}

export async function getBatchDetail(id: number) {
  const res = await request<ReferralBatch>(`/referrals/batch/${id}`)
  return res.data!
}

// Ambassador Payments
export interface AmbassadorPayment {
  id: number
  amount: number
  type: 'REFERRAL_BATCH' | 'MEMBER_SIGNUP_CONVERSION' | 'MANUAL' | 'ACTIVATION_LEDGER'
  status: 'PENDING' | 'PAID' | 'CANCELLED'
  reference?: string
  batchRef?: string
  periodStart?: string
  periodEnd?: string
  paidAt?: string
  notes?: string
  createdAt: string
}

export interface AmbassadorPaymentSummary {
  activations: number
  activationEarnings: number
  monthlyBonus: number
  dataFee: number
  totalPaid: number
  totalPending: number
  totalEarned: number
}

export interface AmbassadorOperationsRow {
  ambassadorId: number
  period: string
  name: string
  surname: string
  mobileNo: string
  referralsSubmitted: number
  activations: number
  activationEarnings: number
  bonus: number
  pendingAmount: number
  paidAmount: number
  totalPayment: number
  dataFee: number
  unmatchedActiveSales: number
  recipientProfileComplete: boolean
  recipientProfileErrors: string[]
  recipientProfile: FnbRecipientProfile | null
  payments: AmbassadorPayment[]
}

export interface AmbassadorOperationsSummary {
  referralsSubmitted: number
  activations: number
  activationEarnings: number
  bonus: number
  pendingAmount: number
  paidAmount: number
  totalPayment: number
  dataFee: number
  unmatchedActiveSales: number
}

export interface FnbRecipientProfile {
  payWalletName?: string; title?: string; initials?: string; middleNames?: string; idType?: string
  idNumber?: string; countryOfIssue?: string; nationality?: string; dateOfBirth?: string
  homeTelephoneCode?: string; homeTelephoneNumber?: string; careOfBuilding?: string; streetAddress?: string
  suburb?: string; areaCode?: string; country?: string; ethnicGroup?: string; gender?: string
  documentationStatus?: string; accessViaCellphone?: string; accessViaCardAndPin?: string
  residencyStatus?: string; permitStartDate?: string; permitEndDate?: string
}

export async function getAmbassadorPayments(): Promise<{
  payments: AmbassadorPayment[]
  summary: AmbassadorPaymentSummary
}> {
  const res = await request<any>('/ambassador-payments')
  const data = res.data!
  return {
    payments: data.payments ?? [],
    summary: {
      activations: Number(data.summary?.activations ?? 0),
      activationEarnings: Number(data.summary?.activationEarnings ?? 0),
      monthlyBonus: Number(data.summary?.monthlyBonus ?? 0),
      dataFee: Number(data.summary?.dataFee ?? 0),
      totalPaid: Number(data.summary?.totalPaid ?? 0),
      totalPending: Number(data.summary?.totalPending ?? 0),
      totalEarned: Number(data.summary?.totalEarned ?? 0),
    },
  }
}

export async function getAmbassadorOperations(period?: string): Promise<{
  rows: AmbassadorOperationsRow[]
  summary: AmbassadorOperationsSummary
}> {
  const q = period ? `?period=${encodeURIComponent(period)}` : ''
  const res = await request<any>(`/ambassador-payments/operations${q}`)
  return res.data!
}

export async function generateAmbassadorPayments(period: string) {
  const res = await request<{ batchRef: string; payments: AmbassadorPayment[] }>('/ambassador-payments/generate-due', {
    method: 'POST', body: JSON.stringify({ period }),
  })
  return res.data!
}

export async function markAmbassadorPaymentPaid(id: number) {
  const res = await request<AmbassadorPayment>(`/ambassador-payments/${id}/mark-paid`, {
    method: 'PUT',
  })
  return res.data!
}

export async function updateAmbassadorFnbRecipientProfile(ambassadorId: number, payload: FnbRecipientProfile) {
  const res = await request<{ profile: FnbRecipientProfile; complete: boolean; errors: string[] }>(`/ambassador-payments/recipients/${ambassadorId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
  return res.data!
}

export async function authoriseAmbassadorPayment(id: number) {
  const res = await request<AmbassadorPayment>(`/ambassador-payments/${id}/authorise`, {
    method: 'PUT',
  })
  return res.data!
}

export async function importAmbassadorPaidFile(id: number) {
  const res = await request<AmbassadorPayment>(`/ambassador-payments/${id}/import-paid`, {
    method: 'PUT',
  })
  return res.data!
}

export async function downloadFnbExport(ambassadorIds: number[]) {
  if (!ambassadorIds.length) throw new Error('Select at least one eligible ambassador before exporting the FNB file.')
  const token = getToken()
  const url = `/api/ambassador-payments/export-fnb.csv?ambassadorIds=${encodeURIComponent(ambassadorIds.join(','))}`
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
  if (!response.ok) {
    let message = 'Could not export the FNB file.'
    try { message = (await response.json()).error || message } catch { /* non-json response */ }
    throw new Error(message)
  }
  const blob = await response.blob()
  const blobUrl = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = blobUrl
  a.download = `LifeSaver_FNB_Referrals_${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(blobUrl)
}

export const downloadAmbassadorFnbCsv = downloadFnbExport

export async function downloadEarningsReport(options?: { year?: number; month?: number }) {
  const token = getToken()
  const params = new URLSearchParams()
  if (options?.year) params.set('year', String(options.year))
  if (options?.month) params.set('month', String(options.month))
  const url = `/api/reports/ambassador-earnings${params.toString() ? `?${params.toString()}` : ''}`
  const a = document.createElement('a')
  a.href = url
  a.setAttribute('download', '')
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
  if (!response.ok) throw new Error('Could not generate the activation ledger report.')
  const blob = await response.blob()
  const blobUrl = URL.createObjectURL(blob)
  const date = new Date().toISOString().split('T')[0]
  const period = options?.year
    ? options.month
      ? `${options.year}_${String(options.month).padStart(2, '0')}`
      : `${options.year}`
    : date
  a.href = blobUrl
  a.download = `Activation_Ledger_${period}_${date}.xlsx`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(blobUrl)
}

async function downloadAuthedPdf(url: string, filename: string, init?: RequestInit) {
  const token = getToken()
  const r = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  })
  if (!r.ok) {
    let message = 'Failed to generate the PDF.'
    try {
      const j = await r.json()
      if (j?.error) message = j.error
    } catch {
      // non-JSON error body
    }
    throw new Error(message)
  }
  const blob = await r.blob()
  const blobUrl = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = blobUrl
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(blobUrl)
}

export function downloadWelcomePackPdf(id: number, clientName?: string) {
  const safe = (clientName ?? `pack_${id}`).replace(/[^\w-]+/g, '_')
  return downloadAuthedPdf(`/api/documents/welcome-pack/${id}/pdf`, `WelcomePack_${safe}.pdf`)
}

export function downloadPremiumIncreasePdf(id: number, policyNumber?: string, source?: 'sync' | 'native') {
  const safe = (policyNumber ?? String(id)).replace(/[^\w-]+/g, '_')
  const q = source ? `?source=${source}` : ''
  return downloadAuthedPdf(`/api/documents/premium-increase/${id}/pdf${q}`, `PremiumIncrease_${safe}.pdf`)
}

export function downloadBatchPremiumLetters(payload: {
  productId: number
  newAmount: number
  effectiveDate: string
  reason?: string
}, productName?: string) {
  const safe = (productName ?? `product_${payload.productId}`).replace(/[^\w-]+/g, '_')
  return downloadAuthedPdf(`/api/documents/premium-increase/batch`, `PremiumIncrease_${safe}_all.pdf`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function downloadAllPremiumLetters() {
  return downloadAuthedPdf(`/api/documents/premium-increase/letters.pdf`, `PremiumIncrease_all.pdf`)
}

export function downloadInterimCommsPdf(payload: { clientId: number; subject: string; body: string }, clientName?: string) {
  const safe = (clientName ?? `client_${payload.clientId}`).replace(/[^\w-]+/g, '_')
  return downloadAuthedPdf(`/api/documents/interim-comms/pdf`, `InterimComms_${safe}.pdf`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export async function sendWelcomePackWhatsApp(id: number) {
  const res = await request<{ sent: boolean; phone: string }>(`/documents/welcome-pack/${id}/send-whatsapp`, {
    method: 'POST',
  })
  return res.data!
}

export async function sendPremiumIncreaseWhatsApp(id: number, source?: 'sync' | 'native') {
  const q = source ? `?source=${source}` : ''
  const res = await request<{ sent: boolean; phone: string }>(`/documents/premium-increase/${id}/send-whatsapp${q}`, {
    method: 'POST',
  })
  return res.data!
}

export async function sendInterimCommsWhatsApp(payload: { clientId: number; subject: string; body: string }) {
  const res = await request<{ sent: boolean; phone: string }>(`/documents/interim-comms/send-whatsapp`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return res.data!
}

export type OperationsReportType = 'export-status' | 'monthly-premium' | 'global-book'

export interface OperationsReportPeriod {
  year?: number
  month?: number
}

export interface GlobalBookPreview {
  source: 'historical-registers'
  year: number
  month: number | null
  months: Array<{ key: string; label: string }>
  imports: Array<{
    id: number
    registerType: string
    sourceName: string
    dataRows: number
  }>
  sourceSheets: Array<{
    importId: number
    sheet: string
    dataRows: number
  }>
  dataRows: number
  monthly: Array<{
    month: string
    recordedRows: number
    blankRows: number
    missingColumnRows: number
  }>
  statusRows: Array<{
    collectionMethod: string
    status: string
    counts: Record<string, number>
  }>
  productRows: Array<{
    registerType: string
    product: string
    counts: Record<string, number>
    premiumTotals: Record<string, string | null>
    grPremiumTotals: Record<string, string | null>
  }>
  premiumCoverage: Array<{
    month: string
    premiumUsableRows: number
    premiumMissingRows: number
    premiumInvalidRows: number
    grPremiumUsableRows: number
    grPremiumMissingRows: number
    grPremiumInvalidRows: number
  }>
  warnings: string[]
  generatedAt: string
}

export async function getGlobalBookPreview(
  period: { year: number; month?: number },
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({ year: String(period.year) })
  if (period.month) params.set('month', String(period.month))
  const res = await request<GlobalBookPreview>(
    `/reports/operations/global-book/preview?${params.toString()}`,
    { signal },
  )
  return res.data!
}

const operationsReportFileNames: Record<OperationsReportType, string> = {
  'export-status': 'Export_Status_Report',
  'monthly-premium': 'Monthly_Premium_Report',
  'global-book': 'Global_Book_Report',
}

export async function downloadOperationsReport(type: OperationsReportType, options?: OperationsReportPeriod) {
  const token = getToken()
  const params = new URLSearchParams()
  if (options?.year) params.set('year', String(options.year))
  if (options?.month) params.set('month', String(options.month))
  const url = `/api/reports/operations/${type}${params.toString() ? `?${params.toString()}` : ''}`
  const a = document.createElement('a')
  a.href = url
  a.setAttribute('download', '')
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
  if (!response.ok) throw new Error('Failed to download report')
  const blob = await response.blob()
  const blobUrl = URL.createObjectURL(blob)
  const date = new Date().toISOString().split('T')[0]
  const periodSuffix = options?.year
    ? options.month
      ? `${options.year}_${String(options.month).padStart(2, '0')}`
      : `${options.year}`
    : ''
  const filenameBase = periodSuffix
    ? `${operationsReportFileNames[type]}_${periodSuffix}`
    : operationsReportFileNames[type]
  a.href = blobUrl
  a.download = `${filenameBase}_${date}.xlsx`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(blobUrl)
}

// Dashboard
export interface DashboardStats {
  totalReferrals: number
  totalLeads: number
  totalEarnings: number
  thisMonthReferrals: number
  thisMonthActivations: number
  earnings?: {
    activationCount: number
    activationEarnings: number
    monthlyBonus: number
    dataFee: number
    totalEarnings: number
  }
  activityEarnings?: AmbassadorActivityEarning[]
  recentPayments?: AmbassadorPayment[]
}

export interface MonthlyStats {
  month: string
  referrals: number
  activations: number
}

export interface AmbassadorActivityEarning {
  month: number
  year: number
  referralCount: number
  activationCount: number
  activationEarnings: number
  monthlyBonus: number
  dataFee: number
  totalEarnings: number
}

export async function getDashboardStats(): Promise<DashboardStats> {
  const res = await request<any>('/dashboard/stats')
  const d = res.data!
  return {
    totalReferrals: d.totalReferrals ?? 0,
    totalLeads: d.totalLeads ?? 0,
    totalEarnings: d.earnings?.totalEarnings ?? 0,
    thisMonthReferrals: d.thisMonth?.referralCount ?? 0,
    thisMonthActivations: d.thisMonth?.activationCount ?? 0,
    earnings: d.earnings,
    activityEarnings: d.activityEarnings ?? [],
    recentPayments: d.recentPayments ?? [],
  }
}

export async function getMonthlyStats(): Promise<MonthlyStats[]> {
  const res = await request<any>('/dashboard/stats')
  const months = res.data?.activityEarnings ?? []
  return months.map((m: any) => ({
    month: new Date(2000, (m.month ?? 1) - 1, 1).toLocaleDateString('en-ZA', { month: 'short' }),
    referrals: m.referralCount ?? 0,
    activations: m.activationCount ?? 0,
  }))
}

// Profile
export interface UpdateProfilePayload {
  firstName?: string
  lastName?: string
  province?: string
  department?: string
}

export async function updateProfile(id: number, payload: UpdateProfilePayload) {
  const res = await request<Ambassador>(`/ambassadors/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
  return res.data!
}

export async function requestMobileChange(newMobileNo: string) {
  const res = await request<{ message: string }>('/ambassadors/change-mobile', {
    method: 'POST',
    body: JSON.stringify({ newMobileNo }),
  })
  return res.data!
}

// ─── Admin Types ───────────────────────────────────────────────────

export interface Client {
  id: number
  firstName: string
  lastName: string
  idNumber: string
  phone: string
  cellphone?: string
  email?: string
  province: string
  address?: string
  address1?: string
  policyCount: number
  createdAt: string
}

export interface Product {
  id: number
  name: string
  code?: string
  type: string
  description?: string
  active: boolean
  premiumAmount?: number
  premiumTiers: PremiumTier[]
  createdAt: string
}

export interface PremiumTier {
  id: number
  productId: number
  tierName: string
  premiumAmount: number
  coverAmount: number
  active: boolean
}

export interface Policy {
  id: number
  policyNumber: string
  clientId: number
  clientName: string
  productId: number
  productName: string
  premiumAmount: number
  status: string
  startDate: string
  endDate?: string
  agentId?: number
  agentName?: string
  /** User-confirmed historical register evidence, separate from native policy status. */
  verifiedRegisterStatus?: string | null
  verifiedRegisterNote?: string | null
  createdAt: string
}

export interface Payment {
  id: number
  policyId: number
  policyNumber: string
  amount: number
  status: string
  paymentDate: string
  method: string
  reference?: string
}

export interface Sale {
  id: number
  clientId: number
  clientName: string
  productId: number
  productName: string
  agentId: number
  agentName: string
  premiumAmount: number | null
  status: string
  campaignId?: number
  campaignName?: string
  rawStatus?: string
  /** Required to distinguish retained-register promotions from captured sales. */
  source?: string | null
  /** Compact stored status marker for sales promoted from the retained register. */
  foxStatus?: string | null
  /** User-confirmed historical register evidence, separate from native sale workflow status. */
  verifiedRegisterStatus?: string | null
  verifiedRegisterNote?: string | null
  /** 'native' = held in the app's sales table (agentId is an app user id); 'sync' = FoxPro import row */
  origin?: 'native' | 'sync'
  createdAt: string
}

export interface QAItem {
  id: number
  saleId: number
  clientIdNumber?: string
  clientName: string
  productName: string
  agentName: string
  premiumAmount: number
  status: string
  notes?: string
  verdict?: string
  reviewedBy?: string
  reviewedAt?: string
  writeBack?: {
    status?: string
    table?: string
    sourceId?: number
    rowsAffected?: number
    writtenAt?: string
    error?: string
  }
  createdAt: string
}

export interface FoxProStatusDefinition {
  group: string
  label: string
  examples: string[]
  stage: string
  action: string
  description: string
}

export interface ExportStatusSummary {
  group: string
  label: string
  count: number
}

export interface ExportStatusProductRow {
  productName: string
  premiumAmount: number
  count: number
}

export interface ExportStatusReturnRow {
  statusGroup: string
  reason: string
  count: number
  action: string
}

export interface ExportStatusRecord {
  id: number
  clientName: string
  productName: string
  agentName: string
  rawStatus: string
  subStatus?: string
  statusGroup: string
  label: string
  lastOutcome?: string
  lastUpdated?: string
  dateLoaded?: string
  syncedAt: string
}

export interface Agent {
  id: number
  firstName: string
  lastName: string
  mobileNo: string
  role: string
  tier: string
  referralCount: number
  leadCount: number
  saleCount: number
  activationCount: number
  totalEarnings: number
  status: string
  assignedCampaignId?: number | null
  assignedCampaignName?: string | null
  createdAt: string
}

export interface CreateAgentPayload {
  firstName: string
  lastName: string
  mobileNo: string
  password: string
  role?: 'AGENT' | 'QA_OFFICER' | 'ADMIN'
  province?: string
  department?: string
  campaignId?: number | null
}

export interface WelcomePack {
  id: number
  clientId: number
  clientName: string
  productId: number
  productName: string
  status: string
  sentAt?: string
  viewedAt?: string
  signedAt?: string
  downloadUrl?: string
  createdAt: string
}

export interface SmsRecord {
  id: number
  recipient: string
  recipientName?: string
  template?: string
  message: string
  status: string
  sentAt: string
}

export interface PremiumChange {
  noticeStatus?: 'NOT_SENT' | 'SENDING' | 'FAILED' | 'UNKNOWN' | 'ACCEPTED'
  noticeError?: string | null
  noticeProviderId?: string | null
  noticeAttemptedAt?: string | null
  id: number
  policyId?: number
  policyNumber?: string
  productId?: number
  productName?: string
  tierId?: number
  tierName?: string
  currentAmount: number
  newAmount: number
  changeType: string
  effectiveDate: string
  reason?: string
  status: string
  affectedPolicies?: number
  requestedBy?: string
  approvedBy?: string
  createdAt: string
  source?: 'sync' | 'native'
}

export interface AdminDashboardStats {
  totalClients: number
  activePolicies: number
  monthlyRevenue: number
  pendingQA: number
  activeAgents: number
  activationLedgerPaid: number
}

export interface RevenueData {
  month: string
  revenue: number
}

export interface PipelineData {
  status: string
  count: number
}

export interface TopAgent {
  id: number
  name: string
  sales: number
  revenue: number
  tier: string
}

export interface ActivityItem {
  id: number
  type: string
  description: string
  timestamp: string
  user?: string
}

// ─── Admin Dashboard ───────────────────────────────────────────────

export async function getAdminDashboardStats(): Promise<AdminDashboardStats> {
  const res = await request<any>('/admin/stats')
  const d = res.data!
  return {
    totalClients: d.clients?.total ?? 0,
    activePolicies: d.policies?.active ?? 0,
    monthlyRevenue: d.revenue?.total ?? 0,
    pendingQA: d.sales?.active ?? 0,
    activeAgents: d.ambassadors?.active ?? 0,
    activationLedgerPaid: d.activationLedgerPayments?.paid ?? 0,
  }
}

export async function getRevenueChart(): Promise<RevenueData[]> {
  // No dedicated endpoint - return empty to let component use real stats
  return []
}

export async function getPipelineChart(): Promise<PipelineData[]> {
  // Build from real stats
  try {
    const res = await request<any>('/admin/stats')
    const d = res.data!
    return [
      { status: 'Active', count: d.policies?.active ?? 0 },
      { status: 'Pending QA', count: d.sales?.active ?? 0 },
      { status: 'Sales', count: d.sales?.active ?? 0 },
      { status: 'Ambassadors', count: d.ambassadors?.active ?? 0 },
    ]
  } catch {
    return []
  }
}

export async function getTopAgents(): Promise<TopAgent[]> {
  try {
    const agents = await getAgents()
    return agents
      .sort((a, b) => b.saleCount - a.saleCount || b.totalEarnings - a.totalEarnings)
      .slice(0, 5)
      .map((a) => ({
        id: a.id,
        name: `${a.firstName} ${a.lastName}`,
        sales: a.saleCount,
        revenue: a.totalEarnings,
        tier: a.tier || 'Bronze',
      }))
  } catch {
    return []
  }
}

export async function getRecentActivity(): Promise<ActivityItem[]> {
  try {
    const res = await request<any>('/admin/audit-log')
    const d = res.data!
    const entries = d.entries ?? d.auditLogs ?? (Array.isArray(d) ? d : [])
    return entries.slice(0, 5).map((e: any, i: number) => ({
      id: e.id ?? i,
      type: e.action?.includes('sale') ? 'sale' : e.action?.includes('qa') ? 'qa' : e.action?.includes('commission') ? 'commission' : 'client',
      description: e.description ?? e.action ?? 'Activity',
      timestamp: e.createdAt ? new Date(e.createdAt).toLocaleString() : 'Recently',
      user: e.ambassadorName ?? undefined,
    }))
  } catch {
    return []
  }
}

export interface PaginationInfo {
  page: number
  limit: number
  total: number
  totalPages: number
}

export interface PaginatedResult<T> {
  data: T[]
  pagination: PaginationInfo
}

// ─── Clients ───────────────────────────────────────────────────────

export async function getClients(search?: string, page = 1, limit = 20): Promise<PaginatedResult<Client>> {
  const params = new URLSearchParams()
  if (search) params.set('search', search)
  params.set('page', String(page))
  params.set('limit', String(limit))
  const res = await request<{ clients: Client[]; pagination: PaginationInfo }>(`/clients?${params.toString()}`)
  return { data: res.data!.clients, pagination: res.data!.pagination }
}

export async function getClient(id: number) {
  const res = await request<Client>(`/clients/${id}`)
  return res.data!
}

export interface CreateClientPayload {
  firstName: string
  lastName: string
  idNumber: string
  phone: string
  email?: string
  province: string
  address?: string
}

export async function createClient(payload: CreateClientPayload) {
  const res = await request<Client>('/clients', {
    method: 'POST',
    body: JSON.stringify({
      firstName: payload.firstName,
      lastName: payload.lastName,
      idNumber: payload.idNumber,
      cellphone: payload.phone,
      email: payload.email || null,
      province: payload.province || null,
      address1: payload.address || null,
    }),
  })
  return res.data!
}

export interface UpdateClientPayload {
  firstName?: string
  lastName?: string
  cellphone?: string
  email?: string | null
  province?: string | null
  address1?: string | null
}

export async function updateClient(id: number, payload: UpdateClientPayload) {
  const res = await request<Client>(`/clients/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
  return res.data!
}

// ─── Client sub-resources ──────────────────────────────────────────

export async function getClientPolicies(clientId: number) {
  const res = await request<Policy[]>(`/clients/${clientId}/policies`)
  return res.data!
}

export async function getClientPayments(clientId: number) {
  const res = await request<Payment[]>(`/clients/${clientId}/payments`)
  return res.data!
}

export async function getClientDocuments(clientId: number) {
  const res = await request<WelcomePack[]>(`/clients/${clientId}/documents`)
  return res.data!
}

export async function getClientSms(clientId: number) {
  const res = await request<SmsRecord[]>(`/clients/${clientId}/sms`)
  return res.data!
}

// ─── Products ──────────────────────────────────────────────────────

export async function getProducts(page = 1, limit = 20): Promise<PaginatedResult<Product>> {
  const params = new URLSearchParams()
  params.set('page', String(page))
  params.set('limit', String(limit))
  const res = await request<{ products: Product[]; pagination: PaginationInfo }>(`/products?${params.toString()}`)
  const d = res.data!
  const products = Array.isArray(d) ? d : (d.products ?? [])
  const pagination: PaginationInfo = d.pagination ?? { page, limit, total: products.length, totalPages: 1 }
  return { data: products, pagination }
}

export async function getProduct(id: number) {
  const res = await request<Product>(`/products/${id}`)
  return res.data!
}

export interface CreateProductPayload {
  name: string
  type: string
  description?: string
  premiumAmount?: number
  active?: boolean
}

export async function createProduct(payload: CreateProductPayload) {
  const res = await request<Product>('/products', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return res.data!
}

export async function updateProduct(id: number, payload: Partial<CreateProductPayload> & { isActive?: boolean }) {
  const res = await request<Product>(`/products/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
  return res.data!
}

export async function updateCatalogueTierPremium(tierId: number, premiumAmount: number) {
  const res = await request(`/products/tiers/${tierId}`, {
    method: 'PUT',
    body: JSON.stringify({ premiumAmount }),
  })
  return res.data
}

// ─── Premium Changes ───────────────────────────────────────────────

export interface RequestPremiumChangePayload {
  productId?: number
  tierId?: number
  policyId?: number
  newAmount: number
  effectiveDate: string
  reason?: string
}

export async function requestPremiumChange(payload: RequestPremiumChangePayload) {
  const res = await request<PremiumChange>('/policies/premium-changes', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return res.data!
}

export async function getPremiumChanges(status?: string) {
  const q = status ? `?status=${encodeURIComponent(status)}` : ''
  const res = await request<{ premiumChanges: PremiumChange[]; pagination: any }>(`/policies/premium-changes${q}`)
  return res.data!.premiumChanges
}

export async function approvePremiumChange(id: number) {
  const res = await request<PremiumChange>(`/policies/premium-changes/${id}/approve`, {
    method: 'POST',
  })
  return res.data!
}

export async function rejectPremiumChange(id: number, reason: string) {
  const res = await request<PremiumChange>(`/policies/premium-changes/${id}/reject`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  })
  return res.data!
}

// ─── Policies ──────────────────────────────────────────────────────

export async function getPolicies(filters?: { status?: string; search?: string }, page = 1, limit = 20): Promise<PaginatedResult<Policy>> {
  const params = new URLSearchParams()
  if (filters?.status) params.set('status', filters.status)
  if (filters?.search) params.set('search', filters.search)
  params.set('page', String(page))
  params.set('limit', String(limit))
  const res = await request<any>(`/policies?${params.toString()}`)
  const d = res.data!
  const policies = (Array.isArray(d) ? d : d.policies ?? []) as Policy[]
  const pagination: PaginationInfo = d.pagination ?? { page, limit, total: policies.length, totalPages: 1 }
  return { data: policies, pagination }
}

export async function getPolicy(id: number) {
  const res = await request<Policy>(`/policies/${id}`)
  return res.data!
}

export async function updatePolicyStatus(id: number, status: string) {
  const res = await request<Policy>(`/policies/${id}/status`, {
    method: 'PUT',
    body: JSON.stringify({ status }),
  })
  return res.data!
}

// ─── Sales ─────────────────────────────────────────────────────────

export async function getSales(filters?: {
  status?: string
  agentId?: number
  agentSource?: 'native' | 'sync' | 'register'
  /** Register agent name, used with agentSource 'register' */
  agentName?: string
  /** Include register sales of agents who have left (hidden by default) */
  includeFormer?: boolean
  productId?: number
  campaignId?: number
}, page = 1, limit = 20): Promise<PaginatedResult<Sale>> {
  const params = new URLSearchParams()
  if (filters?.status) params.set('status', filters.status)
  if (filters?.agentId) params.set('agentId', String(filters.agentId))
  if (filters?.agentId && filters?.agentSource) params.set('agentSource', filters.agentSource)
  if (filters?.includeFormer) params.set('includeFormer', '1')
  if (filters?.agentSource === 'register' && filters.agentName) {
    params.set('agentSource', 'register')
    params.set('agentName', filters.agentName)
  }
  if (filters?.productId) params.set('productId', String(filters.productId))
  if (filters?.campaignId) params.set('campaignId', String(filters.campaignId))
  params.set('page', String(page))
  params.set('limit', String(limit))
  const res = await request<any>(`/sales?${params.toString()}`)
  const d = res.data!
  const sales = (Array.isArray(d) ? d : d.sales ?? []) as Sale[]
  const pagination: PaginationInfo = d.pagination ?? { page, limit, total: sales.length, totalPages: 1 }
  return { data: sales, pagination }
}

export async function updateSaleStatus(id: number, status: string) {
  const res = await request<Sale>(`/sales/${id}/status`, {
    method: 'PUT',
    body: JSON.stringify({ status }),
  })
  return res.data!
}

// FoxPro Product Capture — persists the sales-agent capture into the modern flow
export interface CaptureDependant { name: string; relationship?: string; dateOfBirth?: string }
export interface CaptureSalePayload {
  leadId?: number
  referralId?: number
  productId: number
  tierName?: string
  premiumAmount?: number
  collectionMethod: 'DEBIT_ORDER' | 'PERSAL'
  source?: string
  title?: string
  firstName: string
  lastName: string
  idNumber: string
  cellphone: string
  email?: string
  address1?: string
  addressCode?: string
  province?: string
  firstDebitDate?: string
  department?: string
  persalNumber?: string
  validationAgent?: string
  /** Agent the sale is credited to. Omit for the logged-in user. Admin / QA officer only. */
  agentId?: number
  dependants?: CaptureDependant[]
}

export interface CaptureSaleResult {
  saleId: number
  clientId: number
  product: string
  premium: number
  foxStatus: string
  agentId: number
  agentName: string
  idInfo: { valid: boolean; reason?: string; dateOfBirth?: string; age?: number; gender?: string; citizenship?: string }
  message: string
}

export async function captureSale(payload: CaptureSalePayload): Promise<CaptureSaleResult> {
  const res = await request<CaptureSaleResult>('/sales/capture', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return res.data!
}

export interface SaleAgentOption { id: number; name: string; role: string }

export interface RegisterAgentOption { name: string; sales: number; former?: boolean }

export async function getSaleAgents(): Promise<{ canAssign: boolean; agents: SaleAgentOption[]; registerAgents: RegisterAgentOption[] }> {
  const res = await request<{ canAssign: boolean; agents: SaleAgentOption[]; registerAgents?: RegisterAgentOption[] }>('/sales/agents')
  return { ...res.data!, registerAgents: res.data!.registerAgents ?? [] }
}

export async function reassignSaleAgent(saleId: number, agentId: number, reason?: string) {
  const res = await request<{ id: number; agentId: number; agentName: string; pendingCommissionsMoved: number }>(
    `/sales/${saleId}/agent`,
    { method: 'PUT', body: JSON.stringify({ agentId, reason }) }
  )
  return res.data!
}

export async function getFoxProStatusDictionary(): Promise<FoxProStatusDefinition[]> {
  const res = await request<{ statuses: FoxProStatusDefinition[] }>('/sales/status-dictionary')
  return res.data!.statuses
}

export async function getExportStatuses(group?: string, page = 1, limit = 20): Promise<{
  summary: ExportStatusSummary[]
  productRows: ExportStatusProductRow[]
  returnRows: ExportStatusReturnRow[]
  statuses: ExportStatusRecord[]
  pagination: PaginationInfo
}> {
  const params = new URLSearchParams()
  if (group) params.set('group', group)
  params.set('page', String(page))
  params.set('limit', String(limit))
  const res = await request<any>(`/sales/export-status?${params.toString()}`)
  return {
    summary: res.data!.summary ?? [],
    productRows: res.data!.productRows ?? [],
    returnRows: res.data!.returnRows ?? [],
    statuses: res.data!.statuses ?? [],
    pagination: res.data!.pagination ?? { page, limit, total: 0, totalPages: 1 },
  }
}

export interface MidnightExportResult {
  ranAt: string
  totalExported: number
  message: string
  groups: { channel: string; collectionMethod: string; count: number; fileName: string; fileExportId?: number; qlinkBatchId?: string }[]
}

export async function runMidnightExport(): Promise<MidnightExportResult> {
  const res = await request<MidnightExportResult>('/sales/export/run', { method: 'POST' })
  return res.data!
}

export interface ExportFile {
  id: number
  fileName: string
  direction: string
  entryCount: number
  importType: string | null
  description: string | null
  status: string
  createdAt: string
}

export async function getExportFiles(): Promise<ExportFile[]> {
  const res = await request<{ files: ExportFile[] }>('/sales/export/files')
  return res.data!.files
}
export async function downloadExportFile(id: number, fileName = `export-${id}.csv`) {
  const token = getToken()
  const response = await fetch(`${API_BASE}/sales/export/files/${id}/download`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  if (!response.ok) {
    let message = 'Could not download the private export file.'
    try {
      const json = await response.json()
      const details = Array.isArray(json?.details) ? json.details.join(' ') : json?.details
      message = [json?.error, details].filter(Boolean).join(' ') || message
    } catch {
      // The download endpoint may return a non-JSON error body.
    }
    throw new Error(message)
  }
  const blob = await response.blob(); const url = URL.createObjectURL(blob); const a = document.createElement('a')
  a.href = url; a.download = fileName; document.body.appendChild(a); a.click(); a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export type FeedbackProvider = 'NETCASH' | 'QLINK'
export type RepairCallOutcome = 'CONTACTED' | 'CALL_BACK' | 'DECLINED' | 'WRONG_NUMBER'
export type RepairStatus = 'OPEN' | 'QA_PENDING' | 'READY_FOR_REEXPORT' | 'REEXPORTED' | 'CLOSED'
export type RepairQaDecision = 'APPROVE' | 'RETURN'
export interface FeedbackPreviewRow { rowNumber: number; saleId: number; policyNumber?: string; outcome: 'SUCCESS' | 'FAILURE'; externalReference?: string; reason?: string; feedbackAt: string; sequence: number }
export interface BankRepair {
  id: number
  saleId: number
  assignedToId: number | null
  status: RepairStatus | string
  reason: string | null
  firstName: string
  lastName: string
  cellphone?: string | null
  policyNumber?: string | null
  provider?: string
  outcome?: string
  collectionMethod?: 'DEBIT_ORDER' | 'PERSAL' | string | null
  bankDetails?: { bankName: string; accountLastFour: string; accountType: string } | null
  callOutcome?: RepairCallOutcome | null
  callNotes?: string | null
  nextCallAt?: string | null
  callHistory?: RepairCallHistoryEntry[]
  authorizationReference?: string | null
  customerAuthorized?: boolean
  submittedById?: number | null
  submittedAt?: string | null
  qaReviewedById?: number | null
  qaReviewedAt?: string | null
  qaReason?: string | null
  qaHistory?: RepairQaHistoryEntry[]
  events?: ExportMasterRepairEvent[]
}
export interface RepairCallHistoryEntry {
  outcome: RepairCallOutcome
  notes?: string | null
  nextCallAt?: string | null
  actorId?: number | null
  createdAt?: string | null
}
export interface RepairQaHistoryEntry {
  decision: RepairQaDecision
  reason: string
  actorId?: number | null
  createdAt?: string | null
}
export interface FeedbackImport {
  id: number
  provider: FeedbackProvider
  contentHash: string
  sourceName?: string | null
  rowCount: number
  importedBy?: number
  committedAt: string
}
export interface ExportMasterRecord {
  saleId: number
  clientName: string
  cellphone?: string | null
  policyNumber?: string | null
  saleStatus?: string | null
  outcome?: string | null
  provider?: string | null
  externalReference?: string | null
  lastFeedbackAt?: string | null
  reason?: string | null
  readyForReexport?: boolean
  repairStatus?: string | null
  callOutcome?: RepairCallOutcome | null
  callNotes?: string | null
  nextCallAt?: string | null
  authorizationReference?: string | null
  customerAuthorized?: boolean
  submittedById?: number | null
  submittedAt?: string | null
  qaReviewedById?: number | null
  qaReviewedAt?: string | null
  qaReason?: string | null
}
export interface ExportMasterResult {
  records: ExportMasterRecord[]
  counts: { total: number; success: number; failure: number; openRepairs: number }
  pagination: { page: number; limit: number; total: number; totalPages: number }
}
export interface ExportMasterFeedbackAudit {
  provider: FeedbackProvider
  outcome: 'SUCCESS' | 'FAILURE'
  externalReference?: string | null
  reason?: string | null
  feedbackAt: string
  sequence: number
  rowNumber?: number
  sourceName?: string | null
}
export interface ExportMasterRepair {
  id: number
  status: RepairStatus | string
  reason: string | null
  assignedToId: number | null
  saleId?: number
  firstName?: string | null
  lastName?: string | null
  cellphone?: string | null
  policyNumber?: string | null
  collectionMethod?: 'DEBIT_ORDER' | 'PERSAL' | string | null
  bankName?: string | null
  accountLastFour?: string | null
  accountType?: string | null
  bankDetails?: { bankName: string; accountLastFour: string; accountType: string } | null
  callOutcome?: RepairCallOutcome | null
  callNotes?: string | null
  nextCallAt?: string | null
  callHistory?: RepairCallHistoryEntry[]
  authorizationReference?: string | null
  customerAuthorized?: boolean
  submittedById?: number | null
  submittedAt?: string | null
  qaReviewedById?: number | null
  qaReviewedAt?: string | null
  qaReason?: string | null
  qaHistory?: RepairQaHistoryEntry[]
  events: ExportMasterRepairEvent[]
  /** Legacy flattened event fields accepted while older deployments roll forward. */
  event?: string | null
  eventReason?: string | null
  eventAt?: string | null
}
export interface ExportMasterRepairEvent {
  authorizationReference?: string | null
  id?: number
  actorId?: number | null
  event: string
  reason?: string | null
  eventAt?: string | null
  createdAt?: string | null
}
export interface ExportMasterDetail {
  saleId: number
  cellphone?: string | null
  policyNumber?: string | null
  clientName?: string | null
  feedback: ExportMasterFeedbackAudit[]
  repairs: ExportMasterRepair[]
  events?: Array<ExportMasterRepairEvent & { repairId?: number }>
}

export async function previewExportFeedback(provider: FeedbackProvider, content: string) {
  const res = await request<{ provider: FeedbackProvider; contentHash: string; valid: boolean; errors: string[]; rows: FeedbackPreviewRow[]; supportedHeaders: string[] }>('/export-feedback/preview', { method: 'POST', body: JSON.stringify({ provider, content }) })
  return res.data!
}
export async function commitExportFeedback(provider: FeedbackProvider, content: string, sourceName?: string) {
  const res = await request<{ id: number; duplicate: boolean; rowCount: number; committedAt: string }>('/export-feedback/commit', { method: 'POST', body: JSON.stringify({ provider, content, sourceName, confirmed: true }) })
  return res.data!
}
export async function getFeedbackImports(): Promise<FeedbackImport[]> {
  const res = await request<{ imports: FeedbackImport[] }>('/export-feedback/imports')
  return res.data!.imports
}
export async function getExportMaster(filters: { search?: string; outcome?: string; provider?: string; repair?: string; page?: number; limit?: number; sortBy?: string; direction?: string } = {}): Promise<ExportMasterResult> {
  const params = new URLSearchParams()
  Object.entries(filters).forEach(([key, value]) => { if (value !== undefined && value !== '') params.set(key, String(value)) })
  const res = await request<ExportMasterResult>(`/export-feedback/master?${params}`)
  return res.data!
}
export async function getExportMasterDetail(saleId: number): Promise<ExportMasterDetail> {
  const res = await request<ExportMasterDetail>(`/export-feedback/master/${saleId}`)
  // The endpoint keys the response by URL and may omit saleId; normalize it for callers.
  // Older responses also repeated repairs once per event, so coalesce those rows while
  // accepting the current unique-repair-with-events response.
  const repairs = (res.data!.repairs ?? []).reduce<ExportMasterRepair[]>((unique, repair) => {
    const eventRows = Array.isArray(repair.events)
      ? repair.events
      : repair.event
        ? [{ event: repair.event, reason: repair.eventReason, eventAt: repair.eventAt }]
        : []
    const existing = unique.find((item) => item.id === repair.id)
    if (existing) {
      existing.events = [...existing.events, ...eventRows]
    } else {
      unique.push({ ...repair, events: eventRows })
    }
    return unique
  }, [])
  const events = (res.data!.events ?? []).map((event) => ({
    ...event,
    reason: event.reason ?? (event as ExportMasterRepairEvent & { eventReason?: string | null }).eventReason,
  }))
  const repairsWithEvents = repairs.map((repair) => ({
    ...repair,
    events: [
      ...repair.events,
      ...events.filter((event) => event.repairId === repair.id),
    ],
  }))
  return { ...res.data!, saleId: res.data!.saleId ?? saleId, repairs: repairsWithEvents, events }
}
export async function getBankRepairs(): Promise<BankRepair[]> {
  const res = await request<{ repairs: BankRepair[] }>('/export-feedback/repairs')
  return res.data!.repairs
}
export interface RepairBankDetailsResponse {
  repairId: number
  bankDetails: { bankName: string; accountLastFour: string; accountType: string }
  customerAuthorized?: boolean
  authorizationReference?: string
}

export interface RepairBankDetailsPayload {
  bankName: string
  accountNumber: string
  branchCode: string
  accountType: 'CHEQUE' | 'SAVINGS' | 'TRANSMISSION'
  customerAuthorized: true
  authorizationReference: string
}

export async function saveRepairBankDetails(id: number, data: RepairBankDetailsPayload): Promise<RepairBankDetailsResponse> {
  const res = await request<RepairBankDetailsResponse>(`/export-feedback/repairs/${id}/bank-details`, { method: 'PUT', body: JSON.stringify(data) })
  return res.data!
}
export async function recordRepairCallOutcome(id: number, payload: {
  outcome: RepairCallOutcome
  notes?: string
  nextCallAt?: string
}) {
  const res = await request<BankRepair>(`/export-feedback/repairs/${id}/call-outcome`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return res.data!
}
export async function resolveBankRepair(id: number, reason: string, customerAuthorized: boolean) {
  const res = await request<any>(`/export-feedback/repairs/${id}/resolve`, {
    method: 'POST',
    body: JSON.stringify({ reason, customerAuthorized }),
  })
  return res.data!
}
/** The legacy resolve route now records a QA submission; it never makes a repair ready. */
export const submitRepairToQa = resolveBankRepair
export async function reviewBankRepairQa(id: number, decision: RepairQaDecision, reason: string) {
  const res = await request<BankRepair>(`/export-feedback/repairs/${id}/qa`, {
    method: 'POST',
    body: JSON.stringify({ decision, reason }),
  })
  return res.data!
}
export const reviewRepairQa = reviewBankRepairQa
export async function downloadFeedbackTemplate(provider: FeedbackProvider) {
  const token = getToken()
  const response = await fetch(`${API_BASE}/export-feedback/template?provider=${provider}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  if (!response.ok) throw new Error('Could not download the feedback template.')
  const blob = await response.blob(); const url = URL.createObjectURL(blob); const a = document.createElement('a')
  a.href = url; a.download = `${provider.toLowerCase()}_feedback_template.csv`; document.body.appendChild(a); a.click(); a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// ─── Quality Assurance ─────────────────────────────────────────────

export async function getQAItems(status?: string, page = 1, limit = 20): Promise<PaginatedResult<QAItem>> {
  const params = new URLSearchParams()
  if (status) params.set('status', status)
  params.set('page', String(page))
  params.set('limit', String(limit))
  const res = await request<any>(`/qa?${params.toString()}`)
  const d = res.data!
  const items = (Array.isArray(d) ? d : d.qualityChecks ?? []) as QAItem[]
  const pagination: PaginationInfo = d.pagination ?? { page, limit, total: items.length, totalPages: 1 }
  return { data: items, pagination }
}

export async function submitQAVerdict(id: number, payload: { verdict: string; notes?: string }) {
  const res = await request<QAItem>(`/qa/${id}/verdict`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return res.data!
}

// ─── Agents ────────────────────────────────────────────────────────

function mapAgent(a: any): Agent {
  return {
    id: a.id,
    firstName: a.firstName,
    lastName: a.lastName,
    mobileNo: a.mobileNo,
    role: a.role ?? 'AMBASSADOR',
    tier: a.tier ?? 'Bronze',
    referralCount: a.referralCount ?? a._count?.referralBatches ?? 0,
    leadCount: a.leadCount ?? a._count?.leads ?? 0,
    saleCount: a.saleCount ?? a._count?.sales ?? a.metrics?.approvedSales ?? 0,
    activationCount: a.activationCount ?? 0,
    totalEarnings: a.totalEarnings ?? a.metrics?.totalLedgerEarnings ?? 0,
    status: a.status ?? (a.isActive ? 'active' : 'inactive'),
    assignedCampaignId: a.assignedCampaignId ?? null,
    assignedCampaignName: a.assignedCampaignName ?? a.assignedCampaign?.name ?? null,
    createdAt: a.createdAt,
  }
}

export async function getAgents() {
  const res = await request<{ agents: any[]; pagination: any }>('/admin/agents')
  const agents = res.data!.agents ?? []
  return agents.map(mapAgent)
}

export async function createAgent(payload: CreateAgentPayload) {
  const res = await request<any>('/admin/agents', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return mapAgent(res.data!)
}

export async function getAgent(id: number) {
  const res = await request<Agent>(`/admin/agents/${id}`)
  return res.data!
}

export async function updateAgentRole(id: number, role: string) {
  const res = await request<Agent>(`/admin/agents/${id}/role`, {
    method: 'PUT',
    body: JSON.stringify({ role }),
  })
  return res.data!
}

export async function updateAgentTier(id: number, tier: string) {
  const res = await request<Agent>(`/admin/agents/${id}/tier`, {
    method: 'PUT',
    body: JSON.stringify({ tier }),
  })
  return res.data!
}

export async function assignAgentCampaign(id: number, campaignId: number | null) {
  const res = await request<Agent>(`/admin/agents/${id}/campaign`, {
    method: 'PUT',
    body: JSON.stringify({ campaignId }),
  })
  return res.data!
}

// ─── Leaderboard ──────────────────────────────────────────────────

export interface LeaderboardEntry {
  rank: number
  name: string
  referrals: number
  activations: number
  earnings: number
  tier: string
  trend: 'up' | 'down' | 'same'
}

export async function getLeaderboard(period?: string): Promise<LeaderboardEntry[]> {
  try {
    const params = period ? `?period=${period}` : ''
    const res = await request<LeaderboardEntry[]>(`/leaderboard${params}`)
    return res.data ?? []
  } catch {
    return []
  }
}

// ─── Documents / Welcome Packs ─────────────────────────────────────

export async function getWelcomePacks() {
  try {
    const res = await request<any>('/documents/welcome-pack')
    const d = res.data!
    return (Array.isArray(d) ? d : d.documents ?? []) as WelcomePack[]
  } catch {
    return [] as WelcomePack[]
  }
}

export async function generateWelcomePack(payload: { clientId: number; productId: number }) {
  const res = await request<WelcomePack>('/documents/welcome-pack/generate', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return res.data!
}

// ─── SMS ───────────────────────────────────────────────────────────

export async function getSmsHistory() {
  const res = await request<any>('/sms')
  const d = res.data!
  return (Array.isArray(d) ? d : d.messages ?? d.sms ?? []) as SmsRecord[]
}

export async function sendSms(payload: { recipient: string; message: string; template?: string }) {
  const res = await request<SmsRecord>('/sms/send', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return res.data!
}

export async function sendBulkSms(payload: {
  recipients: string[]
  message: string
  template?: string
}) {
  const res = await request<{ sent: number; failed: number }>('/sms/bulk', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return res.data!
}

export async function getSmsTemplates() {
  try {
    const res = await request<any>('/sms/templates')
    const d = res.data!
    return (Array.isArray(d) ? d : d.templates ?? []) as { id: string; name: string; body: string }[]
  } catch {
    return [] as { id: string; name: string; body: string }[]
  }
}

// ─── AI Agents ────────────────────────────────────────────────────

export interface AiAgentStatus {
  agentKey: string
  lastRun: string | null
  itemsProcessed: number
  successCount: number
  errorCount: number
  status: string
  autoRun: boolean
}

export interface AiAgentRun {
  id: number
  agentKey: string
  startedAt: string
  completedAt?: string
  itemsProcessed: number
  successCount: number
  errorCount: number
  status: string
}

export async function getAiAgentStatuses() {
  const res = await request<any>('/agents')
  const d = res.data!
  const arr = Array.isArray(d) ? d : d.agents ?? []
  return arr.map((a: any) => ({
    agentKey: a.name ?? a.agentKey ?? '',
    lastRun: a.lastRun ?? null,
    itemsProcessed: a.lastResult?.itemsProcessed ?? a.itemsProcessed ?? 0,
    successCount: a.lastResult?.successCount ?? a.successCount ?? 0,
    errorCount: a.lastResult?.errorCount ?? a.errorCount ?? 0,
    status: a.isRunning ? 'running' : a.status ?? 'idle',
    autoRun: a.isScheduled ?? a.autoRun ?? false,
  })) as AiAgentStatus[]
}

export async function triggerAiAgent(agentKey: string) {
  const res = await request<AiAgentRun>(`/agents/${agentKey}/run`, {
    method: 'POST',
  })
  return res.data!
}

export async function getAiAgentHistory(agentKey: string) {
  const res = await request<{ runs: AiAgentRun[]; pagination: any }>(`/agents/${agentKey}/history`)
  return res.data!.runs
}

export async function toggleAiAgentAuto(agentKey: string, autoRun: boolean) {
  const res = await request<AiAgentStatus>(`/agents/${agentKey}/auto`, {
    method: 'PUT',
    body: JSON.stringify({ autoRun }),
  })
  return res.data!
}

// ─── Workflows ────────────────────────────────────────────────────

export interface WorkflowStep {
  id: number
  workflowId: number
  order: number
  name: string
  actionType: string
  config: Record<string, unknown>
}

export interface Workflow {
  id: number
  name: string
  description?: string
  trigger: string
  isActive: boolean
  steps?: WorkflowStep[]
  createdAt: string
}

export interface WorkflowStepInstance {
  id: number
  instanceId: number
  stepId: number
  step?: WorkflowStep
  status: string
  result: Record<string, unknown> | null
  startedAt: string | null
  completedAt: string | null
  error: string | null
}

export interface WorkflowInstance {
  id: number
  workflowId: number
  workflow?: Workflow
  entityType: string
  entityId: number
  status: string
  currentStep: number
  context: Record<string, unknown>
  steps: WorkflowStepInstance[]
  startedAt: string
  completedAt: string | null
  error: string | null
}

export interface WorkflowStats {
  activeWorkflows: number
  runningInstances: number
  completedToday: number
  failedCount: number
  pendingApproval: number
}

export async function getWorkflows() {
  const res = await request<any>('/workflows')
  const d = res.data!
  return (Array.isArray(d) ? d : d.workflows ?? []) as Workflow[]
}

export async function getWorkflow(id: number) {
  const res = await request<Workflow>(`/workflows/${id}`)
  return res.data!
}

export async function createWorkflow(data: {
  name: string
  description?: string
  trigger: string
  isActive: boolean
}) {
  const res = await request<Workflow>('/workflows', {
    method: 'POST',
    body: JSON.stringify(data),
  })
  return res.data!
}

export async function updateWorkflow(
  id: number,
  data: Partial<{ name: string; description: string; trigger: string; isActive: boolean }>
) {
  const res = await request<Workflow>(`/workflows/${id}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
  return res.data!
}

export async function addWorkflowStep(
  workflowId: number,
  data: { name: string; actionType: string; config: Record<string, unknown>; order: number }
) {
  const res = await request<WorkflowStep>(`/workflows/${workflowId}/steps`, {
    method: 'POST',
    body: JSON.stringify(data),
  })
  return res.data!
}

export async function updateWorkflowStep(
  stepId: number,
  data: Partial<{ name: string; actionType: string; config: Record<string, unknown>; order: number }>
) {
  const res = await request<WorkflowStep>(`/workflows/steps/${stepId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
  return res.data!
}

export async function deleteWorkflowStep(stepId: number) {
  await request(`/workflows/steps/${stepId}`, { method: 'DELETE' })
}

export async function triggerWorkflow(
  workflowId: number,
  entityType: string,
  entityId: number
) {
  const res = await request<WorkflowInstance>(`/workflows/${workflowId}/trigger`, {
    method: 'POST',
    body: JSON.stringify({ entityType, entityId }),
  })
  return res.data!
}

export async function getWorkflowInstances(filters?: {
  workflowId?: number
  status?: string
  entityType?: string
}) {
  const params = new URLSearchParams()
  if (filters?.workflowId) params.set('workflowId', String(filters.workflowId))
  if (filters?.status) params.set('status', filters.status)
  if (filters?.entityType) params.set('entityType', filters.entityType)
  const q = params.toString() ? `?${params.toString()}` : ''
  const res = await request<any>(`/workflows/instances${q}`)
  const d = res.data!
  return (Array.isArray(d) ? d : d.instances ?? []) as WorkflowInstance[]
}

export async function getWorkflowInstance(id: number) {
  const res = await request<WorkflowInstance>(`/workflows/instances/${id}`)
  return res.data!
}

export async function resumeWorkflowInstance(id: number, approved: boolean) {
  await request(`/workflows/instances/${id}/resume`, {
    method: 'POST',
    body: JSON.stringify({ approved }),
  })
}

export async function cancelWorkflowInstance(id: number) {
  await request(`/workflows/instances/${id}/cancel`, {
    method: 'POST',
  })
}

export async function processWorkflows() {
  const res = await request<{ processed: number; completed: number; failed: number }>(
    '/workflows/process',
    { method: 'POST' }
  )
  return res.data!
}

export async function getWorkflowStats() {
  const res = await request<any>('/workflows/stats')
  const d = res.data!
  // Backend returns nested shape; map to flat WorkflowStats
  if (d && (d.workflows || d.instances)) {
    return {
      activeWorkflows:   d.workflows?.active  ?? 0,
      runningInstances:  d.instances?.active  ?? 0,
      completedToday:    d.instances?.completed ?? 0,
      failedCount:       d.instances?.failed   ?? 0,
      pendingApproval:   d.instances?.paused   ?? 0,
    } as WorkflowStats
  }
  return d as WorkflowStats
}

// ─── Admin Stats & Audit ──────────────────────────────────────────

export interface AuditLogEntry {
  id: number
  action: string
  entity: string
  entityId?: number
  userId: number
  userName: string
  details?: string
  timestamp: string
}

export async function getAuditLog(filters?: { entity?: string; userId?: number; limit?: number }) {
  const params = new URLSearchParams()
  if (filters?.entity) params.set('entity', filters.entity)
  if (filters?.userId) params.set('userId', String(filters.userId))
  if (filters?.limit) params.set('limit', String(filters.limit))
  const q = params.toString() ? `?${params.toString()}` : ''
  const res = await request<AuditLogEntry[]>(`/admin/audit-log${q}`)
  return res.data!
}

// ─── Campaigns ────────────────────────────────────────────────────

export interface Campaign {
  id: number
  name: string
  status?: string
  isActive?: boolean
  startDate: string
  endDate?: string
  saleCount?: number
  _count?: { assignedAmbassadors?: number }
  createdAt: string
}

export async function getCampaigns() {
  const campaigns: Campaign[] = []
  let page = 1
  let totalPages = 1

  do {
    const res = await request<any>(`/sales/campaigns?page=${page}&limit=100`)
    const d = res.data!
    campaigns.push(...((Array.isArray(d) ? d : d.campaigns ?? []) as Campaign[]))
    totalPages = Array.isArray(d) ? 1 : d.pagination?.totalPages ?? 1
    page += 1
  } while (page <= totalPages)

  return campaigns
}

// ─── Debit Orders ─────────────────────────────────────────────────

export interface DebitOrder {
  id: number
  policyId: number
  policyNumber: string
  clientName: string
  amount: number
  bankName: string
  accountNumber: string
  status: string
  nextDebitDate: string
}

export async function getDebitOrders() {
  const res = await request<DebitOrder[]>('/payments/debit-orders')
  return res.data!
}

export async function updateDebitOrderStatus(id: number, status: string) {
  const res = await request<DebitOrder>(`/payments/debit-orders/${id}/status`, {
    method: 'PUT',
    body: JSON.stringify({ status }),
  })
  return res.data!
}

// ─── Integrations ─────────────────────────────────────────────────

export interface IntegrationConfig {
  id: number
  name: string
  displayName: string
  baseUrl: string
  status: string
  lastSyncAt: string | null
  settings: Record<string, unknown>
}

export interface QLinkBatch {
  id: number
  batchId: string
  product: string
  description: string
  recordCount: number
  status: string
  createdAt: string
}

export interface FileExport {
  id: number
  fileName: string
  direction: string
  entryCount: number
  importType: string
  status: string
  createdAt: string
}

export interface BankValidationResult {
  valid: boolean
  message: string
}

export interface Bank {
  code: string
  name: string
}

export async function getIntegrations() {
  const res = await request<IntegrationConfig[]>('/integrations')
  return res.data!.map(config => ({ ...config, name: config.name.toLowerCase(), status: config.status.toLowerCase() }))
}

export async function getIntegration(name: string) {
  const res = await request<IntegrationConfig>(`/integrations/${name}`)
  return res.data!
}

export async function updateIntegration(name: string, data: Partial<IntegrationConfig>) {
  const res = await request<IntegrationConfig>(`/integrations/${name}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
  return res.data!
}

export async function testIntegration(name: string) {
  const res = await request<{ success: boolean; message: string }>(
    `/integrations/${name}/test`,
    { method: 'POST' }
  )
  return res.data!
}

// QLink
export async function triggerQLinkExport(policyIds?: number[]) {
  const res = await request<{ batchId: string; recordCount: number }>(
    '/integrations/qlink/export',
    {
      method: 'POST',
      body: JSON.stringify({ policyIds }),
    }
  )
  return res.data!
}

export async function getQLinkBatches() {
  const res = await request<QLinkBatch[]>('/integrations/qlink/batches')
  return res.data!
}

// SagePay
export async function syncSagePayTransactions() {
  const res = await request<{ imported: number }>(
    '/integrations/sagepay/sync',
    { method: 'POST' }
  )
  return res.data!
}

// Bank validation (SagePay / Netcash)
export async function validateBankAccount(account: string, branch: string, type: string) {
  const res = await request<BankValidationResult>(
    '/integrations/bank/validate',
    {
      method: 'POST',
      body: JSON.stringify({ accountNumber: account, branchCode: branch, accountType: type }),
    }
  )
  return res.data!
}

export async function getBankList() {
  const res = await request<Bank[]>('/integrations/bank/list')
  return res.data!
}

export async function validateNetcashBankAccount(account: string, branch: string, type: string) {
  const res = await request<{ valid: boolean; responseMessage: string }>(
    '/integrations/netcash/validate-bank',
    { method: 'POST', body: JSON.stringify({ accountNumber: account, branchCode: branch, accountType: type }) }
  )
  return { valid: res.data!.valid, message: res.data!.responseMessage }
}

// SMS Portal
export async function sendTestSms(number: string, message: string) {
  const res = await request<{ sent: boolean }>(
    '/integrations/sms/send',
    {
      method: 'POST',
      body: JSON.stringify({ number, message }),
    }
  )
  return res.data!
}

export async function sendBulkIntegrationSms(numbers: string[], message: string) {
  const res = await request<{ sent: number; failed: number }>(
    '/integrations/sms/bulk',
    {
      method: 'POST',
      body: JSON.stringify({ numbers, message }),
    }
  )
  return res.data!
}

// ViciDialer
export async function uploadViciDialerLeads(leadIds: number[]) {
  const res = await request<{ uploaded: number }>(
    '/integrations/vicidialer/upload',
    {
      method: 'POST',
      body: JSON.stringify({ leadIds }),
    }
  )
  return res.data!
}

// Guard Risk
export async function triggerGuardRiskExport() {
  const res = await request<{ success: boolean }>(
    '/integrations/guardrisk/export',
    { method: 'POST' }
  )
  return res.data!
}

// WhatsApp via Zapier (legacy)
export type ZapierWaTemplate = 'ambassador_invite' | 'referrals_received' | 'member_signup'

export async function sendZapierWhatsApp(phone: string, template: ZapierWaTemplate, name?: string) {
  const res = await request<{ sent: boolean; webhookConfigured: boolean }>(
    '/integrations/zapier/whatsapp/send',
    {
      method: 'POST',
      body: JSON.stringify({ phone, template, name }),
    }
  )
  return res.data!
}

export async function getZapierWhatsAppTemplates() {
  const res = await request<{
    templates: Array<{ id: string; name: string; description: string; envVar: string }>
    status: Array<{ template: string; name: string; configured: boolean }>
  }>('/integrations/zapier/whatsapp/templates')
  return res.data!
}

// WhatsApp via UltraMsg
export type UltraMsgTemplate = 'ambassador_invite' | 'referrals_received' | 'member_signup'

export interface UltraMsgTemplateInfo {
  id: UltraMsgTemplate
  name: string
  description: string
  trigger: string
}

export async function getUltraMsgStatus() {
  const res = await request<{
    configured: boolean
    instanceId: string | null
    templates: UltraMsgTemplateInfo[]
  }>('/integrations/ultramsg/status')
  return res.data!
}

export async function sendUltraMsgWhatsApp(
  phone: string,
  template: UltraMsgTemplate,
  name?: string
) {
  const res = await request<{ sent: boolean; phone: string; template: string; configured: boolean }>(
    '/integrations/ultramsg/send',
    {
      method: 'POST',
      body: JSON.stringify({ phone, template, name }),
    }
  )
  return res.data!
}

export async function getUltraMsgPreview(template: UltraMsgTemplate, name?: string) {
  const params = name ? `?name=${encodeURIComponent(name)}` : ''
  const res = await request<{ template: string; body: string }>(
    `/integrations/ultramsg/preview/${template}${params}`
  )
  return res.data!
}

export interface UltraMsgHistoryMessage {
  id: string
  type: string
  from: string
  to: string
  body: string
  time: number
  status: string
  ack: string
}

export async function getUltraMsgMessages(
  status: 'all' | 'sent' | 'queue' | 'unsent' | 'invalid' | 'expired' = 'sent'
) {
  const res = await request<UltraMsgHistoryMessage[]>(
    `/integrations/ultramsg/messages?status=${status}&limit=100`
  )
  return res.data ?? []
}

// File Exports
export async function getFileExports() {
  const res = await request<FileExport[]>('/integrations/files')
  return res.data!
}

// ─── Lead Dialler Flow ───────────────────────────────────────────────────────

export type CallOutcome = 'SALE_MADE' | 'COULD_NOT_REACH' | 'NOT_INTERESTED' | 'CALLBACK_SCHEDULED'

export interface AdminLead {
  id: number
  firstName: string
  lastName: string
  contactNo: string
  preferredContact: string | null
  status: string
  type: 'REFERRAL_LEAD' | 'MEMBER_SIGNUP'
  employerName: string | null
  idNumber: string | null
  notes: string | null
  callOutcome: CallOutcome | null
  callNotes: string | null
  dialledAt: string | null
  assignedAt: string | null
  datePaid: string | null
  createdAt: string
  ambassador: { id: number; firstName: string; lastName: string; mobileNo: string }
  assignedAgent: { id: number; firstName: string; lastName: string } | null
}

export interface AgentDialLead {
  id: number
  firstName: string
  lastName: string
  contactNo: string
  preferredContact: string | null
  type: 'REFERRAL_LEAD' | 'MEMBER_SIGNUP'
  status: string
  employerName: string | null
  notes: string | null
  callOutcome: CallOutcome | null
  callNotes: string | null
  dialledAt: string | null
  assignedAt: string | null
  ambassador: { firstName: string; lastName: string }
}

export interface DialAgent {
  id: number
  name: string
  assignedCount: number
  dailyLeadQuota: number
  assignedToday: number
  remainingToday: number
}

export async function getAdminLeads(params: {
  page?: number
  limit?: number
  type?: string
  status?: string
  assigned?: 'assigned' | 'unassigned' | ''
} = {}) {
  const q = new URLSearchParams()
  if (params.page) q.set('page', String(params.page))
  if (params.limit) q.set('limit', String(params.limit))
  if (params.type) q.set('type', params.type)
  if (params.status) q.set('status', params.status)
  if (params.assigned) q.set('assigned', params.assigned)
  const res = await request<{ leads: AdminLead[]; pagination: { total: number; page: number; totalPages: number } }>(
    `/leads/admin/all?${q}`
  )
  return res.data!
}

export async function getDialAgents() {
  const res = await request<DialAgent[]>('/leads/admin/agents')
  return res.data!
}

export async function assignLead(leadId: number, agentId: number | null) {
  const res = await request(`/leads/admin/${leadId}/assign`, {
    method: 'PUT',
    body: JSON.stringify({ agentId }),
  })
  return res.data
}

export async function bulkAssignLeads(leadIds: number[], agentId: number) {
  const res = await request('/leads/admin/bulk-assign', {
    method: 'PUT',
    body: JSON.stringify({ leadIds, agentId }),
  })
  return res.data
}

export async function recordCallOutcome(
  leadId: number,
  callOutcome: CallOutcome,
  callNotes?: string
) {
  const res = await request(`/leads/${leadId}/outcome`, {
    method: 'PUT',
    body: JSON.stringify({ callOutcome, callNotes }),
  })
  return res.data
}

export async function getAdminLead(id: number) {
  const res = await request<AdminLead>(`/leads/admin/${id}`)
  return res.data!
}

export async function getAgentDialList(outcome?: 'pending' | 'completed') {
  const q = outcome ? `?outcome=${outcome}` : ''
  const res = await request<{
    leads: AgentDialLead[]
    summary: { total: number; pending: number; completed: number; sales: number }
  }>(`/leads/agent/diallist${q}`)
  return res.data!
}

// Daily lead quota
export interface PullLeadsResult {
  assigned: number
  quota: number
  assignedToday: number
  remainingToday: number
  message: string
}

export async function pullLeads(opts: { count?: number; type?: string } = {}): Promise<PullLeadsResult> {
  const res = await request<PullLeadsResult>('/leads/agent/get-leads', {
    method: 'POST',
    body: JSON.stringify(opts),
  })
  return res.data!
}

export async function setAgentQuota(agentId: number, quota: number) {
  const res = await request<{ id: number; name: string; dailyLeadQuota: number }>(
    `/leads/admin/agents/${agentId}/quota`,
    { method: 'PUT', body: JSON.stringify({ quota }) }
  )
  return res.data!
}

// ─── Q-Link payroll maintenance runs (premium changes / cancellations) ─────
export type QlinkRunStatus = 'draft' | 'approved' | 'sending' | 'completed'
export type QlinkItemStatus = 'invalid' | 'ready' | 'sending' | 'accepted' | 'rejected' | 'unknown'
export interface QlinkRun {
  id: string; name: string; salaryMonth: string; payroll: string; target: 'QA' | 'LIVE'; status: QlinkRunStatus
  createdAt: string; approvedAt: string | null; counts?: Partial<Record<QlinkItemStatus, number>>
}
export interface QlinkRunItem {
  id: string; lineNo: number; tranType: string; emplNo: string; reference: string; surname: string; initials: string
  idNo: string; deductType: string; currentCents: number | null; newCents: number | null; inflationUpdate: boolean
  status: QlinkItemStatus; errorCode: string | null; errorMessage: string | null; qlinkLogId: string | null
  resolvedNote: string | null; sentAt: string | null; response: { identitySource?: string; warnings?: string[] } | null
}
export async function listQlinkRuns() {
  return (await request<QlinkRun[]>('/providers/qlink-runs')).data!
}
export async function getQlinkRun(id: string) {
  return (await request<{ run: QlinkRun; items: QlinkRunItem[] }>(`/providers/qlink-runs/${id}`)).data!
}
// A CSV creates one run; an Excel workbook creates one run per sheet (payroll taken from the sheet name).
export async function createQlinkRuns(name: string, salaryMonth: string, file: { content: string } | { workbookBase64: string }, inflation = false) {
  return (await request<{ run: QlinkRun; items: QlinkRunItem[] }[]>('/providers/qlink-runs', {
    method: 'POST', body: JSON.stringify({ name, salaryMonth, ...file, inflation }),
  })).data!
}
export async function deleteQlinkRun(id: string) {
  await request(`/providers/qlink-runs/${id}`, { method: 'DELETE' })
}
export async function approveQlinkRun(id: string, target: 'QA' | 'LIVE') {
  return (await request<{ run: QlinkRun; items: QlinkRunItem[] }>(`/providers/qlink-runs/${id}/approve`, {
    method: 'POST', body: JSON.stringify({ target }),
  })).data!
}
export async function getQlinkLiveStatus() {
  return (await request<{ enabled: boolean; credentials: boolean }>('/providers/qlink-runs/live-status')).data!
}
export async function sendQlinkRun(id: string) {
  return (await request<{ run: QlinkRun; items: QlinkRunItem[] }>(`/providers/qlink-runs/${id}/send`, { method: 'POST', body: '{}' })).data!
}
export async function resolveQlinkItem(id: string, outcome: 'accepted' | 'rejected', note: string) {
  await request(`/providers/qlink-runs/items/${id}/resolve`, { method: 'POST', body: JSON.stringify({ outcome, note }) })
}
export async function downloadQlinkRunResults(id: string, filename: string) {
  const res = await fetch(`${API_BASE}/providers/qlink-runs/${id}/results.csv`, {
    headers: { Authorization: `Bearer ${getToken() ?? ''}` },
  })
  if (!res.ok) throw new Error('Results could not be downloaded.')
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click()
  URL.revokeObjectURL(url)
}
