import React from 'react'
import { renderToString } from 'react-dom/server'
import { createServer } from 'vite'
import { readFile } from 'node:fs/promises'

const smokeUserBase = {
  firstName: 'Smoke',
  lastName: 'User',
  mobileNo: '0000000000',
  email: 'smoke@example.com',
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function normalizeRenderedText(html) {
  return html
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function assertIncludesAll(text, label, terms) {
  const missing = terms.filter((term) => !text.includes(term))
  assert(missing.length === 0, `${label} is missing: ${missing.join(', ')}`)
}

function visibleRoutesForRole(sections, role) {
  return sections
    .filter((section) => !section.roles || section.roles.includes(role))
    .flatMap((section) => section.items)
    .filter((item) => !item.roles || item.roles.includes(role))
    .flatMap((item) => item.children ? item.children.filter((child) => !child.roles || child.roles.includes(role)) : [item])
    .map((item) => item.to)
}

function assertRouteVisible(routes, route, role) {
  assert(routes.includes(route), `${role} cannot see ${route} navigation`)
}

function assertRouteHidden(routes, route, role) {
  assert(!routes.includes(route), `${role} should not see ${route} navigation`)
}

async function assertRoleNavigation(sections) {
  const systemAdmin = sections.find((section) => section.id === 'system-admin')
  const development = systemAdmin?.items.find((item) => item.label === 'Development')
  const expectedTools = ['AI Agents', 'Workflows', 'Integrations', 'SQL Console', 'FoxPro Sync']
  assert(development?.children?.map((item) => item.label).join('|') === expectedTools.join('|'), 'Development must contain exactly the five technical tools in order')
  assert(!systemAdmin.items.some((item) => expectedTools.includes(item.label)), 'Technical tools must not also appear at the top level')
  assertIncludesAll(systemAdmin.items.map((item) => item.label).join('|'), 'System Admin operational links', ['Premium Rates', 'Operations Exports', 'Historical Registers'])
  assert(!systemAdmin.items.some((item) => item.label === 'Products' || item.label === 'Premium Updates'), 'Products and Premium Updates must be consolidated into Premium Rates')
  assert(sections.find((section) => section.id === 'workspace-home')?.items[0].to === '/admin/ask-registers', 'Ask Registers must remain first in Workspace Home')
  for (const role of ['ADMIN', 'QA_OFFICER', 'AGENT', 'AMBASSADOR']) {
    const routes = visibleRoutesForRole(sections, role)
    for (const item of development.children) {
      if (role === 'ADMIN') {
        assert(routes.filter((route) => route === item.to).length === 1, `Admin should have exactly one link to ${item.to}`)
      } else {
        assertRouteHidden(routes, item.to, role)
      }
    }
  }

  const marketingSection = sections.find((section) => section.id === 'marketing-agents')
  assert(marketingSection, 'Marketing navigation section is missing')
  assert(marketingSection.title === 'Marketing & Ambassador App', 'Marketing navigation title does not match process-map language')
  assert(marketingSection.roles?.includes('AMBASSADOR'), 'Marketing navigation is not visible to ambassadors')
  assert(marketingSection.roles?.includes('QA_OFFICER'), 'Marketing navigation context is not visible to QA officers')

  const engagementSection = sections.find((section) => section.id === 'sales-operations')
  assert(engagementSection?.title === 'Sales Operations Workflow', 'Sales operations workflow navigation is missing')

  const ambassadorRoutes = visibleRoutesForRole(sections, 'AMBASSADOR')
  assertRouteVisible(ambassadorRoutes, '/referrals', 'AMBASSADOR')
  assertRouteHidden(ambassadorRoutes, '/leads', 'AMBASSADOR')
  assertRouteHidden(ambassadorRoutes, '/admin/agents', 'AMBASSADOR')
  assertRouteHidden(ambassadorRoutes, '/admin/ambassador-backend', 'AMBASSADOR')

  const qaRoutes = visibleRoutesForRole(sections, 'QA_OFFICER')
  assertRouteVisible(qaRoutes, '/admin', 'QA_OFFICER')
  assert(qaRoutes.filter((route) => route === '/admin').length === 1, 'QA_OFFICER should see /admin once in navigation')
  assertRouteVisible(qaRoutes, '/admin/qa', 'QA_OFFICER')
  assertRouteVisible(qaRoutes, '/admin/daily-export', 'QA_OFFICER')
  assertRouteVisible(qaRoutes, '/admin/provider-feedback', 'QA_OFFICER')
  assertRouteVisible(qaRoutes, '/admin/master-records', 'QA_OFFICER')
  assertRouteVisible(qaRoutes, '/admin/analytics', 'QA_OFFICER')
  assertRouteVisible(qaRoutes, '/admin/documents', 'QA_OFFICER')
  assertRouteHidden(qaRoutes, '/referrals/history', 'QA_OFFICER')
  assertRouteHidden(qaRoutes, '/leads/history', 'QA_OFFICER')
  assertRouteHidden(qaRoutes, '/payments', 'QA_OFFICER')
  assertRouteHidden(qaRoutes, '/referrals', 'QA_OFFICER')
  assertRouteHidden(qaRoutes, '/leads', 'QA_OFFICER')
  assertRouteHidden(qaRoutes, '/admin/reports', 'QA_OFFICER')
  assertRouteHidden(qaRoutes, '/admin/sms', 'QA_OFFICER')

  const adminRoutes = visibleRoutesForRole(sections, 'ADMIN')
  assertRouteVisible(adminRoutes, '/admin', 'ADMIN')
  assertRouteVisible(adminRoutes, '/admin/premium-changes', 'ADMIN')
  assertRouteHidden(adminRoutes, '/admin/products', 'ADMIN')
  assertRouteVisible(adminRoutes, '/admin/agents', 'ADMIN')
  assertRouteVisible(adminRoutes, '/admin/ambassador-backend', 'ADMIN')
  assertRouteVisible(adminRoutes, '/admin/reports', 'ADMIN')
  assertRouteHidden(adminRoutes, '/admin/sms', 'ADMIN')
  assertRouteHidden(adminRoutes, '/referrals/history', 'ADMIN')
  assertRouteHidden(adminRoutes, '/leads/history', 'ADMIN')
  assertRouteHidden(adminRoutes, '/payments', 'ADMIN')
  assertRouteHidden(adminRoutes, '/referrals', 'ADMIN')
  assertRouteHidden(adminRoutes, '/leads', 'ADMIN')
  for (const role of ['QA_OFFICER', 'AGENT', 'AMBASSADOR']) {
    assertRouteHidden(visibleRoutesForRole(sections, role), '/admin/premium-changes', role)
  }
  for (const role of ['ADMIN', 'QA_OFFICER', 'AGENT']) {
    const routes = visibleRoutesForRole(sections, role)
    assertRouteVisible(routes, '/admin/sales?tab=dashboard', role)
    for (const tab of ['capture', 'pipeline']) {
      assertRouteHidden(routes, `/admin/sales?tab=${tab}`, role)
    }
  }
  for (const tab of ['dashboard', 'capture', 'pipeline']) {
    assertRouteHidden(ambassadorRoutes, `/admin/sales?tab=${tab}`, 'AMBASSADOR')
  }
}

async function assertSalesTabNavigation(vite) {
  const { getSalesTab, salesTabSearch, salesNavigationTarget, salesTabs } = await vite.ssrLoadModule('/src/lib/sales-navigation.ts')
  assert(salesTabs.length === 3, 'Sales must expose exactly three tabs')
  assert(getSalesTab('') === 'capture', 'Legacy sales links must open capture')
  assert(getSalesTab('?tab=invalid&leadId=42') === 'capture', 'Unknown tabs must default to capture')
  const original = new URLSearchParams('leadId=42&name=UI+Fixture&contact=0000000000')
  for (const tab of salesTabs) {
    const next = salesTabSearch(original, tab.value)
    assert(getSalesTab(next) === tab.value, 'Each tab must be directly addressable')
    assert(next.get('leadId') === '42' && next.get('name') === 'UI Fixture' && next.get('contact') === '0000000000', 'Tab changes must retain referral attribution')
    const target = salesNavigationTarget(`/admin/sales?tab=${tab.value}`, { pathname: '/admin/sales', search: `?${original}` })
    assert(target === `/admin/sales?${next}`, 'Sidebar and commands must preserve attribution')
  }
  assert(!original.has('tab'), 'Tab navigation must not mutate the current query')
  assert(salesNavigationTarget('/admin/qa', { pathname: '/admin/sales', search: `?${original}` }) === '/admin/qa', 'Sales context must not leak to unrelated routes')
}

async function assertDashboardContent(vite, setRole) {
  const { default: AdminDashboard } = await vite.ssrLoadModule('/src/pages/admin/AdminDashboard.tsx')
  const originalWarn = console.warn
  try {
    console.warn = () => {}
    setRole('QA_OFFICER')
    const text = normalizeRenderedText(renderToString(React.createElement(AdminDashboard)))
    assertIncludesAll(text, '/admin operations overview', [
      'LifeSaver operations workspace',
      'Operations Overview',
      'Native operational sales only',
    ])
  } finally {
    console.warn = originalWarn
  }
}

async function assertCallCentreControlContent(vite, setRole) {
  const { default: Agents } = await vite.ssrLoadModule('/src/pages/admin/Agents.tsx')
  setRole('ADMIN')
  const text = normalizeRenderedText(renderToString(React.createElement(Agents)))
  assertIncludesAll(text, '/admin/agents call centre control coverage', [
    'Call centre control page',
    'Add New Agents',
    'Active agents drop down list',
    'Assign Agents',
    'Select Campaigns',
    'Leads/Day',
    'Date Stamped',
  ])
}

async function assertSalesAgentContent(vite, setRole) {
  const { default: Sales } = await vite.ssrLoadModule('/src/pages/admin/Sales.tsx')
  const { setSmokeLocation } = await vite.ssrLoadModule('/scripts/smoke-router-dom.mjs')
  setSmokeLocation('/admin/sales')
  setRole('AGENT')
  const text = normalizeRenderedText(renderToString(React.createElement(Sales)))
  assertIncludesAll(text, '/admin/sales sales agent capture coverage', [
    'Sales Dashboard',
    'Sales Capture',
    'Sales Pipeline',
    'Product',
    'Collection method',
    'Client surname',
    'Client ID',
    'Client address',
    'Client Persal',
    'Client department',
    'Client first debit date',
    'Dependants',
    'Submit Sale',
  ])
  assert(!text.includes('117,279'), 'Capture must not show fabricated worksheet totals')
  setSmokeLocation('/admin')
}

async function assertQaMailboxContent(vite, setRole) {
  const { default: QualityAssurance } = await vite.ssrLoadModule('/src/pages/admin/QualityAssurance.tsx')
  setRole('QA_OFFICER')
  const text = normalizeRenderedText(renderToString(React.createElement(QualityAssurance)))
  assertIncludesAll(text, '/admin/qa mailbox coverage', [
    'QA MAILBOX',
    'Client ID',
    'Client Name',
    'Date Of Sale',
    'Sales Verification Agent',
    'SUBMIT',
    'REPAIR',
    'CANCEL',
    'If SUBMIT the sale is loaded for export @ midnight sales export to Netcash or Q-Link',
  ])
}

async function assertExportStatusContent(vite, setRole) {
  const { default: ExportStatus } = await vite.ssrLoadModule('/src/pages/admin/ExportStatus.tsx')
  setRole('QA_OFFICER')
  const daily = normalizeRenderedText(renderToString(React.createElement(ExportStatus, { view: 'daily-export' })))
  const feedback = normalizeRenderedText(renderToString(React.createElement(ExportStatus, { view: 'provider-feedback' })))
  const master = normalizeRenderedText(renderToString(React.createElement(ExportStatus, { view: 'master-records' })))
  for (const text of [daily, feedback, master]) {
    assertIncludesAll(text, 'Daily Activities tabs', ['Daily Activities', 'Daily Export', 'Provider Feedback', 'Master Records'])
  }
  for (const view of ['daily-export', 'provider-feedback', 'master-records', 'combined']) {
    const html = renderToString(React.createElement(ExportStatus, { view }))
    const navigation = html.match(/<nav aria-label="Daily Activities"[\s\S]*?<\/nav>/)?.[0]
    assert(navigation?.includes('bg-gray-100'), 'Daily Activities should use the shared tab rail')
    if (view === 'combined') {
      assert(!navigation.includes('aria-current'), 'Combined legacy page should not falsely select a child')
    } else {
      assert(navigation.includes(`href="/admin/${view}" aria-current="page"`), `${view} route tab should be active`)
    }
  }
}

async function assertSharedTabs(vite) {
  const { Tabs, TabsList, TabsTrigger, TabsContent, tabListClassName, tabTriggerClassName } = await vite.ssrLoadModule('/src/components/ui/tabs.tsx')
  assert(tabListClassName.includes('flex-wrap'), 'Tabs should wrap on small screens')
  assert(tabTriggerClassName(true).includes('bg-white'), 'Active tabs should match Operations Exports')
  for (const selected of ['first', 'second']) {
    const html = renderToString(React.createElement(Tabs, { value: selected },
      React.createElement(TabsList, { 'aria-label': 'Shared tab checks' },
        React.createElement(TabsTrigger, { value: 'first' }, 'First'),
        React.createElement(TabsTrigger, { value: 'second' }, 'Second'),
        React.createElement(TabsTrigger, { value: 'disabled', disabled: true }, 'Disabled')),
      React.createElement(TabsContent, { value: 'first' }, 'First panel content'),
      React.createElement(TabsContent, { value: 'second' }, 'Second panel content')))
    assert(html.includes('bg-gray-100'), 'Shared wrappers should apply styling by default')
    assert(html.includes('aria-selected="true"'), 'Selected tab should be accessible')
    assert(html.includes('disabled=""'), 'Disabled tabs should remain disabled')
    assert(html.includes(selected === 'first' ? 'First panel content' : 'Second panel content'), 'Selected panel should render')
    assert(!html.includes(selected === 'first' ? 'Second panel content' : 'First panel content'), 'Inactive panel content should remain unmounted')
  }
}

async function assertPremiumManagementContent(vite, setRole) {
  const { default: PremiumChanges } = await vite.ssrLoadModule('/src/pages/admin/PremiumChanges.tsx')
  const { setSmokeLocation } = await vite.ssrLoadModule('/scripts/smoke-router-dom.mjs')
  setRole('ADMIN')
  const cases = [
    { search: '', active: 'Product rates', panel: 'Product rate worksheet' },
    { search: '?tab=rates', active: 'Product rates', panel: 'Product rate worksheet' },
    { search: '?tab=products', active: 'Products', panel: 'Add Product' },
    { search: '?tab=letters', active: 'Customer letters', panel: 'Premium increase letters' },
    { search: '?tab=unknown', active: 'Product rates', panel: 'Product rate worksheet' },
  ]

  for (const { search, active, panel } of cases) {
    setSmokeLocation(`/admin/premium-changes${search}`)
    const html = renderToString(React.createElement(PremiumChanges))
    const text = normalizeRenderedText(html)
    const selectedTab = html.match(/<button\b[^>]*role="tab"[^>]*aria-selected="true"[^>]*>[\s\S]*?<\/button>/)?.[0]
    assertIncludesAll(text, `/admin/premium-changes${search || ' default'} tabs`, [
      'Product rates',
      'Products',
      'Customer letters',
      panel,
    ])
    assert(normalizeRenderedText(selectedTab || '').includes(active), `${search || 'Missing tab'} should activate ${active}`)

    if (active === 'Products') {
      assert((html.match(/<h1\b/g) || []).length === 1, 'Embedded Products must not render a nested Products h1')
      assert(!html.match(/<h1\b[^>]*>\s*Products\s*<\/h1>/), 'Embedded Products must suppress its standalone heading')
      assert(!text.includes('Product rate worksheet'), 'Products tab must not render the rates panel')
      assert(!text.includes('Premium increase letters'), 'Products tab must not render the letters panel')
    } else if (active === 'Product rates') {
      assert(!text.includes('Add Product'), 'Rates tab must not render the Products panel')
      assert(!text.includes('Premium increase letters'), 'Rates tab must not render the letters panel')
    } else {
      assert(!text.includes('Add Product'), 'Letters tab must not render the Products panel')
      assert(!text.includes('Product rate worksheet'), 'Letters tab must not render the rates panel')
    }
  }
  setSmokeLocation('/admin')
}

async function assertLegacyProductsRedirect() {
  const source = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const routeStart = source.indexOf('path="/admin/products"')
  const nextRoute = source.indexOf('<Route', routeStart + 1)
  const route = routeStart >= 0 ? source.slice(routeStart, nextRoute >= 0 ? nextRoute : undefined) : ''
  assert(/<ProtectedRoute\b[^>]*allowedRoles=\{\[\s*['"]ADMIN['"]\s*\]\}[^>]*>/.test(route), 'Legacy /admin/products redirect must remain admin-protected')
  assert(/<Navigate\b(?=[^>]*\bto=["']\/admin\/premium-changes\?tab=products["'])(?=[^>]*\breplace\b)[^>]*\/>/.test(route), 'Legacy /admin/products must redirect to the Products tab')
}

async function assertReportsContent(vite, setRole) {
  const { default: Reports } = await vite.ssrLoadModule('/src/pages/admin/Reports.tsx')
  setRole('ADMIN')
  const text = normalizeRenderedText(renderToString(React.createElement(Reports)))
  assertIncludesAll(text, '/admin/reports workbook worksheet coverage', [
    'Monthly Premium Page',
    'Monthly Premium',
    'Debit Order',
    'Banked Revenue',
    'Lost Revenue',
    'Persal',
    'Total Banked',
    'Total Lost',
    'Actual Revenue',
    'Lifesaver 24 Basic',
    'Lifesaver legal Basic',
    '105,129',
    '12,150',
    'Historical registers',
    'Global Book register summary',
    'Read-only archive scope',
    'Refresh archive',
    'Download Monthly Premium',
    'Download Global Book',
  ])
}

async function assertRenderedSidebar(vite, setRole) {
  const { default: Sidebar } = await vite.ssrLoadModule('/src/components/layout/Sidebar.tsx')
  const { setSmokeLocation } = await vite.ssrLoadModule('/scripts/smoke-router-dom.mjs')
  const renderRawSidebar = (props = {}) => renderToString(React.createElement(Sidebar, {
    collapsed: false, onToggle: () => {}, mobileOpen: false, onMobileClose: () => {}, ...props,
  }))
  const developmentGroup = (html) => html.match(/<details\b[^>]*>[\s\S]*?<\/details>/g)?.find((group) => group.includes('Development'))
  setRole('ADMIN')
  setSmokeLocation('/admin')
  const inactiveGroup = developmentGroup(renderRawSidebar())
  assert(inactiveGroup?.includes('<summary'), 'Development must use a keyboard-operable native disclosure')
  assert(!/^<details[^>]*\bopen/.test(inactiveGroup), 'Development should start collapsed outside its pages')
  for (const path of ['/admin/ai-agents', '/admin/workflows', '/admin/integrations', '/admin/sql', '/admin/sync', '/admin/workflows/42', '/admin/workflows/instances/42']) {
    setSmokeLocation(path)
    const activeGroup = developmentGroup(renderRawSidebar())
    const activePath = path.startsWith('/admin/workflows/') ? '/admin/workflows' : path
    assert(/^<details[^>]*\bopen/.test(activeGroup), `Development should open on ${path}`)
    assert(activeGroup.includes(`href="${activePath}" aria-current="page"`), `${activePath} must be marked active`)
    assert(renderRawSidebar().match(new RegExp(`href="${activePath}"`, 'g'))?.length === 1, `${activePath} should not be duplicated`)
  }
  const collapsedGroup = developmentGroup(renderRawSidebar({ collapsed: true }))
  assert(collapsedGroup?.includes('title="Development"'), 'Collapsed desktop navigation must expose the Development label')
  assert(!collapsedGroup.includes('href='), 'Collapsed desktop navigation must not expose hidden child links')
  const mobileAside = renderRawSidebar({ collapsed: true, mobileOpen: true }).match(/<aside id="mobile-navigation"[\s\S]*?<\/aside>/)?.[0]
  assertIncludesAll(developmentGroup(mobileAside) || '', 'Mobile Development menu', ['AI Agents', 'Workflows', 'Integrations', 'SQL Console', 'FoxPro Sync'])
  for (const role of ['QA_OFFICER', 'AGENT', 'AMBASSADOR']) {
    setRole(role)
    assert(!developmentGroup(renderRawSidebar()), `${role} must not see Development`)
  }

  setRole('ADMIN')
  for (const search of ['', '?tab=rates', '?tab=products', '?tab=letters']) {
    setSmokeLocation(`/admin/premium-changes${search}`)
    const html = renderRawSidebar()
    assert(html.includes('href="/admin/premium-changes" aria-current="page"'), `Premium Rates must be active for ${search || 'the default tab'}`)
    assert(html.includes('Premium Rates'), 'Admin sidebar must label the consolidated destination Premium Rates')
    assert(!html.includes('>Premium Updates<') && !html.includes('>Products<'), 'Admin sidebar must not retain obsolete Products or Premium Updates links')
  }
  for (const role of ['QA_OFFICER', 'AGENT', 'AMBASSADOR']) {
    setRole(role)
    setSmokeLocation('/admin/premium-changes?tab=products')
    assert(!renderRawSidebar().includes('Premium Rates'), `${role} must not see Premium Rates`)
  }

  for (const role of ['ADMIN', 'QA_OFFICER']) {
    setRole(role)
    setSmokeLocation('/admin')
    const html = renderRawSidebar()
    const group = html.match(/<details\b[^>]*>[\s\S]*?<\/details>/)?.[0]
    assert(group?.includes('Daily Activities'), `${role} should have a Daily Activities menu`)
    assert(!/^<details[^>]*\bopen/.test(group), 'Daily Activities should start collapsed outside its pages')
    for (const path of ['/admin/daily-export', '/admin/provider-feedback', '/admin/master-records']) {
      assert(group.includes(`href="${path}"`), `${path} should be inside Daily Activities`)
      setSmokeLocation(path)
      const activeHtml = renderRawSidebar()
      assert(/<details[^>]*\bopen/.test(activeHtml), 'Daily Activities should open on a child page')
      assert(activeHtml.includes(`href="${path}" aria-current="page"`), `${path} should be marked active`)
    }
    const mobileHtml = renderRawSidebar({ collapsed: true, mobileOpen: true })
    assert(mobileHtml.includes('Provider Feedback'), 'Mobile menu should show children even with desktop sidebar collapsed')
  }
  setRole('AGENT')
  assert(!renderRawSidebar().includes('Daily Activities'), 'Agents should not see Daily Activities')
  setRole('ADMIN')
  for (const collapsed of [false, true]) {
    const hiddenSidebar = renderRawSidebar({ desktopHidden: true, collapsed })
    const desktopAside = hiddenSidebar.match(/<aside id="desktop-navigation"[^>]*>/)?.[0]
    assert(desktopAside?.includes('hidden'), 'Hidden desktop sidebar should be display:none')
    assert(!desktopAside.includes('md:flex'), 'Hidden sidebar must not consume desktop width')
    assert(renderRawSidebar({ desktopHidden: false, collapsed }).includes('md:flex'), 'Sidebar should be restorable in either width mode')
    assert(renderRawSidebar({ desktopHidden: true, collapsed, mobileOpen: true }).includes('id="mobile-navigation"'), 'Hiding desktop navigation must not disable the mobile menu')
  }
  const { default: Header } = await vite.ssrLoadModule('/src/components/layout/Header.tsx')
  setRole('ADMIN')
  for (const tab of ['rates', 'products', 'letters']) {
    setSmokeLocation(`/admin/premium-changes?tab=${tab}`)
    const text = normalizeRenderedText(renderToString(React.createElement(Header, {
      sidebarHidden: false, mobileOpen: false, onDesktopMenuToggle() {}, onMobileMenuToggle() {}, onCommandPaletteOpen() {},
    })))
    assert(text.includes('Premium Rates'), `Header must use the Premium Rates label on the ${tab} tab`)
  }
  for (const sidebarHidden of [false, true]) {
    const html = renderToString(React.createElement(Header, {
      sidebarHidden, mobileOpen: false, onDesktopMenuToggle() {}, onMobileMenuToggle() {}, onCommandPaletteOpen() {},
    }))
    const label = sidebarHidden ? 'Show navigation menu' : 'Hide navigation menu'
    assert(html.includes(`aria-label="${label}"`), 'Desktop hamburger should describe the available action')
    assert(html.includes(`aria-expanded="${!sidebarHidden}" aria-controls="desktop-navigation"`), 'Desktop hamburger should expose menu state')
    assert(html.includes('aria-controls="mobile-navigation"'), 'Mobile hamburger should retain its independent drawer')
  }
  setSmokeLocation('/admin')
  const renderSidebar = (role) => {
    setRole(role)
    return normalizeRenderedText(renderToString(
      React.createElement(Sidebar, {
        collapsed: false,
        onToggle: () => {},
        mobileOpen: false,
        onMobileClose: () => {},
      }),
    ))
  }

  const ambassadorSidebar = renderSidebar('AMBASSADOR')
  assert(!ambassadorSidebar.includes('Submit Referrals'), 'AMBASSADOR sidebar should retain hidden marketing links')
  assert(!ambassadorSidebar.includes('Submit Lead'), 'AMBASSADOR sidebar should retain hidden marketing links')
  assert(!ambassadorSidebar.includes('Agent Management'), 'AMBASSADOR sidebar should not render Agent Management')
  assert(!ambassadorSidebar.includes('Ambassador Backend'), 'AMBASSADOR sidebar should not render Ambassador Backend')

  const qaSidebar = renderSidebar('QA_OFFICER')
  assertIncludesAll(qaSidebar, 'QA_OFFICER sidebar', ['Sales Dashboard', 'QA Validation', 'Daily Export', 'Provider Feedback', 'Master Records', 'Pipeline Analytics', 'Document Delivery'])
  assert(!qaSidebar.includes('Bank Repair Queue'), 'QA_OFFICER sidebar should not render Bank Repair Queue')
  assert(!qaSidebar.includes('Submit Referrals'), 'QA_OFFICER sidebar should not render Submit Referrals')
  assert(!qaSidebar.includes('Submit Lead'), 'QA_OFFICER sidebar should not render Submit Lead')
  assert(!qaSidebar.includes('Operations Exports'), 'QA_OFFICER sidebar should not render Operations Exports')
  assert(!qaSidebar.includes('SMS Center'), 'QA_OFFICER sidebar should not render SMS Center')

  const adminSidebar = renderSidebar('ADMIN')
  assertIncludesAll(adminSidebar, 'ADMIN sidebar', ['Operations Overview', 'Sales Dashboard', 'QA Validation', 'Daily Export', 'Provider Feedback', 'Master Records', 'Pipeline Analytics'])
  assert(!adminSidebar.includes('SMS Center'), 'ADMIN sidebar should not render SMS Center')
  assert(!adminSidebar.includes('Bank Repair Queue'), 'ADMIN sidebar should not render Bank Repair Queue')
  assert(!adminSidebar.includes('Submit Referrals'), 'ADMIN sidebar should not render Submit Referrals')
  assert(!adminSidebar.includes('Submit Lead'), 'ADMIN sidebar should not render Submit Lead')
  for (const role of ['ADMIN', 'QA_OFFICER', 'AGENT']) {
    const sidebar = renderSidebar(role)
    assert(sidebar.includes('Sales Dashboard'), `${role} sidebar should retain Sales Dashboard`)
    assert(!sidebar.includes('Sales Capture'), `${role} sidebar should not render Sales Capture`)
    assert(!sidebar.includes('Sales Pipeline'), `${role} sidebar should not render Sales Pipeline`)
  }
}

async function main() {
  const vite = await createServer({
    appType: 'custom',
    logLevel: 'silent',
    server: { middlewareMode: true },
    resolve: {
      alias: [
        {
          find: 'react-router-dom',
          replacement: new URL('./smoke-router-dom.mjs', import.meta.url).pathname,
        },
        {
          find: '@/context/AuthContext',
          replacement: new URL('./smoke-auth-context.mjs', import.meta.url).pathname,
        },
      ],
    },
  })
  try {
    const [{ sections }, authModule] = await Promise.all([
      vite.ssrLoadModule('/src/components/layout/navConfig.ts'),
      vite.ssrLoadModule('/scripts/smoke-auth-context.mjs'),
    ])
    const setRole = (role) => authModule.setSmokeUser({ ...smokeUserBase, role })
    await assertRoleNavigation(sections)
    await assertLegacyProductsRedirect()
    await assertSharedTabs(vite)
    await assertSalesTabNavigation(vite)
    await assertDashboardContent(vite, setRole)
    await assertSalesAgentContent(vite, setRole)
    await assertQaMailboxContent(vite, setRole)
    await assertExportStatusContent(vite, setRole)
    await assertPremiumManagementContent(vite, setRole)
    await assertRenderedSidebar(vite, setRole)
    console.log('Admin UI smoke checks passed')
  } finally {
    await vite.close()
  }
}

main().catch((error) => {
  console.error(error.stack || error.message)
  process.exit(1)
})