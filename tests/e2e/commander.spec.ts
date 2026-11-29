import { expect, test } from '@playwright/test'

// AI Commander -> validated plan -> user confirms -> a real comparison job runs.
// Uses the deterministic parser (no LLM credits) even when the server is in live mode.
test('commander compare command runs a real comparison after confirmation', async ({ page }) => {
  await page.goto('/')
  await page.getByTestId('login-analyst').click()
  await expect(page).toHaveURL(/\/home/)
  await page.goto('/mission')
  await expect(page.getByTestId('kpis')).toBeVisible()
  await page.getByTestId('open-commander').click()
  const input = page.getByTestId('commander-input')
  await input.fill('Compare a 30% source reduction against the baseline')
  const bypass = page.getByRole('button', { name: 'Use deterministic parser' })
  if (await bypass.isVisible()) await bypass.click()
  else await input.press('Enter')
  const exec = page.getByTestId('execute-plan')
  await expect(exec).toBeVisible()
  await exec.click()
  await expect(page).toHaveURL(/\/interventions\?cmp=/)
  await expect(page.getByTestId('summary')).toBeVisible({ timeout: 60_000 })
  const cmpId = new URL(page.url()).searchParams.get('cmp')!
  const cmp = await page.evaluate(async (id) => (await fetch(`/api/v1/comparisons/${id}`)).json(), cmpId)
  expect(cmp.status).toBe('succeeded')
  // 30 % reduction of every source with no decay change: mass proxy falls by exactly 30 % (linear model)
  expect(cmp.result.summary.final_mass_pct_change).toBeCloseTo(-30, 0)
})
