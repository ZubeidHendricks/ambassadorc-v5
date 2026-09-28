// Native policy premium operations. Kept separate from catalogue product rates.
import type { PremiumChange } from './api'

export type NativePolicy = {
  id: number; policyNumber: string; clientName: string; productName: string; premiumAmount: number
}

async function premiumRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/policies${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${localStorage.getItem('ambassador_token') ?? ''}`,
    },
  })
  const body = await response.json().catch(() => null)
  if (!response.ok || !body?.success) throw new Error(body?.error || `Premium request failed (${response.status}).`)
  return body.data as T
}

export const searchNativeActivePolicies = (search: string) =>
  premiumRequest<NativePolicy[]>(`/native-active?search=${encodeURIComponent(search)}`)

export const requestNativePremiumChange = (policyId: number, oldAmount: number, newAmount: number, reason: string, effectiveDate: string) =>
  premiumRequest<PremiumChange>(`/${policyId}/premium-change`, {
    method: 'POST', body: JSON.stringify({ oldAmount, newAmount, reason, effectiveDate }),
  })

export const decideNativePremiumChange = (id: number, status: 'APPROVED' | 'REJECTED') =>
  premiumRequest<PremiumChange>(`/premium-changes/${id}`, {
    method: 'PUT', body: JSON.stringify({ status, confirmNotice: status === 'APPROVED' }),
  })

export const retryNativePremiumNotice = (id: number) =>
  premiumRequest<PremiumChange>(`/premium-changes/${id}/retry-notice`, {
    method: 'POST', body: JSON.stringify({ confirmNotice: true }),
  })