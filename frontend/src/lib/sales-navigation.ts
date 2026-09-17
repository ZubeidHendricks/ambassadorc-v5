export const salesTabs = [
  { value: 'dashboard', label: 'Sales Dashboard' },
  { value: 'capture', label: 'Sales Capture' },
  { value: 'pipeline', label: 'Sales Pipeline' },
] as const

export type SalesTab = typeof salesTabs[number]['value']

export function getSalesTab(search: string | URLSearchParams): SalesTab {
  const requested = new URLSearchParams(search).get('tab')
  return salesTabs.find(tab => tab.value === requested)?.value ?? 'capture'
}

export function salesTabSearch(search: string | URLSearchParams, tab: SalesTab): URLSearchParams {
  const next = new URLSearchParams(search)
  next.set('tab', tab)
  return next
}

/** Keep referral attribution and draft context when navigating within Sales. */
export function salesNavigationTarget(target: string, location: { pathname: string; search: string }): string {
  const [pathname, search = ''] = target.split('?')
  if (pathname !== '/admin/sales' || location.pathname !== pathname) return target
  return `${pathname}?${salesTabSearch(location.search, getSalesTab(search))}`
}