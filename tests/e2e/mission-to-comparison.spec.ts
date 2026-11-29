import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'

// Demo path: sign in -> Mission Control -> play the precomputed 72 h baseline -> change the wind and
// re-run the solver -> Intervention Studio -> run a comparison -> real summary + downloadable report.
test('mission simulation to intervention comparison', async ({ page }) => {
  const consoleErrors: string[] = []
  page.on('pageerror', (e) => consoleErrors.push(e.message))

  // reset to the deterministic demo state as admin, then sign in as the analyst sample role
  await page.goto('/')
  await page.getByTestId('login-admin').click()
  await expect(page).toHaveURL(/\/home/) // signed-in users land on the console (data first)
  const reset = await page.evaluate(async () => {
    const s = await (await fetch('/api/v1/auth/session')).json()
    const r = await fetch('/api/v1/admin/reset-demo', { method: 'POST', headers: { 'X-CSRF-Token': s.csrf_token, 'Content-Type': 'application/json' }, body: '{}' })
    await fetch('/api/v1/auth/logout', { method: 'POST', headers: { 'X-CSRF-Token': s.csrf_token } })
    return r.status
  })
  expect(reset).toBe(200)
  await page.goto('/')
  await page.getByTestId('login-analyst').click()
  await expect(page).toHaveURL(/\/home/)
  await page.goto('/mission')

  // Mission Control: precomputed baseline is instantly available
  await expect(page).toHaveURL(/\/mission/)
  await expect(page.getByTestId('map')).toBeVisible()
  await expect(page.getByTestId('kpis')).toContainText('km2')
  const scrub = page.getByTestId('scrub')
  await expect(scrub).toHaveValue('72') // finished run opens on its final frame
  await page.getByTestId('play').click() // at the end -> restarts from T+0
  await page.waitForTimeout(1500)
  const h = Number(await scrub.inputValue())
  expect(h).toBeGreaterThan(0)
  expect(h).toBeLessThan(72)

  // change the wind direction (from 225 to 270 deg) and re-run the real solver
  const dir = page.getByTestId('wind-dir')
  await dir.fill('270')
  await page.getByTestId('run-sim').click()
  await expect(page).toHaveURL(/run=.*job=/)
  await expect(page.getByTestId('run-sim')).toBeEnabled({ timeout: 60_000 })
  await expect(page.getByTestId('scenario-name')).toContainText('Mission run')
  const newRun = new URL(page.url()).searchParams.get('run')!
  const run = await page.evaluate(async (id) => (await fetch(`/api/v1/simulations/${id}`)).json(), newRun)
  expect(run.status).toBe('succeeded')
  expect(run.scenario.params.wind.direction_deg).toBe(270)

  // reload survives (state is in the URL + server)
  await page.reload()
  await expect(page.getByTestId('scenario-name')).toContainText('Mission run')

  // Intervention Studio compares against the scenario just run
  await page.getByRole('link', { name: 'Intervention Studio' }).click()
  await expect(page.getByTestId('interventions')).toBeVisible()
  await expect(page.getByTestId('card-agricultural_runoff_reduction')).toBeVisible()
  await page.getByTestId('run-comparison').click()
  await expect(page).toHaveURL(/cmp=.*job=/)
  const summary = page.getByTestId('summary')
  await expect(summary).toBeVisible({ timeout: 60_000 })
  await expect(summary).toContainText('%')
  await expect(page.getByTestId('comparison-chart')).toBeVisible()

  const cmpId = new URL(page.url()).searchParams.get('cmp')!
  const cmp = await page.evaluate(async (id) => (await fetch(`/api/v1/comparisons/${id}`)).json(), cmpId)
  expect(cmp.status).toBe('succeeded')
  // 40 % agricultural reduction on the Maumee load must lower the final mass proxy
  expect(cmp.result.summary.final_mass_pct_change).toBeLessThan(0)

  // difference toggle uses the real per-cell B - A field
  await page.getByTestId('toggle-diff').click()
  await expect(page.getByTestId('toggle-diff')).toHaveAttribute('aria-pressed', 'true')

  // downloadable report with a reproducibility manifest
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-json').click()])
  const file = await download.path()
  const report = JSON.parse(readFileSync(file!, 'utf8'))
  expect(JSON.stringify(report)).toContain(cmpId)
  expect(JSON.stringify(report)).toMatch(/sha256/)

  expect(consoleErrors).toEqual([])
})
