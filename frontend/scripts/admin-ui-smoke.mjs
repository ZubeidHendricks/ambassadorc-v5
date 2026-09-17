import React from 'react'
import { renderToString } from 'react-dom/server'
import { createServer } from 'vite'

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
    .map((item) => item.to)
}

function assertRouteVisible(routes, route, role) {
  assert(routes.includes(route), `${role} cannot see ${route} navigation`)
}

function assertRouteHidden(routes, route, role) {
  assert(!routes.includes(route), `${role} should not see ${route} navigation`)
}

async function assertRoleNavigation(sections) {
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
  assertRouteVisible(adminRoutes, '/admin/agents', 'ADMIN')
  assertRouteVisible(adminRoutes, '/admin/ambassador-backend', 'ADMIN')
  assertRouteVisible(adminRoutes, '/admin/reports', 'ADMIN')
  assertRouteVisible(adminRoutes, '/admin/sms', 'ADMIN')
  assertRouteHidden(adminRoutes, '/referrals/history', 'ADMIN')
  assertRouteHidden(adminRoutes, '/leads/history', 'ADMIN')
  assertRouteHidden(adminRoutes, '/payments', 'ADMIN')
  assertRouteHidden(adminRoutes, '/referrals', 'ADMIN')
  assertRouteHidden(adminRoutes, '/leads', 'ADMIN')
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
  setRole('AGENT')
  const text = normalizeRenderedText(renderToString(React.createElement(Sales)))
  assertIncludesAll(text, '/admin/sales sales agent capture coverage', [
    'Sales Dashboard',
    'Product spread',
    'Active Agents',
    'Click link & see Product spread',
    'Lifesaver 24 Basic',
    'Lifesaver 24 Plus',
    'Lifesaver legal Basic',
    'Lifesaver legal Plus',
    'Agent 1',
    '117,279',
    'Sales agents page',
    'Client Surname',
    'Client ID',
    'Client Address',
    'Client Persal',
    'Client Department',
    'Client First Debit Date',
    'Dependants',
    'Submit Sale',
    'Validate ID',
    'Validate only 10 digits in Mobile Number',
    'If possible Spelling Validation',
    'Next page displays all details for Validation Agent',
    'Edit',
    'Validation Agent Name:',
    'Submit Validation',
    'Sale gets a T status and lies in the QA Bay for second check',
  ])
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
  assertIncludesAll(daily, '/admin/daily-export workflow coverage', ['Daily Export', 'Daily export', 'Provider feedback', 'Master records'])
  assertIncludesAll(feedback, '/admin/provider-feedback workflow coverage', ['Provider Feedback', 'Daily export', 'Master records'])
  assertIncludesAll(master, '/admin/master-records workflow coverage', ['Master Records', 'Daily export', 'Provider feedback'])
}

async function assertPremiumIncreaseContent(vite, setRole) {
  const { default: PremiumChanges } = await vite.ssrLoadModule('/src/pages/admin/PremiumChanges.tsx')
  setRole('ADMIN')
  const text = normalizeRenderedText(renderToString(React.createElement(PremiumChanges)))
  assertIncludesAll(text, '/admin/premium-changes worksheet coverage', [
    'NICOLE CAN MANAGE "FOXBILL" PREMIUM INCREASES FROM HERE',
    'UPDATE PRODUCT PREMIUM',
    'Lifesaver 24 Basic',
    'Lifesaver 24 Plus',
    'Lifesaver legal Basic',
    'Lifesaver legal Plus',
    'Change Premium',
    'Effective Date',
    'UPDATE',
  ])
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
    'Global Book Page',
    'Persal Monthly Summary',
    'Jan-26',
    'Dec-26',
    'QREC',
    'Recurring Premium',
    'Q-Link Total',
    'Q-Link Big',
    'Netcash',
    'Total Book & Premiums',
    'Average Premiums',
    'Download Monthly Premium',
    'Download Global Book',
  ])
}

async function assertRenderedSidebar(vite, setRole) {
  const { default: Sidebar } = await vite.ssrLoadModule('/src/components/layout/Sidebar.tsx')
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
  assertIncludesAll(qaSidebar, 'QA_OFFICER sidebar', ['QA Validation', 'Daily Export', 'Provider Feedback', 'Master Records', 'Pipeline Analytics', 'Document Delivery'])
  assert(!qaSidebar.includes('Bank Repair Queue'), 'QA_OFFICER sidebar should not render Bank Repair Queue')
  assert(!qaSidebar.includes('Submit Referrals'), 'QA_OFFICER sidebar should not render Submit Referrals')
  assert(!qaSidebar.includes('Submit Lead'), 'QA_OFFICER sidebar should not render Submit Lead')
  assert(!qaSidebar.includes('Operations Exports'), 'QA_OFFICER sidebar should not render Operations Exports')
  assert(!qaSidebar.includes('SMS Center'), 'QA_OFFICER sidebar should not render SMS Center')

  const adminSidebar = renderSidebar('ADMIN')
  assertIncludesAll(adminSidebar, 'ADMIN sidebar', ['Operations Overview', 'Sales Capture', 'QA Validation', 'Daily Export', 'Provider Feedback', 'Master Records', 'Pipeline Analytics', 'SMS Center'])
  assert(!adminSidebar.includes('Bank Repair Queue'), 'ADMIN sidebar should not render Bank Repair Queue')
  assert(!adminSidebar.includes('Submit Referrals'), 'ADMIN sidebar should not render Submit Referrals')
  assert(!adminSidebar.includes('Submit Lead'), 'ADMIN sidebar should not render Submit Lead')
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
    await assertDashboardContent(vite, setRole)
    await assertSalesAgentContent(vite, setRole)
    await assertQaMailboxContent(vite, setRole)
    await assertExportStatusContent(vite, setRole)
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