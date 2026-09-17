import { test, expect, type Page, type Route } from '@playwright/test'
import { RegisterConversationCoordinator } from '../../backend/src/services/register-ai/conversations'
import { resolveRegisterPlan } from '../../backend/src/services/register-ai/planner'
import { buildRegisterPresentation } from '../../backend/src/services/register-ai/presentation'
import type { Plan } from '../../backend/src/services/register-ai/contracts'
import type { ConversationTurn, RegisterAiAnswer, RegisterAiStatus } from '../../frontend/src/lib/api'

/**
 * These tests deliberately do not use auth.setup.ts.  The token is only a
 * browser fixture; /auth/me is fulfilled below so this suite never needs an
 * account, a database, or an AI provider.
 */
export const REGISTER_FIXTURE_TOKEN = 'register-ai-browser-fixture-token'

export const registerAdminFixture = {
  id: 7001,
  firstName: 'Register',
  lastName: 'Fixture Admin',
  mobileNo: '0000000000',
  email: 'register-fixture@example.test',
  province: 'GAUTENG',
  department: 'Historical Registers',
  shopSteward: null,
  union: null,
  town: 'Fixture Town',
  location: 'Fixture Location',
  acceptTerms: true,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  role: 'ADMIN' as const,
  tier: 'ADMIN',
  uniqueCode: 'REGISTER-FIXTURE',
  assignedCampaignId: null,
  // The frontend Ambassador type calls this field status; the API also
  // returns isActive, so keeping both makes this a realistic /auth/me shape.
  status: 'ACTIVE',
}

export const registerStatusFixture: RegisterAiStatus = {
  configured: true,
  provider: 'Fixture AI',
  model: 'fixture-v1',
  message: 'Fixture presentation is available.',
}

type AskFixture =
  | { status?: number; turn: ConversationTurn }
  | { status: number; error: string; retryable?: boolean }

export interface RegisterTurnOptions {
  conversationId?: string
  turn?: number
  expiresAt?: string
  status?: ConversationTurn['status']
  warning?: string
  answer?: Partial<RegisterAiAnswer>
  clarification?: ConversationTurn['clarification']
}

const registerSpecialists = [
  { id: 'REGISTER_ANALYST' as const, status: 'completed' as const, description: 'Computed register counts and dimensions.' },
  { id: 'RECORD_RESEARCHER' as const, status: 'completed' as const, description: 'Validated retained source-row evidence.' },
  { id: 'PRESENTATION' as const, status: 'completed' as const, description: 'Prepared the accessible evidence presentation.' },
]

/**
 * Small, readable response factory for browser tests and future UI coverage.
 * The returned payload mirrors the public server contract, including integer
 * row counts and decimal-string monetary values.
 */
export function makeRegisterAnswer(kind: 'count' | 'monthly' | 'premium' = 'count'): RegisterAiAnswer {
  if (kind === 'monthly') {
    const tableId = 'monthly-status-table'
    return {
      answer: 'Monthly source status counts are available for January to March 2026.',
      facts: {
        matchingDataRows: 6001,
        caveats: [],
        quality: { missingId: 0, malformedId: 0, duplicateIdFlags: 0, missingSalesAgent: 0 },
        breakdown: [],
        monthly: [
          { month: 'Jan 2026', registerType: 'LIFESAVER_24', status: 'ACTIVE', count: 1200 },
          { month: 'Jan 2026', registerType: 'LEGAL', status: 'ACTIVE', count: 900 },
          { month: 'Feb 2026', registerType: 'LIFESAVER_24', status: 'ACTIVE', count: 1300 },
          { month: 'Feb 2026', registerType: 'LEGAL', status: 'ACTIVE', count: 1000 },
          { month: 'Mar 2026', registerType: 'LIFESAVER_24', status: 'ACTIVE', count: 901 },
          { month: 'Mar 2026', registerType: 'LEGAL', status: 'ACTIVE', count: 700 },
        ],
      },
      citations: [
        { number: 1, rowId: 601, sourceSheet: 'January', sourceRowNumber: 18, registerType: 'LIFESAVER_24' },
      ],
      provenance: {
        imports: 2,
        dataRowsMatched: 6001,
        sampleOnly: false,
        historicalNotice: 'Historical retained DATA rows only.',
      },
      plan: {
        intent: 'REGISTER_ANALYST',
        metric: 'monthly_status',
        dimensions: ['sourceSheet', 'registerType'],
        filters: {},
        registerTypes: ['LIFESAVER_24', 'LEGAL'],
        period: { start: '2026-01', end: '2026-03' },
      },
      presentation: {
        directAnswer: 'Monthly source status counts are available for January to March 2026.',
        observations: ['LifeSaver 24 has the higher retained count in each fixture month.'],
        caveats: [],
        suggestions: [],
        kpis: [{ label: 'Matching rows', value: '6 001', unit: 'rows' }],
        tables: [{
          id: tableId,
          title: 'Monthly source status counts',
          columns: [
            { key: 'month', label: 'Month', unit: 'text' },
            { key: 'lifesaver', label: 'LifeSaver 24', unit: 'rows' },
            { key: 'legal', label: 'Legal', unit: 'rows' },
          ],
          rows: [
            { month: 'Jan 2026', lifesaver: 1200, legal: 900 },
            { month: 'Feb 2026', lifesaver: 1300, legal: 1000 },
            { month: 'Mar 2026', lifesaver: 901, legal: 700 },
          ],
        }],
        charts: [{
          id: 'monthly-status-chart',
          title: 'Monthly source status trend',
          kind: 'line',
          scope: 'Both retained registers',
          period: 'Jan–Mar 2026',
          unit: 'rows',
          tableId,
          categoryKey: 'month',
          series: [
            { key: 'lifesaver', label: 'LifeSaver 24' },
            { key: 'legal', label: 'Legal' },
          ],
        }],
        generated: true,
      },
      specialists: registerSpecialists,
    }
  }

  if (kind === 'premium') {
    const tableId = 'premium-summary-table'
    return {
      answer: 'The retained premium total is R 12 345.60.',
      facts: {
        matchingDataRows: 2,
        caveats: [],
        quality: { missingId: 0, malformedId: 0, duplicateIdFlags: 0, missingSalesAgent: 0 },
        breakdown: [],
        premium: {
          field: 'GRPREMIUM',
          usable: 2,
          missing: 0,
          invalid: 0,
          zero: 0,
          sum: '12345.60',
          average: '6172.80',
          minimum: '2345.60',
          maximum: '10000.00',
        },
      },
      citations: [
        { number: 1, rowId: 910, sourceSheet: 'Premiums', sourceRowNumber: 45, registerType: 'LEGAL' },
      ],
      provenance: {
        imports: 2,
        dataRowsMatched: 2,
        sampleOnly: false,
        historicalNotice: 'Historical retained DATA rows only.',
      },
      plan: {
        intent: 'REGISTER_ANALYST',
        metric: 'premium_stats',
        dimensions: ['registerType'],
        filters: {},
        registerTypes: ['LIFESAVER_24', 'LEGAL'],
        premiumField: 'GRPREMIUM',
      },
      presentation: {
        directAnswer: 'The retained premium total is R 12 345.60.',
        observations: ['The fixture average is R 6 172.80 across two usable premium values.'],
        caveats: [],
        suggestions: [],
        kpis: [
          { label: 'Premium total', value: '12345.60', unit: 'ZAR' },
          { label: 'Average premium', value: '6172.80', unit: 'ZAR' },
        ],
        tables: [{
          id: tableId,
          title: 'Premium summary',
          columns: [
            { key: 'measure', label: 'Measure', unit: 'text' },
            { key: 'value', label: 'Value', unit: 'ZAR' },
          ],
          rows: [
            { measure: 'Total', value: '12345.60' },
            { measure: 'Average', value: '6172.80' },
          ],
        }],
        charts: [],
        generated: true,
      },
      specialists: registerSpecialists,
    }
  }

  const tableId = 'register-count-table'
  return {
    answer: 'There are 6 001 retained rows across both registers.',
    facts: {
      matchingDataRows: 6001,
      caveats: [],
      quality: { missingId: 0, malformedId: 0, duplicateIdFlags: 0, missingSalesAgent: 0 },
      breakdown: [
        { labels: ['Funeral'], count: 3500 },
        { labels: ['Legal'], count: 2501 },
      ],
    },
    citations: [
      { number: 1, rowId: 101, sourceSheet: 'DATA', sourceRowNumber: 12, registerType: 'LIFESAVER_24' },
      { number: 2, rowId: 202, sourceSheet: 'DATA', sourceRowNumber: 27, registerType: 'LEGAL' },
    ],
    provenance: {
      imports: 2,
      dataRowsMatched: 6001,
      sampleOnly: false,
      historicalNotice: 'Historical retained DATA rows only.',
    },
    plan: {
      intent: 'REGISTER_ANALYST',
      metric: 'count',
      dimensions: ['productType', 'registerType'],
      filters: {},
      registerTypes: ['LIFESAVER_24', 'LEGAL'],
    },
    presentation: {
      directAnswer: 'There are 6 001 retained rows across both registers.',
      observations: ['The Funeral product contributes 3 500 rows and the Legal product contributes 2 501 rows.'],
      caveats: [],
      suggestions: [],
      kpis: [{ label: 'Matching rows', value: '6 001', unit: 'rows' }],
      tables: [{
        id: tableId,
        title: 'Retained rows by product',
        columns: [
          { key: 'product', label: 'Product', unit: 'text' },
          { key: 'lifesaver', label: 'LifeSaver 24', unit: 'rows' },
          { key: 'legal', label: 'Legal', unit: 'rows' },
          { key: 'total', label: 'Total', unit: 'rows' },
        ],
        rows: [
          { product: 'Funeral', lifesaver: 2000, legal: 1500, total: 3500 },
          { product: 'Legal', lifesaver: 1001, legal: 1500, total: 2501 },
        ],
      }],
      charts: [{
        id: 'register-count-chart',
        title: 'Rows by product and register',
        kind: 'stacked-bar',
        scope: 'Both retained registers',
        unit: 'rows',
        tableId,
        categoryKey: 'product',
        series: [
          { key: 'lifesaver', label: 'LifeSaver 24' },
          { key: 'legal', label: 'Legal' },
        ],
      }],
      generated: true,
    },
    specialists: registerSpecialists,
  }
}

export function makeRegisterTurn(question = 'Count retained rows by product across both registers', options: RegisterTurnOptions = {}): ConversationTurn {
  const kind = /month/i.test(question) ? 'monthly' : /premium|grpremium/i.test(question) ? 'premium' : 'count'
  const answer = makeRegisterAnswer(kind)
  return {
    conversationId: options.conversationId || 'register-fixture-conversation',
    expiresAt: options.expiresAt || '2026-12-31T23:59:59.000Z',
    turn: options.turn || 1,
    status: options.status || 'complete',
    ...(options.warning ? { warning: options.warning } : {}),
    ...(options.clarification ? { clarification: options.clarification } : {}),
    ...(options.status === 'clarification' ? {} : { result: { ...answer, ...options.answer } }),
  }
}

interface RegisterRouteOptions {
  asks?: AskFixture[]
  status?: { httpStatus?: number; payload?: RegisterAiStatus }
  reset?: { httpStatus?: number; cleared?: boolean; error?: string }
  askDelayMs?: number
}

async function fulfillJson(route: Route, payload: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(payload),
  })
}

/**
 * Installs every register-AI endpoint used by AskRegisters. Unknown turns
 * still receive a deterministic local answer rather than escaping to a real
 * server.
 */
export async function installRegisterRoutes(page: Page, options: RegisterRouteOptions = {}) {
  const requestBodies: Array<{ question: string; mode: string; conversationId?: string }> = []
  const asks = [...(options.asks || [])]

  await page.route('**/api/auth/me', route => fulfillJson(route, { success: true, data: registerAdminFixture }))
  await page.route('**/api/register-ai/status', route => {
    const status = options.status?.httpStatus || 200
    return fulfillJson(route, {
      success: status >= 200 && status < 300,
      ...(status >= 200 && status < 300
        ? { data: options.status?.payload || registerStatusFixture }
        : { error: 'Fixture status unavailable' }),
    }, status)
  })
  await page.route('**/api/register-ai/ask', async route => {
    const body = JSON.parse(route.request().postData() || '{}') as { question: string; mode: string; conversationId?: string }
    requestBodies.push(body)
    if (options.askDelayMs) await new Promise((resolve) => setTimeout(resolve, options.askDelayMs))
    const fixture = asks.shift() || { turn: makeRegisterTurn(body.question) }
    if ('error' in fixture) {
      await fulfillJson(route, { success: false, error: fixture.error, retryable: fixture.retryable }, fixture.status)
      return
    }
    await fulfillJson(route, { success: true, data: fixture.turn }, fixture.status || 200)
  })
  await page.route('**/api/register-ai/conversations/**', async route => {
    const reset = options.reset || {}
    const status = reset.httpStatus || 200
    await fulfillJson(route, status >= 200 && status < 300
      ? { success: true, data: { cleared: reset.cleared !== false } }
      : { success: false, error: reset.error || 'Fixture conversation reset failed' }, status)
  })

  return { requestBodies }
}

async function prepareRegisterPage(page: Page, options: RegisterRouteOptions = {}) {
  await page.addInitScript((token) => localStorage.setItem('ambassador_token', token), REGISTER_FIXTURE_TOKEN)
  const routes = await installRegisterRoutes(page, options)
  await page.goto('/admin/ask-registers', { waitUntil: 'networkidle' })
  await expect(page.getByRole('heading', { name: 'Ask Registers', exact: true })).toBeVisible()
  await expect(page.getByText('Fixture AI available', { exact: true })).toBeVisible()
  return routes
}

const countQuestion = 'Count retained rows by product across both registers'

test.describe('Ask Registers browser fixtures', () => {
  test('charts the original Legal product scope using the actual emitted follow-up suggestions', async ({ page }) => {
    await prepareRegisterPage(page)
    const analyzed: Plan[] = []
    const coordinator = new RegisterConversationCoordinator({
      captureImports: async () => [{ id: 77, contentHash: 'browser-synthetic-scope', registerType: 'LEGAL', committedAt: '2026-01-01T00:00:00Z' }],
      resolvePlan: resolveRegisterPlan,
      analyze: async (approved) => {
        analyzed.push(structuredClone(approved))
        return {
          matchingDataRows: 12, imports: [], citations: [], caveats: [],
          quality: { missingId: 0, malformedId: 0, duplicateIdFlags: 0, missingSalesAgent: 0 },
          breakdown: approved.dimensions.length ? [{ labels: ['Widget'], count: 12 }] : [],
        }
      },
      quality: async () => ({ missingId: 0, malformedId: 0, duplicateIdFlags: 0, missingSalesAgent: 0 }),
      present: buildRegisterPresentation,
      generate: async presentation => ({ ...presentation, generated: true }),
    })
    await page.route('**/api/register-ai/ask', async route => {
      const body = route.request().postDataJSON()
      const turn = await coordinator.ask(77, body.question, body.mode, body.conversationId)
      await fulfillJson(route, { success: true, data: turn })
    })
    await page.getByLabel('Your question').fill('Count Legal rows for product: Widget')
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await page.getByRole('article').last().getByRole('button', { name: 'Break down the result by product', exact: true }).click()
    await expect(page.getByLabel('Your question')).toHaveValue('Break down the result by product')
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByRole('article')).toHaveCount(2)
    await page.getByRole('article').last().getByRole('button', { name: 'Show the result as a chart', exact: true }).click()
    await expect(page.getByLabel('Your question')).toHaveValue('Show the result as a chart')
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByRole('article')).toHaveCount(3)
    const latest = page.getByRole('article').last()
    await expect(latest.getByRole('img', { name: /Rows by category/ })).toBeVisible()
    await expect(latest).toContainText('Legal')
    await expect(latest).toContainText('Widget')
    const tableToggle = latest.getByRole('group', { name: 'View Rows by category as chart or table' }).getByRole('button', { name: 'Table', exact: true })
    await tableToggle.click()
    await expect(latest.getByRole('table', { name: 'Chart data (exact displayed categories)', exact: true })).toContainText('12')
    expect(analyzed).toHaveLength(3)
    for (const approved of analyzed) {
      expect(approved).toMatchObject({ metric: 'count', filters: { product: 'Widget' }, registerTypes: ['LEGAL'] })
    }
    expect(analyzed[2]).toEqual({ ...analyzed[1], chart: 'bar' })
  })

  test('renders the 6 001 count chart, specialists, and keyboard chart/table toggle', async ({ page }) => {
    await prepareRegisterPage(page, { asks: [{ turn: makeRegisterTurn(countQuestion) }] })
    await page.getByLabel('Your question').fill(countQuestion)
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()

    await expect(page.getByText('There are 6 001 retained rows across both registers.', { exact: true })).toBeVisible()
    await expect(page.getByText('REGISTER ANALYST', { exact: true })).toBeVisible()
    await expect(page.getByText('RECORD RESEARCHER', { exact: true })).toBeVisible()
    await expect(page.getByText('PRESENTATION', { exact: true })).toBeVisible()
    await expect(page.getByRole('img', { name: /Rows by product and register/ })).toBeVisible()

    const viewGroup = page.getByRole('group', { name: 'View Rows by product and register as chart or table' })
    const tableButton = viewGroup.getByRole('button', { name: 'Table', exact: true })
    await tableButton.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('table')).toContainText('Funeral')
    await expect(page.getByRole('table')).toContainText(/3[ ,\u00a0\u202f]500/)

    const chartButton = viewGroup.getByRole('button', { name: 'Chart', exact: true })
    await chartButton.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('img', { name: /Rows by product and register/ })).toBeVisible()
  })

  test('renders the independent monthly line fixture with a table toggle', async ({ page }) => {
    await prepareRegisterPage(page, {
      asks: [{ turn: makeRegisterTurn('Compare monthly source statuses from January to March 2026 across both registers') }],
    })
    await page.getByLabel('Your question').fill('Compare monthly source statuses from January to March 2026 across both registers')
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByRole('img', { name: /Monthly source status trend/ })).toBeVisible()
    await page.getByRole('group', { name: 'View Monthly source status trend as chart or table' }).getByRole('button', { name: 'Table', exact: true }).click()
    await expect(page.getByRole('table')).toContainText('Jan 2026')
  })

  test('renders premium decimal values with exact ZAR formatting', async ({ page }) => {
    const premiumRoutes = await prepareRegisterPage(page, {
      asks: [{ turn: makeRegisterTurn('Total and average GRPREMIUM by register') }],
    })
    await page.getByLabel('Your question').fill('Total and average GRPREMIUM by register')
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByText('R 12 345.60', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('R 6 172.80', { exact: true }).first()).toBeVisible()
    expect(premiumRoutes.requestBodies[0]).toMatchObject({ question: 'Total and average GRPREMIUM by register', mode: 'AUTO' })
  })

  test('sends the conversationId on follow-up questions', async ({ page }) => {
    const routes = await prepareRegisterPage(page, {
      asks: [
        { turn: makeRegisterTurn(countQuestion, { conversationId: 'follow-up-fixture', turn: 1 }) },
        { turn: makeRegisterTurn('Show monthly status by source', { conversationId: 'follow-up-fixture', turn: 2 }) },
      ],
    })
    await page.getByLabel('Your question').fill(countQuestion)
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByText('There are 6 001 retained rows across both registers.', { exact: true })).toBeVisible()
    await page.getByLabel('Your question').fill('Show monthly status by source')
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByText('Monthly source status counts are available for January to March 2026.', { exact: true })).toBeVisible()
    expect(routes.requestBodies[0]).not.toHaveProperty('conversationId')
    expect(routes.requestBodies[1]).toMatchObject({ conversationId: 'follow-up-fixture', question: 'Show monthly status by source' })
  })

  test('keeps the chart warning on a facts-only result', async ({ page }) => {
    const warning = 'AI presentation unavailable; this is deterministic server evidence.'
    await prepareRegisterPage(page, {
      asks: [{
        turn: makeRegisterTurn(countQuestion, {
          status: 'facts_only',
          warning,
        }),
      }],
    })
    await page.getByLabel('Your question').fill(countQuestion)
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByText(warning, { exact: true })).toBeVisible()
    await expect(page.getByText('Facts-only result.', { exact: false })).toBeVisible()
    await expect(page.getByRole('img', { name: /Rows by product and register/ })).toBeVisible()
  })

  test('resolves a clarification with its suggestion and conversationId', async ({ page }) => {
    const routes = await prepareRegisterPage(page, {
      asks: [
        {
          turn: makeRegisterTurn('How many?', {
            status: 'clarification',
            conversationId: 'clarification-fixture',
            clarification: {
              message: 'Which register dimension should be counted?',
              suggestions: [countQuestion],
            },
          }),
        },
        { turn: makeRegisterTurn(countQuestion, { conversationId: 'clarification-fixture', turn: 2 }) },
      ],
    })
    await page.getByLabel('Your question').fill('How many?')
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'A little more detail is needed' })).toBeVisible()
    await page.getByRole('article').last().getByRole('button', { name: countQuestion, exact: true }).click()
    await expect(page.getByLabel('Your question')).toHaveValue(countQuestion)
    expect(routes.requestBodies).toHaveLength(1)
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByText('There are 6 001 retained rows across both registers.', { exact: true })).toBeVisible()
    expect(routes.requestBodies[1]).toMatchObject({ conversationId: 'clarification-fixture', question: countQuestion })
  })

  test('keeps a failed question for retry and submits the same body', async ({ page }) => {
    const routes = await prepareRegisterPage(page, {
      asks: [
        { status: 503, error: 'Fixture transient failure' },
        { turn: makeRegisterTurn(countQuestion) },
      ],
    })
    await page.getByLabel('Your question').fill(countQuestion)
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Fixture transient failure')
    await expect(page.getByLabel('Your question')).toHaveValue(countQuestion)
    await page.getByRole('button', { name: 'Retry question', exact: true }).click()
    await expect(page.getByText('There are 6 001 retained rows across both registers.', { exact: true })).toBeVisible()
    expect(routes.requestBodies.map(({ question, mode }) => ({ question, mode }))).toEqual([
      { question: countQuestion, mode: 'AUTO' },
      { question: countQuestion, mode: 'AUTO' },
    ])
  })

  test('terminal within-sheet ambiguity shows no retry or impossible clarification and accepts a different question', async ({ page }) => {
    const routes = await prepareRegisterPage(page, { asks: [{
      status: 422, retryable: false,
      error: 'Unsupported archive ambiguity: duplicate columns within one source row. No partial result was returned.',
    }] })
    await page.getByLabel('Your question').fill('Show monthly statuses for 2024-01')
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('Unsupported archive ambiguity')
    await expect(page.getByRole('button', { name: 'Retry question', exact: true })).toHaveCount(0)
    await expect(page.getByText('A little more detail is needed', { exact: true })).toHaveCount(0)
    await page.getByLabel('Your question').fill('Count rows by product')
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByRole('article')).toHaveCount(1)
    expect(routes.requestBodies).toHaveLength(2)
  })

  test('clarification templates remain editable and mode suggestions change the specialist before submission', async ({ page }) => {
    const original = 'Count missing ID flags'
    const routes = await prepareRegisterPage(page, {
      asks: [
        { turn: makeRegisterTurn(original, { status: 'clarification', clarification: {
          message: 'Choose the required specialist or refine the filter.',
          suggestions: ['Specify product: exact source value', 'Use Data quality mode for quality checks'],
        } }) },
        { turn: makeRegisterTurn(original) },
      ],
    })
    await page.getByLabel('Your question').fill(original)
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await page.getByRole('article').last().getByRole('button', { name: 'Specify product: exact source value', exact: true }).click()
    await expect(page.getByLabel('Your question')).toHaveValue('product: ')
    expect(routes.requestBodies).toHaveLength(1)
    await page.getByRole('article').last().getByRole('button', { name: 'Use Data quality mode for quality checks', exact: true }).click()
    await expect(page.getByLabel('Your question')).toHaveValue(original)
    await expect(page.getByRole('button', { name: /Data quality Check missing/ })).toHaveAttribute('aria-pressed', 'true')
    expect(routes.requestBodies).toHaveLength(1)
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByRole('article')).toHaveCount(2)
    expect(routes.requestBodies[1]).toMatchObject({ question: original, mode: 'DATA_QUALITY' })
  })

  test('clears the displayed conversation after reset', async ({ page }) => {
    const routes = await prepareRegisterPage(page, { asks: [{ turn: makeRegisterTurn(countQuestion, { conversationId: 'reset-fixture' }) }] })
    await page.getByLabel('Your question').fill(countQuestion)
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByText('There are 6 001 retained rows across both registers.', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Start new conversation', exact: true }).click()
    await expect(page.getByText('There are 6 001 retained rows across both registers.', { exact: true })).toBeHidden()
    await expect(page.getByLabel('Your question')).toHaveValue('')
    expect(routes.requestBodies).toHaveLength(1)
  })

  for (const [status, errorMessage] of [
    [410, 'This conversation has expired. Start a new historical question.'],
    [403, 'Your access changed. The displayed conversation was cleared; please sign in again and start a new question.'],
  ] as const) {
    test(`clears old data when a follow-up returns ${status}`, async ({ page }) => {
      const routes = await prepareRegisterPage(page, {
        asks: [
          { turn: makeRegisterTurn(countQuestion, { conversationId: `error-${status}` }) },
          { status, error: `Fixture ${status} response` },
        ],
      })
      await page.getByLabel('Your question').fill(countQuestion)
      await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
      await expect(page.getByText('There are 6 001 retained rows across both registers.', { exact: true })).toBeVisible()
      await page.getByLabel('Your question').fill('Follow-up that has lost access')
      await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
      await expect(page.getByRole('alert')).toContainText(errorMessage)
      await expect(page.getByText('There are 6 001 retained rows across both registers.', { exact: true })).toBeHidden()
      expect(routes.requestBodies[1]).toHaveProperty('conversationId', `error-${status}`)
    })
  }

  test('shows the waiting state while evidence is being retrieved', async ({ page }) => {
    await prepareRegisterPage(page, { asks: [{ turn: makeRegisterTurn(countQuestion) }], askDelayMs: 250 })
    await page.getByLabel('Your question').fill(countQuestion)
    await page.getByRole('button', { name: 'Ask archive', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Checking retained register evidence' })).toBeVisible()
    await expect(page.getByText('There are 6 001 retained rows across both registers.', { exact: true })).toBeVisible()
  })

  test('contains the 390px mobile layout without document overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await prepareRegisterPage(page)
    const overflow = await page.evaluate(() => ({
      document: document.documentElement.scrollWidth - window.innerWidth,
      main: document.querySelector('main')!.scrollWidth - document.querySelector('main')!.clientWidth,
    }))
    expect(overflow.document).toBeLessThanOrEqual(1)
    expect(overflow.main).toBeLessThanOrEqual(1)
  })
})