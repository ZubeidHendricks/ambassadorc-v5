export type Provider = 'NETCASH' | 'QLINK'
export interface ProviderStatus {
  liveEnabled: boolean
  liveAvailable: false
  jwtConfigured: boolean
  missing: { NETCASH: string[]; QLINK: string[] }
  warnings: string[]
}
export interface Submission {
  id: string
  key: string
  provider: Provider
  mode: string
  status: string
  saleId: number | null
  policyId: number | null
  createdAt: string
  fileToken: string | null
  errorCode: string | null
}
export interface SubmissionDetail {
  submission: Submission
  events: { kind: string; payload: unknown; createdAt: string }[]
}
export interface Journey {
  submission: Submission
  stages: { stage: string; status: string }[]
  message: string
}
export interface DryRun {
  provider: Provider
  reference: string
  amountCents: number
  salaryMonth: string
  saleId?: number
  policyId?: number
}

// The application's request helper is private to lib/api.ts. Mirror its
// relative API and bearer-token convention without changing that shared file.
async function request<T>(path: string, body?: unknown): Promise<T> {
  const token = localStorage.getItem('ambassador_token')
  const response = await fetch(`/api/providers${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  let result: { success: boolean; data: T; error?: string }
  try {
    result = await response.json()
  } catch {
    throw new Error(`Provider service returned an unreadable response (${response.status}). Please retry.`)
  }
  if (!response.ok || !result.success) throw new Error(result.error || `Provider request failed (${response.status})`)
  return result.data
}

const submissionPath = (id: string) => `/submissions/${encodeURIComponent(id)}`
export const providerApi = {
  status: () => request<ProviderStatus>('/status'),
  submissions: () => request<Submission[]>('/submissions'),
  dryRun: (body: DryRun) => request<Submission>('/dry-run', body),
  detail: (id: string) => request<SubmissionDetail>(submissionPath(id)),
  approve: (id: string) => request<Submission>(`${submissionPath(id)}/approve`, {}),
  submit: (id: string, outcome: 'accepted' | 'rejected' | 'timeout') =>
    request<Submission>(`${submissionPath(id)}/submit`, { mode: 'mock', outcome }),
  reconcile: (id: string, content: string) =>
    request<unknown>(`${submissionPath(id)}/reconcile`, { content }),
  journey: (provider: Provider, outcome: 'accepted' | 'rejected') =>
    request<Journey>('/mock-journey', { provider, outcome }),
}
