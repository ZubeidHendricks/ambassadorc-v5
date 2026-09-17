import assert from 'node:assert/strict'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { createServer } from 'vite'

const vite = await createServer({
  appType: 'custom', logLevel: 'silent', server: { middlewareMode: true },
  resolve: { alias: [{ find: 'react-router-dom', replacement: new URL('./smoke-router-dom.mjs', import.meta.url).pathname }] },
})
try {
  const { setSmokeLocation } = await vite.ssrLoadModule('/scripts/smoke-router-dom.mjs')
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
    for (const label of ['Export Status', 'Monthly Premium', 'Global Book', 'Activation Ledger']) {
      assert.equal(html.includes(`Download ${label}`), selected === label, `${suffix}: wrong download visible for ${label}`)
    }
    assert.equal(html.includes('id="monthly-premium-preview"'), selected === 'Monthly Premium')
    assert.equal(html.includes('id="global-book-preview"'), selected === 'Global Book')
  }
  console.log('PASS: four accessible export tabs, isolated panels/downloads, shared filters, URL selection, legacy links and invalid-tab fallback.')
} finally {
  await vite.close()
}