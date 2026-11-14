// Fixture-only regression checks. Every API request is intercepted; no real writes or letters.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH })
try {
  const context = await browser.newContext({ baseURL: process.env.PREVIEW_URL ?? 'http://localhost:5000' })
  await context.addInitScript(() => localStorage.setItem('ambassador_token', 'fixture-token'))
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const product = { id: 24, name: 'Fixture Product', type: 'LEGAL', active: true,
    premiumAmount: 259, premiumTiers: [{ id: 2401, productId: 24, tierName: 'Fixture Tier',
      premiumAmount: 259, coverAmount: 50000, active: true }] }
  let readMode = 'failure', writeMode = 'failure', writes = 0, releaseRead, releaseWrite
  const unexpectedWrites = []
  await page.route('**/api/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname.replace('/api', '')
    const reply = (data, status = 200) => route.fulfill({
      status, contentType: 'application/json', body: JSON.stringify(status < 400
        ? { success: true, data } : { success: false, error: data }),
    })
    if (path === '/auth/me') return reply({ id: 1, firstName: 'Fixture', lastName: 'Admin', role: 'ADMIN' })
    if (path === '/products' && req.method() === 'GET') {
      if (readMode === 'pending') await new Promise(resolve => { releaseRead = resolve })
      if (readMode === 'failure') return reply('Catalogue service unavailable.', 503)
      return reply({ products: readMode === 'empty' ? [] : [product],
        pagination: { page: 1, limit: 20, total: readMode === 'empty' ? 0 : 1, totalPages: 1 } })
    }
    if (path === '/products/tiers/2401' && req.method() === 'PUT') {
      writes++
      assert.deepEqual(req.postDataJSON(), { premiumAmount: 300 })
      if (writeMode === 'pending') await new Promise(resolve => { releaseWrite = resolve })
      if (writeMode === 'network') return route.abort('failed')
      if (writeMode !== 'success') return reply('You do not have permission to update this tier.', 403)
      product.premiumTiers[0].premiumAmount = 300
      return reply(product.premiumTiers[0])
    }
    if (!['GET', 'HEAD'].includes(req.method())) unexpectedWrites.push(`${req.method()} ${path}`)
    return reply({}, 404)
  })
  await page.goto('/admin/premium-changes?tab=products')
  await page.getByText('Could not load products', { exact: true }).waitFor()
  assert.equal(await page.getByText(/No products found/).count(), 0)
  readMode = 'pending'
  await page.getByRole('button', { name: 'Retry loading products' }).click()
  await page.getByText('Loading products…', { exact: true }).waitFor()
  readMode = 'empty'
  releaseRead()
  await page.getByText(/No products found. Add a product/).waitFor()
  readMode = 'success'
  await page.getByRole('button', { name: 'Refresh products' }).click()
  await page.getByRole('heading', { name: 'Fixture Product' }).waitFor()
  await page.getByRole('button', { name: 'View tiers' }).click()
  await page.getByRole('button', { name: 'Adjust', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const amount = dialog.getByRole('spinbutton', { name: 'New Premium Amount (R)' })
  await amount.fill('300')
  writeMode = 'pending'
  await dialog.getByRole('button', { name: 'Save Catalogue Rate' }).click()
  await page.waitForFunction(() => document.querySelector('button[type="submit"]')?.disabled)
  assert.equal(await amount.isDisabled(), true)
  assert.equal(await dialog.getByRole('button', { name: 'Cancel', exact: true }).isDisabled(), true)
  // Bypass the disabled button to exercise the synchronous handler guard as well.
  await dialog.locator('form').evaluate(form => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  await page.keyboard.press('Escape')
  assert.equal(await dialog.isVisible(), true)
  await page.waitForTimeout(100)
  assert.equal(writes, 1)
  writeMode = 'failure'
  releaseWrite()
  await dialog.getByRole('alert').filter({ hasText: 'You do not have permission' }).waitFor()
  assert.equal(await amount.inputValue(), '300')
  assert.equal(await amount.isDisabled(), false)
  writeMode = 'network'
  await dialog.getByRole('button', { name: 'Save Catalogue Rate' }).click()
  await dialog.getByRole('alert').filter({ hasText: 'Check your connection' }).waitFor()
  assert.equal(await amount.inputValue(), '300')
  // A successful write followed by a failed refresh must not invite a duplicate save.
  writeMode = 'success'
  readMode = 'failure'
  await dialog.getByRole('button', { name: 'Save Catalogue Rate' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByText('Could not load products', { exact: true }).waitFor()
  readMode = 'success'
  await page.getByRole('button', { name: 'Retry loading products' }).click()
  await page.getByText('R300', { exact: true }).first().waitFor()
  assert.equal(writes, 3)
  assert.deepEqual(unexpectedWrites, [])
  console.log('PASS: failed read, pending/empty/retry, failed adjustment, retained input, duplicate guard, network failure, save/refresh separation; fixtures only')
} finally {
  await browser.close()
}
