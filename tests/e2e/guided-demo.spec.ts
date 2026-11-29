import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

async function resetDemo(page: Page) {
  await page.goto('/')
  await page.getByTestId('login-admin').click()
  await expect(page).toHaveURL(/\/home/) // signed-in users land on the console (data first)
  const status = await page.evaluate(async () => {
    const s = await (await fetch('/api/v1/auth/session')).json()
    const r = await fetch('/api/v1/admin/reset-demo', { method: 'POST', headers: { 'X-CSRF-Token': s.csrf_token, 'Content-Type': 'application/json' }, body: '{}' })
    await fetch('/api/v1/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': s.csrf_token } })
    return r.status
  })
  expect(status).toBe(200)
}

const step = (page: Page) => page.getByTestId('coach')

// The guide must never cover what it points at (or the map controls / charts it talks about).
async function coachClear(page: Page) {
  const hits = await page.evaluate(() => {
    const c = document.querySelector('[data-testid="coach"]')?.getBoundingClientRect()
    if (!c) return []
    const sel = '.hs-coach-target, [data-testid="play"], [data-testid="scrub"], [data-testid="kpis"], [data-testid="mini-chart"], [data-testid="console-kpis"], [data-testid="attention"]'
    return [...document.querySelectorAll(sel)]
      .filter((e) => {
        const r = e.getBoundingClientRect()
        return r.width > 0 && r.height > 0 && r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top
      })
      .map((e) => e.getAttribute('data-testid') ?? e.className)
  })
  expect(hits).toEqual([])
}

// Start live demo from the first screen of a freshly reset demo and follow the coach to the decision brief.
// The coach advances only on real events, so every step below waits for the app, never for a timer.
test('guided live demo drives the real app from reset to the decision brief', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await resetDemo(page)

  await page.goto('/')
  await page.getByTestId('start-demo').click()
  await expect(page).toHaveURL(/\/home$/)
  await expect(step(page)).toHaveAttribute('data-step', 'console')
  await expect(page.getByTestId('kpi-value-baseline_peak_area')).toContainText('1,208')
  await expect(page.getByTestId('attention')).toContainText('WE6')
  await expect(page.getByTestId('kpi-value-best_reduction')).toContainText('%') // from the seeded, really computed comparison
  await coachClear(page)

  await page.getByTestId('console-open-mission').click()
  await expect(step(page)).toHaveAttribute('data-step', 'play')
  await expect(page.getByTestId('coach-last-event')).toContainText('precomputed baseline')
  await coachClear(page)

  await page.getByTestId('play').click()
  await expect(step(page)).toHaveAttribute('data-step', 'wind')

  await page.getByTestId('coach-action').click() // loads Wind from = 270 into the draft (nothing runs)
  await expect(page.getByTestId('wind-dir')).toHaveValue('270')
  await coachClear(page)
  await page.getByTestId('run-sim').click()
  await expect(step(page)).toHaveAttribute('data-step', 'solve')
  await expect(step(page)).toHaveAttribute('data-step', 'commander', { timeout: 60_000 })
  await expect(page.getByTestId('coach-last-event')).toContainText('New run finished')
  const runId = new URL(page.url()).searchParams.get('run')!
  const run = await page.evaluate(async (id) => (await fetch(`/api/v1/simulations/${id}`)).json(), runId)
  expect(run.status).toBe('succeeded')
  expect(run.scenario.params.wind.direction_deg).toBe(270)

  await page.getByTestId('open-commander').click()
  await expect(page.getByTestId('hitl-boundary')).toContainText('Needs your Execute')
  const input = page.getByTestId('commander-input')
  await input.fill('Compare a 30% source reduction against the baseline')
  const bypass = page.getByRole('button', { name: 'Use deterministic parser' })
  if (await bypass.isVisible()) await bypass.click()
  else await input.press('Enter')
  await expect(page.getByTestId('engine-label').last()).toContainText(/Deterministic rule parser|model/)
  await expect(step(page)).toHaveAttribute('data-step', 'execute')
  await coachClear(page)

  await page.getByTestId('execute-plan').click()
  await expect(page).toHaveURL(/\/interventions\?cmp=/)
  await expect(step(page)).toHaveAttribute('data-step', 'diff', { timeout: 60_000 })
  await expect(page.getByTestId('coach-last-event')).toContainText('-30.0%')
  await coachClear(page)

  await page.getByTestId('toggle-diff').click()
  await expect(step(page)).toHaveAttribute('data-step', 'brief')
  const cmpId = new URL(page.url()).searchParams.get('cmp')!
  await page.getByTestId('open-brief').click()
  await expect(page).toHaveURL(/\/brief\?cmp=/)
  await expect(step(page)).toHaveAttribute('data-step', 'end')
  await coachClear(page)
  const frame = page.frameLocator('[data-testid="brief-frame"]')
  await expect(frame.locator('h1')).toContainText('Source reduction')
  await expect(frame.locator('body')).toContainText('-30.0%')
  await expect(frame.locator('body')).toContainText('Linear in the source')

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-brief').click()])
  const html = readFileSync((await download.path())!, 'utf8')
  expect(html).toContain(cmpId)
  expect(html).toContain('hs-adr')

  // the console now reports the comparison it just ran
  await page.getByRole('link', { name: 'Console' }).click()
  await expect(page.getByTestId('kpi-value-best_reduction')).toContainText('-30.0%')

  // dismissible and restartable
  await page.getByTestId('coach-close').click()
  await expect(step(page)).toHaveCount(0)
  await page.getByTestId('start-demo').click()
  await expect(step(page)).toHaveAttribute('data-step', 'console')
  expect(errors).toEqual([])
})

test('3D view extrudes the solver field and live wind is labelled or reported unavailable', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('login-analyst').click()
  await expect(page).toHaveURL(/\/home/)
  await page.goto('/mission')
  await expect(page.getByTestId('kpis')).toBeVisible()
  await page.getByTestId('toggle-3d').click()
  await expect(page.getByTestId('kpis').getByTestId('legend-3d')).toContainText('height = relative concentration')
  // the extrusion layer is fed from the same frames: wait until it has columns
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const maps = (window as unknown as { __hsMaps?: { getLayer: (id: string) => unknown; querySourceFeatures: (id: string) => unknown[] }[] }).__hsMaps ?? []
          const m = maps.filter((x) => x.getLayer('field3d')).pop()
          return m ? m.querySourceFeatures('field3d').length : 0
        }),
      { timeout: 20_000 },
    )
    .toBeGreaterThan(50)
  await page.getByTestId('use-live-wind').click()
  await expect(page.getByTestId('live-wind-reading').or(page.getByTestId('live-wind-unavailable'))).toBeVisible()
})

test.describe('mobile 375', () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })
  test('home console and the demo coach fit a phone', async ({ page }) => {
    await page.goto('/')
    await page.getByTestId('start-demo').click()
    await expect(page.getByTestId('home')).toBeVisible()
    await expect(page.getByTestId('coach')).toBeVisible()
    await expect(page.getByTestId('kpi-baseline_peak_area')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    // on a phone the guide starts as a collapsed bottom bar, laid out below the content (never over it)
    await expect(page.getByTestId('coach')).toHaveAttribute('data-mode', 'bar')
    await page.getByTestId('console-open-mission').click()
    await expect(page.getByTestId('kpis-compact')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await page.getByTestId('coach-expand').click()
    await expect(page.getByTestId('coach')).toHaveAttribute('data-step', 'play')
    await coachClear(page)
    await page.getByTestId('coach-close').click()
  })
})
