import { test, expect, type Page } from '@playwright/test'

const routes = [
  '/dashboard', '/referrals', '/referrals/history', '/leads', '/leads/history',
  '/profile', '/leaderboard', '/payments', '/admin/clients', '/admin/sales',
  '/admin/commissions', '/admin/qa', '/admin', '/admin/products',
  '/admin/premium-changes', '/admin/policies', '/admin/agents', '/admin/ai-agents',
  '/admin/workflows', '/admin/documents', '/admin/sms', '/admin/integrations',
  '/admin/sql', '/admin/sync', '/admin/reports', '/admin/export-status',
  '/admin/daily-export', '/admin/provider-feedback', '/admin/master-records',
  '/admin/analytics', '/admin/ambassador-backend', '/admin/dialler',
  '/admin/agent-diallist', '/admin/my-repairs', '/admin/leads',
  '/admin/lead-pipeline', '/admin/master-registers', '/admin/ask-registers',
]

let token: string

test.beforeAll(async ({ request }) => {
  const response = await request.post('/api/auth/login', {
    data: {
      mobileNo: process.env.SMOKE_ADMIN_MOBILE || '0800000000',
      password: process.env.SMOKE_ADMIN_PASSWORD || 'Admin@2024',
    },
  })
  expect(response.ok(), 'The audit requires an existing admin account').toBeTruthy()
  token = (await response.json()).data.token
  expect(token).toBeTruthy()
})

test.beforeEach(async ({ page }) => {
  await page.addInitScript(value => localStorage.setItem('ambassador_token', value), token)
  await page.route('**/api/**', route => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(route.request().method())) return route.continue()
    throw new Error(`Read-only audit blocked ${route.request().method()} ${new URL(route.request().url()).pathname}`)
  })
})

async function expectContainedLayout(page: Page) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector('main')!
    return {
      document: document.documentElement.scrollWidth - window.innerWidth,
      main: main.scrollWidth - main.clientWidth,
    }
  })
  expect(overflow.document, 'Only tables/boards, not the document, should scroll sideways').toBeLessThanOrEqual(1)
  expect(overflow.main, 'Content should fit the main viewport').toBeLessThanOrEqual(1)
}

async function expectTableSeparators(page: Page) {
  const missing = await page.locator('thead > tr > :is(th, td), tbody > tr:not(:last-child) > :is(th, td)').evaluateAll(cells => {
    const probe = document.createElement('span')
    document.body.append(probe)
    probe.style.color = 'var(--color-gray-300)'
    const expectedColor = getComputedStyle(probe).color
    probe.style.color = 'var(--color-gray-200)'
    const headerColor = getComputedStyle(probe).color
    probe.remove()
    return cells.filter(cell => {
      const style = getComputedStyle(cell)
      const allowedColors = cell.closest('thead') ? [expectedColor, headerColor] : [expectedColor]
      return parseFloat(style.borderBottomWidth) < 1 || style.borderBottomStyle !== 'solid' || !allowedColors.includes(style.borderBottomColor)
    }).map(cell => `${cell.tagName} in ${cell.closest('table')?.className}`)
  })
  expect(missing, 'Table headers and adjacent data rows need visible, consistent dividers').toEqual([])
}

for (const route of routes) {
  test(`read-only route audit: ${route}`, async ({ page }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('response', response => {
      if (response.url().includes('/api/') && response.status() >= 400) {
        errors.push(`${response.status()} ${new URL(response.url()).pathname}`)
      }
    })
    await page.goto(route, { waitUntil: 'networkidle' })
    await expect(page.locator('header.win11-mica h1')).toBeVisible()
    await expect(page.locator('main')).toContainText(/\S/)
    const redirects: Record<string, string> = {
      '/leads': '/referrals', '/leads/history': '/referrals/history',
      '/admin/commissions': '/admin/ambassador-backend',
    }
    expect(new URL(page.url()).pathname).toBe(redirects[route] || route)
    await expectContainedLayout(page)
    await expectTableSeparators(page)
    expect(errors).toEqual([])
    if (['/admin/agents', '/admin/sales', '/admin/master-registers', '/admin/reports'].includes(route)) {
      await testInfo.attach('page-screenshot', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
    }
  })
}

async function fixtureClients(page: Page) {
  const clients = Array.from({ length: 25 }, (_, i) => ({
    id: i + 1,
    firstName: `Client ${String(i + 1).padStart(2, '0')}`,
    lastName: 'UI Fixture',
    idNumber: `fixture-${i + 1}`,
    phone: '0000000000',
    province: 'GAUTENG',
    policyCount: i,
    createdAt: '2026-01-01T00:00:00.000Z',
  }))
  await page.route('**/api/clients?**', async route => {
    const params = new URL(route.request().url()).searchParams
    const pageNumber = Number(params.get('page') || 1)
    const limit = Number(params.get('limit') || 20)
    const search = (params.get('search') || '').toLowerCase()
    const filtered = clients.filter(client => client.firstName.toLowerCase().includes(search))
    await route.fulfill({ json: { success: true, data: {
      clients: filtered.slice((pageNumber - 1) * limit, pageNumber * limit),
      pagination: { page: pageNumber, limit, total: filtered.length, totalPages: Math.max(1, Math.ceil(filtered.length / limit)) },
    } } })
  })
  await page.goto('/admin/clients', { waitUntil: 'networkidle' })
  await expect(page.locator('tbody tr')).toHaveCount(20)
}

test('operations export tabs contain wide tables in keyboard-accessible scrollers', async ({ page }) => {
  await page.goto('/admin/reports', { waitUntil: 'networkidle' })
  for (const [tab, count] of [['Monthly Premium', 1], ['Global Book', 3]] as const) {
    await page.getByRole('tab', { name: tab, exact: true }).click()
    await expectContainedLayout(page)
    await expectTableSeparators(page)
    const regions = page.getByRole('region', { name: /table$/ })
    await expect(regions).toHaveCount(count)
    for (const region of await regions.all()) {
      await expect(region).toHaveAttribute('tabindex', '0')
      const sizes = await region.evaluate(element => {
        const main = document.querySelector('main')!
        const original = element.scrollLeft
        element.scrollLeft = 100
        const result = {
          width: element.clientWidth,
          mainWidth: main.clientWidth,
          overflow: getComputedStyle(element).overflowX,
          scrolled: element.scrollLeft,
        }
        element.scrollLeft = original
        return result
      })
      expect(sizes.width).toBeLessThanOrEqual(sizes.mainWidth)
      expect(sizes.overflow).toBe('auto')
      expect(sizes.scrolled, 'Wide tables must scroll internally, not be clipped by the layout').toBeGreaterThan(0)
    }
  }
})

test('sales menu and tabs preserve the capture draft and referral attribution', async ({ page }, testInfo) => {
  await page.goto('/admin/sales?leadId=42&name=UI+Fixture&contact=0000000000', { waitUntil: 'networkidle' })
  await expect(page.getByRole('tab', { name: 'Sales Capture', exact: true })).toHaveAttribute('aria-selected', 'true')
  const firstName = page.getByLabel(/^Client first name$/i)
  await firstName.fill('Unsaved UI draft')
  for (const name of ['Sales Dashboard', 'Sales Pipeline', 'Sales Capture']) {
    await page.getByRole('tab', { name, exact: true }).click()
    await expectContainedLayout(page)
    expect(new URL(page.url()).searchParams.get('leadId')).toBe('42')
    await expect(page.locator('header h1')).toHaveText(name)
  }
  await expect(firstName).toHaveValue('Unsaved UI draft')
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Toggle menu' }).click()
  const sidebar = page.locator('aside:visible')
  await sidebar.getByRole('link', { name: 'Sales Dashboard', exact: true }).click()
  await expect(page.getByRole('tab', { name: 'Sales Dashboard', exact: true })).toHaveAttribute('aria-selected', 'true')
  expect(new URL(page.url()).searchParams.get('leadId')).toBe('42')
  await page.getByRole('tab', { name: 'Sales Capture', exact: true }).click()
  await expect(firstName).toHaveValue('Unsaved UI draft')
  await page.goBack()
  await expect(page.getByRole('tab', { name: 'Sales Dashboard', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.goForward()
  await expect(firstName).toHaveValue('Unsaved UI draft')
})

test('populated table: dividers, keyboard sorting, pagination, search and empty state', async ({ page }, testInfo) => {
  await fixtureClients(page)
  await expectTableSeparators(page)
  await expectContainedLayout(page)
  const name = page.getByRole('columnheader', { name: 'Name', exact: true })
  await name.getByRole('button').focus()
  await page.keyboard.press('Enter')
  await expect(name).toHaveAttribute('aria-sort', 'ascending')
  await expect(page.locator('tbody tr').first()).toContainText('Client 01')
  await page.keyboard.press('Space')
  await expect(name).toHaveAttribute('aria-sort', 'descending')
  await expect(page.locator('tbody tr').first()).toContainText('Client 20')
  await page.keyboard.press('Enter')
  await expect(name).toHaveAttribute('aria-sort', 'none')
  await page.getByRole('button', { name: 'Next page', exact: true }).click()
  await expect(page.locator('tbody tr')).toHaveCount(5)
  await expect(page.getByRole('button', { name: 'Page 2', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('Showing 21–25 of 25')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Next page', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Previous page', exact: true }).click()
  await expect(page.locator('tbody tr')).toHaveCount(20)
  await testInfo.attach('populated-table', { body: await page.screenshot(), contentType: 'image/png' })
  const search = page.getByPlaceholder('Search by name, ID number, or phone...')
  await search.fill('Client 25')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('Client 25')
  await search.fill('no-such-fixture')
  await expect(page.getByText('No clients found.', { exact: true })).toBeVisible()
  await search.clear()
  await expect(page.locator('tbody tr')).toHaveCount(20)
})

test('client modal opens, fits the viewport, and closes without saving', async ({ page }) => {
  await page.goto('/admin/clients', { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Add Client', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add New Client' })
  await expect(dialog).toBeVisible()
  const box = await dialog.boundingBox()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('button', { name: 'Add Client', exact: true })).toBeFocused()
})

test('command search opens from keyboard and navigates', async ({ page }) => {
  await page.goto('/admin', { waitUntil: 'networkidle' })
  await page.keyboard.press('Control+k')
  const search = page.getByPlaceholder('Search pages, actions...')
  await expect(search).toBeVisible()
  await search.fill('Clients')
  await page.getByRole('option', { name: 'Clients', exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/clients$/)
  await expect(search).toBeHidden()
})

test('navigation and sign out', async ({ page }, testInfo) => {
  await page.goto('/admin', { waitUntil: 'networkidle' })
  if (testInfo.project.name === 'mobile') await page.getByRole('button', { name: 'Toggle menu' }).click()
  const sidebar = page.locator('aside:visible')
  await expect(sidebar).toBeVisible()
  await sidebar.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  expect(await page.evaluate(() => localStorage.getItem('ambassador_token'))).toBeNull()
})