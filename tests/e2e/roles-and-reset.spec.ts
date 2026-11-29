import { expect, test } from '@playwright/test'

test('viewer can watch but cannot run: UI disabled and backend refuses', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('login-viewer').click()
  await expect(page).toHaveURL(/\/home/)
  await page.goto('/mission')
  await expect(page.getByTestId('kpis')).toContainText('km2')
  await expect(page.getByTestId('run-sim')).toBeDisabled()
  // bypass the UI: the API itself enforces the role
  const status = await page.evaluate(async () => {
    const s = await (await fetch('/api/v1/auth/session')).json()
    const r = await fetch('/api/v1/simulations', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': s.csrf_token }, body: JSON.stringify({ scenario_id: '00000000-0000-0000-0000-000000000000' }) })
    return r.status
  })
  expect(status).toBe(403)
})

test('admin Reset demo restores the precomputed baseline (time to first plume measured)', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('login-admin').click()
  await expect(page).toHaveURL(/\/home/)
  await page.goto('/mission')
  await expect(page.getByTestId('kpis')).toBeVisible()
  page.once('dialog', (d) => d.accept())
  await page.getByTestId('reset-demo').click()
  await expect(page.getByTestId('reset-demo')).toHaveText('Reset demo')
  await expect(page.getByTestId('scenario-name')).toHaveText('Baseline - western basin spring load')

  // cold reload of Mission Control: time until the final-frame KPIs show the solver's area
  const t0 = Date.now()
  await page.reload()
  await expect(page.getByTestId('kpis')).toContainText('1,208')
  console.log(`mission reload -> baseline KPIs visible in ${Date.now() - t0} ms`)
})
