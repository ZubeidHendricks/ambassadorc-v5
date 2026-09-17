import assert from 'node:assert/strict'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { createServer } from 'vite'

const hiddenLabels = ['Marketing & Ambassador App', 'Agent Management', 'Ambassador Backend', 'All Leads', 'Lead Pipeline', 'Lead Dialler (Admin)', 'Bank Repair Queue']
const hiddenRoutes = ['/admin/agents', '/admin/ambassador-backend', '/admin/leads', '/admin/lead-pipeline', '/admin/dialler', '/admin/my-repairs']
const vite = await createServer({
  appType: 'custom', logLevel: 'silent', server: { middlewareMode: true },
  resolve: { alias: [
    { find: 'react-router-dom', replacement: new URL('./smoke-router-dom.mjs', import.meta.url).pathname },
    { find: '@/context/AuthContext', replacement: new URL('./smoke-auth-context.mjs', import.meta.url).pathname },
  ] },
})
try {
  const [auth, { default: Sidebar }, { default: Dashboard }, { default: Palette }] = await Promise.all([
    vite.ssrLoadModule('/scripts/smoke-auth-context.mjs'),
    vite.ssrLoadModule('/src/components/layout/Sidebar.tsx'),
    vite.ssrLoadModule('/src/pages/admin/AdminDashboard.tsx'),
    vite.ssrLoadModule('/src/components/CommandPalette.tsx'),
  ])
  function check(html) {
    const text = html.replaceAll('&amp;', '&')
    for (const label of hiddenLabels) assert(!text.includes(label), `Hidden label rendered: ${label}`)
    for (const route of hiddenRoutes) assert(!html.includes(`href="${route}"`), `Hidden shortcut rendered: ${route}`)
  }
  for (const role of ['ADMIN', 'QA_OFFICER', 'AGENT', 'AMBASSADOR']) {
    auth.setSmokeUser({ role, firstName: 'Synthetic', lastName: 'User' })
    for (const collapsed of [false, true]) {
      check(renderToString(React.createElement(Sidebar, { collapsed, onToggle() {}, mobileOpen: true, onMobileClose() {} })))
    }
  }
  auth.setSmokeUser({ role: 'ADMIN', firstName: 'Synthetic', lastName: 'User' })
  const dashboard = renderToString(React.createElement(Dashboard))
  check(dashboard)
  assert(dashboard.includes('Sales Capture') && dashboard.includes('Client Communications'))
  check(renderToString(React.createElement(Palette, { open: true, onClose() {} })))
  console.log('PASS: requested navigation hidden across roles, desktop/mobile/collapsed sidebar, dashboard and command palette; other operations remain visible.')
} finally {
  await vite.close()
}