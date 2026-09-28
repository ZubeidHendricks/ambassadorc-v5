import assert from 'node:assert/strict'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { createServer } from 'vite'

const vite = await createServer({
  appType: 'custom', logLevel: 'silent', server: { middlewareMode: true },
  resolve: { alias: [
    { find: 'react-router-dom', replacement: new URL('./smoke-router-dom.mjs', import.meta.url).pathname },
    { find: '@/context/AuthContext', replacement: new URL('./smoke-auth-context.mjs', import.meta.url).pathname },
  ] },
})
try {
  const { setSmokeLocation } = await vite.ssrLoadModule('/scripts/smoke-router-dom.mjs')
  const { setSmokeUser } = await vite.ssrLoadModule('/scripts/smoke-auth-context.mjs')
  setSmokeUser({ role: 'ADMIN', firstName: 'Smoke', lastName: 'Admin' })
  const { default: Reports } = await vite.ssrLoadModule('/src/pages/admin/Reports.tsx')
  const cases = [
    ['', 'Export Status'],
    ['?tab=export-status', 'Export Status'],
    ['?tab=monthly-premium', 'Monthly Premium'],
    ['?tab=global-book', 'Global Book'],
    ['?tab=activation-ledger', 'Activation Ledger'],
    ['#monthly-premium-preview', 'Monthly Premium'],
    ['#global-book-preview', 'Global Book'],
    ['?tab=invalid', 'Export Status'],
    ['?tab=export-status#global-book-preview', 'Export Status'],
  ]
  for (const [suffix, selected] of cases) {
    setSmokeLocation(`/admin/reports${suffix}`)
    const html = renderToString(React.createElement(Reports))
    assert.equal((html.match(/role="tab"/g) ?? []).length, 4)
    assert.equal((html.match(/aria-selected="true"/g) ?? []).length, 1)
    assert.equal((html.match(/id="operations-report-month"/g) ?? []).length, 1)
    assert.equal((html.match(/id="operations-report-year"/g) ?? []).length, 1)
    for (const label of ['Export Status', 'Global Book', 'Activation Ledger']) {
      assert.equal(html.includes(`Download ${label}`), selected === label, `${suffix}: wrong download visible for ${label}`)
    }
    assert.equal(html.includes('Loading monthly premium source data'), selected === 'Monthly Premium', `${suffix}: monthly preview must load only on its active tab`)
    assert.equal(html.includes('id="monthly-premium-preview"'), selected === 'Monthly Premium')
    assert.equal(html.includes('id="global-book-preview"'), selected === 'Global Book')
  }
  const { default: Sidebar } = await vite.ssrLoadModule('/src/components/layout/Sidebar.tsx')
  for (const role of ['ADMIN', 'QA_OFFICER', 'AGENT']) {
    setSmokeUser({ role, firstName: 'Smoke', lastName: 'User' })
    for (const selected of ['dashboard', 'capture', 'pipeline']) {
      setSmokeLocation(`/admin/sales?tab=${selected}`)
      const html = renderToString(React.createElement(Sidebar, {
        collapsed: false, onToggle() {}, mobileOpen: false, onMobileClose() {},
      }))
      for (const tab of ['dashboard', 'capture', 'pipeline']) {
        const activeLinks = [...html.matchAll(new RegExp(`href="/admin/sales\\?tab=${tab}" aria-current="page"`, 'g'))]
        assert.equal(activeLinks.length, tab === selected ? 1 : 0, `${role}: ${tab} active selection on ${selected}`)
      }
    }
  }
  console.log('PASS: four accessible export tabs, isolated panels/downloads, shared filters, URL selection, legacy links and invalid-tab fallback.')
} finally {
  await vite.close()
}