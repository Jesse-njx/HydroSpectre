import { expect, test } from '@playwright/test'

test('MODIS initial state from the parameter panel seeds T+0 of a real run', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('login-analyst').click()
  await expect(page).toHaveURL(/\/home/)
  await page.goto('/mission')
  await expect(page.getByTestId('kpis')).toBeVisible()
  const ic = page.getByTestId('initial-condition')
  await expect(ic.locator('option')).toHaveCount(6) // clean lake + 5 cached MODIS dates
  await ic.selectOption('modis-chl-2011-10-09')
  await page.getByTestId('run-sim').click()
  await expect(page).toHaveURL(/run=.*job=/)
  await expect(page.getByTestId('run-sim')).toBeEnabled({ timeout: 60_000 })
  const runId = new URL(page.url()).searchParams.get('run')!
  const run = await page.evaluate(async (id) => (await fetch(`/api/v1/simulations/${id}`)).json(), runId)
  expect(run.scenario.params.initial_condition_id).toBe('modis-chl-2011-10-09')
  const m = await page.evaluate(async (id) => (await fetch(`/api/v1/simulations/${id}/metrics`)).json(), runId)
  expect(m.metrics.mass_proxy[0]).toBeGreaterThan(0)
})

test.describe('mobile', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  test('compact KPIs and the station sheet are available on a phone', async ({ page }) => {
    await page.goto('/')
    await page.getByTestId('login-analyst').click()
    await expect(page).toHaveURL(/\/home/)
    await page.goto('/mission')
    const compact = page.getByTestId('kpis-compact')
    await expect(compact).toBeVisible()
    await expect(compact).toContainText('km2')
    await expect(compact).toContainText('simulated')
    await page.locator('.hs-station', { hasText: 'WE4' }).first().click()
    await expect(page.getByRole('dialog', { name: /Station GLERL WE4/ }).last()).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })
})
