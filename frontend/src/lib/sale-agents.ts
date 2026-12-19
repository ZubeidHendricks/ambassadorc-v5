import type { Sale } from './api'

// App agent ids (ambassadors) and FoxPro SalesAgentIds are separate numbering
// schemes, so agents are keyed by origin + id, e.g. "native:12" or "sync:340".
export function saleAgentKey(sale: Pick<Sale, 'origin' | 'agentId'>): string {
  return `${sale.origin ?? 'native'}:${sale.agentId ?? 0}`
}

export function nativeAgentKey(agentId: number): string {
  return `native:${agentId}`
}

export function parseSaleAgentKey(key: string): { agentId?: number; agentSource?: 'native' | 'sync' } {
  if (!key) return {}
  const [origin, id] = key.split(':')
  const agentId = Number(id)
  if (!agentId) return {}
  return { agentId, agentSource: origin === 'sync' ? 'sync' : 'native' }
}

/** Only sales captured in the app can be reassigned (not FoxPro rows or register imports). */
export function canReassignSale(sale: Sale): boolean {
  return sale.origin !== 'sync' && !sale.rawStatus && !sale.source?.startsWith('HISTORICAL_REGISTER:')
}
