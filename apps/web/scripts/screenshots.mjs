// Headless screenshots of the demo path for docs/screenshots (requires the stack from ./scripts/dev.sh).
// Usage: PW_CHANNEL=chrome node scripts/screenshots.mjs [outDir]
import { chromium } from '@playwright/test'
const out = process.argv[2] ?? '../../docs/screenshots'
const BASE = process.env.BASE_URL ?? 'http://localhost:5173'
const sizes = [
  { name: '1440', width: 1440, height: 900 },
  { name: '1920', width: 1920, height: 1080 },
  { name: '390', width: 390, height: 844, mobile: true },
]
const browser = await chromium.launch({
  channel: process.env.PW_CHANNEL || undefined,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
})
const problems = []
let cmpUrl = null
for (const s of sizes) {
  const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: 1, isMobile: !!s.mobile, hasTouch: !!s.mobile })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => problems.push(`${s.name} pageerror ${e.message}`))
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('401') && problems.push(`${s.name} console ${m.text()}`))
  const shot = async (n) => page.screenshot({ path: `${out}/${n}-${s.name}.png` })
  await page.goto(BASE + '/')
  await page.waitForTimeout(3000)
  await shot('01-landing')
  await page.getByTestId('login-analyst').click()
  await page.waitForTimeout(800)
  if (s.name === '1440') {
    await page.getByTestId('enter').click()
    await page.waitForTimeout(2200)
    await shot('02-flyin')
  }
  await page.goto(BASE + '/mission')
  await page.waitForTimeout(5000)
  await shot('03-mission-t72')
  await page.getByTestId('scrub').fill('30')
  await page.waitForTimeout(1500)
  await shot('04-mission-t30')
  await page.goto(BASE + '/interventions' + (cmpUrl ?? ''))
  await page.waitForTimeout(3000)
  if (!cmpUrl) {
    await page.getByTestId('run-comparison').click()
    await page.getByTestId('summary').waitFor({ timeout: 60000 })
    await page.waitForTimeout(500)
    const u = new URL(page.url())
    cmpUrl = `?cmp=${u.searchParams.get('cmp')}`
    await page.goto(BASE + '/interventions' + cmpUrl)
    await page.waitForTimeout(3000)
  }
  await page.getByTestId('scrub').fill('48')
  await page.waitForTimeout(1500)
  await shot('05-interventions')
  await page.getByTestId('toggle-diff').click()
  await page.waitForTimeout(1500)
  await shot('06-difference')
  await page.goto(BASE + '/satellite')
  await page.waitForTimeout(3000)
  await shot('07-satellite')
  await page.goto(BASE + '/field')
  await page.waitForTimeout(3000)
  await shot('08-field')
  await page.goto(BASE + '/mission')
  await page.waitForTimeout(2500)
  await page.getByTestId('open-commander').click()
  await page.waitForTimeout(1000)
  await shot('09-commander')
  await ctx.close()
}
console.log(problems.length ? problems.join('\n') : 'no page errors')
await browser.close()
