export type DocumentId = number | string
export type DocumentTemplate = { id: string; label: string; available: boolean; reason?: string }
export type DocumentPolicy = { id: DocumentId; policyNumber: string; clientName: string; productName: string; email: string | null; isTest: boolean }
export type DocumentChannel = 'email' | 'whatsapp'
export type DocumentChannels = { email: { configured: boolean; webhookConfigured: boolean }; whatsapp: { configured: boolean } }
export type DocumentEmailStatus = {
  configured: boolean; webhookConfigured: boolean; status: string
  records: Array<{ record?: string; type: string; name: string; value: string; ttl?: string; priority?: number; status?: string }>
}
export type ApprovedDocumentChange = { id: DocumentId; oldAmount: number | string; newAmount: number | string; effectiveDate: string }
export type DocumentRequest = { policyId: DocumentId; templateId: string; changeId?: DocumentId }
export type ArchivedDocument = { id: DocumentId; templateId: string; templateVersion: string; createdAt: string; sentAt?: string | null; status: string; sha256: string | null; filename: string | null; channel?: DocumentChannel | null; providerId?: string | null; deliveryStatus?: string | null; deliveryUpdatedAt?: string | null }
export type DocumentSendResult = { archiveId: DocumentId; status: 'ACCEPTED' | 'UNKNOWN' | 'FAILED' | 'PREPARING' | 'SENDING'; sha256: string | null; templateVersion: string }

export class PersonalisedDocumentError extends Error {
  constructor(message: string, readonly fields: string[] = [], readonly uncertain = false) {
    super(message)
  }
}

const base = '/api/documents/personalised'
export async function personalisedResponse(path: string, body?: unknown, signal?: AbortSignal) {
  try {
    return await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'include',
      signal,
      headers: {
        Authorization: `Bearer ${localStorage.getItem('ambassador_token') ?? ''}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new PersonalisedDocumentError('Connection interrupted. The request outcome could not be confirmed.', [], true)
  }
}

async function readJson(response: Response) {
  try { return await response.json() } catch {
    throw new PersonalisedDocumentError('The server returned an unreadable response.', [], true)
  }
}

async function responseError(response: Response): Promise<never> {
  const payload = await readJson(response)
  const fields: string[] = Array.isArray(payload.fields) ? payload.fields.filter((field: unknown) => typeof field === 'string') : []
  if (Array.isArray(payload.errors)) {
    payload.errors.forEach((item: unknown, index: number) => {
      if (typeof item === 'string') fields.push(`Sample ${index + 1}: ${item}`)
      else if (item && typeof item === 'object') {
        const entry = item as { error?: string; fields?: string[]; index?: number }
        fields.push(`Sample ${typeof entry.index === 'number' ? entry.index + 1 : index + 1}: ${entry.error || 'Validation failed'}${Array.isArray(entry.fields) ? ` — ${entry.fields.join(', ')}` : ''}`)
      }
    })
  }
  throw new PersonalisedDocumentError(typeof payload.error === 'string' ? payload.error : `Request could not be completed (${response.status}).`, fields, response.status >= 500)
}

export async function personalisedJson<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await personalisedResponse(path, body, signal)
  if (!response.ok) return responseError(response)
  const payload = await readJson(response)
  if (Array.isArray(payload)) return payload as T
  if (!payload.success) {
    // Use the same structured validation handling for successful HTTP error envelopes.
    return responseError(new Response(JSON.stringify(payload), { status: 422 }))
  }
  return payload.data as T
}

export async function personalisedPdf(path: string, body?: unknown): Promise<Blob> {
  const response = await personalisedResponse(path, body)
  if (!response.ok || !response.headers.get('content-type')?.includes('application/pdf')) return responseError(response)
  return response.blob()
}
