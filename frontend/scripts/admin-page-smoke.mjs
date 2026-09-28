import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'

const FRONTEND_BASE = process.env.FRONTEND_BASE ?? 'http://127.0.0.1:5000'
const API_BASE = process.env.API_BASE ?? 'http://127.0.0.1:3001/api'
const ADMIN_MOBILE = process.env.SMOKE_ADMIN_MOBILE
const ADMIN_PASSWORD = process.env.SMOKE_ADMIN_PASSWORD

const adminPaths = [
  '/admin',
  '/admin/sales',
  '/admin/qa',
  '/admin/agents',
  '/admin/export-status',
  '/admin/premium-changes',
  '/admin/reports',
  '/admin/ambassador-backend',
  '/admin/documents',
  '/admin/sms',
]

const operationsReportDownloads = [
  { type: 'export-status', button: 'Download Export Status' },
  { type: 'monthly-premium', button: 'Download Monthly Premium' },
  { type: 'global-book', button: 'Download Global Book' },
]


function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function chromiumLaunchOptions() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) {
    return { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
  }

  try {
    const executablePath = execFileSync('which', ['chromium'], { encoding: 'utf8' }).trim()
    return executablePath ? { executablePath } : {}
  } catch {
    return {}
  }
}

async function login() {
  assert(ADMIN_MOBILE && ADMIN_PASSWORD, 'Set SMOKE_ADMIN_MOBILE and SMOKE_ADMIN_PASSWORD before running authenticated frontend smoke checks')

  const response = await fetch(`${API_BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mobileNo: ADMIN_MOBILE,
      password: ADMIN_PASSWORD,
    }),
  })
  const body = await response.json()
  assert(response.ok && body?.data?.token, 'Admin login failed for frontend smoke checks')
  return body.data.token
}

async function checkReportsDownloadControls(token) {
  const browser = await chromium.launch(chromiumLaunchOptions())
  const context = await browser.newContext()
  await context.addInitScript((adminToken) => {
    localStorage.setItem('ambassador_token', adminToken)
  }, token)
  const page = await context.newPage()
  const currentYear = String(new Date().getFullYear())

  try {
    await page.route('**/api/reports/operations/**', async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname.endsWith('/monthly-premium/preview')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              year: Number(url.searchParams.get('year')),
              month: url.searchParams.has('month') ? Number(url.searchParams.get('month')) : null,
              generatedAt: new Date().toISOString(),
              source: 'Native sales capture (createdAt); excludes historical register promotions',
              unavailable: 'Banked revenue and collection outcomes are unavailable without verified provider settlement.',
              rows: [],
            },
          }),
        })
        return
      }
      if (url.pathname.endsWith('/global-book/preview')) {
        const year = Number(url.searchParams.get('year'))
        const month = url.searchParams.get('month')
        const monthKey = `${new Date(year, (Number(month) || 1) - 1, 1).toLocaleString('en-ZA', { month: 'short' })}-${String(year).slice(-2)}`
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: {
              year,
              month: month ? Number(month) : null,
              generatedAt: new Date().toISOString(),
              sourceArchive: 'Historical master register archive',
              imports: [{ id: 1, sourceName: 'smoke-register.xlsx', registerType: 'Register', dataRows: 1 }],
              sourceSheets: [{ importId: 1, sheet: 'DATA', dataRows: 1 }],
              dataRows: 1,
              months: [{ key: monthKey, label: monthKey }],
              monthly: [{ month: monthKey, recordedRows: 1, blankRows: 0, missingColumnRows: 0 }],
              premiumCoverage: [{
                month: monthKey,
                premiumUsableRows: 1,
                premiumMissingRows: 0,
                premiumInvalidRows: 0,
                grPremiumUsableRows: 1,
                grPremiumMissingRows: 0,
                grPremiumInvalidRows: 0,
              }],
              statusRows: [{ collectionMethod: 'Register', status: 'Active', counts: { [monthKey]: 1 } }],
              productRows: [{
                registerType: 'Register',
                product: 'Archived product',
                counts: { [monthKey]: 1 },
                premiumTotals: { [monthKey]: '1.00' },
                grPremiumTotals: { [monthKey]: '1.00' },
              }],
              warnings: [],
            },
          }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        body: 'smoke',
      })
    })

    await page.goto(`${FRONTEND_BASE}/admin/reports`, { waitUntil: 'networkidle' })
    await page.getByRole('main').getByRole('heading', { name: 'Operations Exports', exact: true }).waitFor()

    for (const report of operationsReportDownloads) {
      await page.getByRole('tab', { name: report.button.replace('Download ', ''), exact: true }).click()
      if (report.type === 'global-book') {
        await page.getByText('Global Book register summary', { exact: true }).waitFor()
      }
      const button = page.getByRole('button', { name: report.button })
      await button.waitFor()
      assert(await button.isVisible(), `${report.button} control is not visible`)

      const [request] = await Promise.all([
        page.waitForRequest((candidate) => candidate.url().includes(`/api/reports/operations/${report.type}`)),
        button.click(),
      ])

      const url = new URL(request.url())
      assert(url.pathname === `/api/reports/operations/${report.type}`, `${report.button} requested ${url.pathname}`)
      assert(url.searchParams.get('year') === currentYear, `${report.button} did not include the selected report year`)
      await page.waitForFunction((name) => {
        const buttons = Array.from(document.querySelectorAll('button'))
        const target = buttons.find((element) => element.textContent?.includes(name))
        return target && !target.disabled
      }, report.button)
    }
  } finally {
    await browser.close()
  }
}

async function main() {
  for (const path of adminPaths) {
    const response = await fetch(`${FRONTEND_BASE}${path}`)
    const body = await response.text()
    assert(response.ok, `${path} returned ${response.status}`)
    assert(body.includes('<div id="root">') || body.includes('<div id="root"></div>'), `${path} did not return the app shell`)
    assert(body.includes('/src/main.tsx') || body.includes('assets/'), `${path} did not include app assets`)
  }
  const token = await login()
  await checkReportsDownloadControls(token)
  console.log('Admin page smoke checks passed')
}

main().catch((error) => {
  console.error(error.stack || error.message)
  process.exit(1)
})
