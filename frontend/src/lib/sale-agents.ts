import type { Sale } from './api'

// Sales come from three places, each identifying its agent differently:
//   native:12      a sale captured in the app (agentId is an app user id)
//   sync:340       a FoxPro sync row (agentId is a FoxPro SalesAgentId)
//   register:NAME  a historical register import (stored against a placeholder
//                  user; the real agent is the name in capturedBy / agentName)
export function isRegisterSale(sale: Pick<Sale, 'source'>): boolean {
  return sale.source?.startsWith('HISTORICAL_REGISTER:') === true
}

// Register names vary in spacing and case, so the key normalises both.
export function registerAgentKey(name: string | null | undefined): string {
  const normalised = (name ?? '').replace(/[\s\u00a0]+/g, ' ').trim()
  return `register:${(normalised || 'Unassigned').toLowerCase()}`
}

export function saleAgentKey(sale: Pick<Sale, 'origin' | 'agentId' | 'source' | 'agentName'>): string {
  if (isRegisterSale(sale)) return registerAgentKey(sale.agentName)
  return `${sale.origin ?? 'native'}:${sale.agentId ?? 0}`
}

export function nativeAgentKey(agentId: number): string {
  return `native:${agentId}`
}

export function parseSaleAgentKey(key: string): { agentId?: number; agentSource?: 'native' | 'sync' | 'register'; agentName?: string } {
  if (!key) return {}
  const index = key.indexOf(':')
  const origin = key.slice(0, index)
  const rest = key.slice(index + 1)
  if (origin === 'register') return rest ? { agentSource: 'register', agentName: rest } : {}
  const agentId = Number(rest)
  if (!agentId) return {}
  return { agentId, agentSource: origin === 'sync' ? 'sync' : 'native' }
}

/** Only sales captured in the app can be reassigned (not FoxPro rows or register imports). */
export function canReassignSale(sale: Sale): boolean {
  return sale.origin !== 'sync' && !sale.rawStatus && !isRegisterSale(sale)
}
