// Run against the dev preview with fake-admin/API fixtures.
// No real auth or API calls are made.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const baseURL = process.env.PREVIEW_URL ?? 'http://localhost:5000'
const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } })
await context.addInitScript(() => localStorage.setItem('ambassador_token', 'fake-admin-token'))
const page = await context.newPage()
const product = { id: 24, name: 'Lifesaver 24 Basic', type: 'Legal', active: true,
  premiumAmount: 259, premiumTiers: [{ id: 2401, productId: 24, tierName: 'Basic Tier',
    premiumAmount: 259, coverAmount: 50000, active: true }], createdAt: '2024-01-01' }
await page.route('**/api/**', async route => {
  const req = route.request(), path = new URL(req.url()).pathname.replace('/api', '')
  const body = (data, status = 200) => route.fulfill({ status, contentType: 'application/json',
    body: JSON.stringify({ success: status < 400, data }) })
  if (path === '/auth/me') return body({ id: 1, firstName: 'Fixture', lastName: 'Admin', role: 'ADMIN' })
  if (path === '/products' && req.method() === 'GET') return body({ products: [product],
    pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } })
  if (path === '/policies/premium-changes' && req.method() === 'GET')
    return body({ premiumChanges: [], pagination: { page: 1, limit: 20, total: 0, totalPages: 1 } })
  return body({}, 404)
})
await page.goto('/admin/premium-changes?tab=products')
await page.getByRole('tab', { name: /Customer letters/ }).click()
assert.match(page.url(), /tab=letters$/)
await page.goBack()
await page.waitForTimeout(250)
assert.match(page.url(), /tab=products$/)
assert.equal(await page.getByRole('tab', { name: 'Products' }).getAttribute('aria-selected'), 'true')
await page.goForward()
await page.waitForTimeout(250)
assert.match(page.url(), /tab=letters$/)
assert.equal(await page.getByRole('tab', { name: /Customer letters/ }).getAttribute('aria-selected'), 'true')
console.log('PASS: Products -> letters -> Back Products -> Forward letters')
await browser.close()