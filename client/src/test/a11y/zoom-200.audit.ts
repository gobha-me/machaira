import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { audit } from './audit'
import { auditBodyText, auditFocus, auditReflow, auditSpacing } from './manualChecks'
import { variantJourneys, variantThemes, visitVariant, zoomViewport } from './fixtures/variantScreens'

test.use({ viewport: zoomViewport, deviceScaleFactor: 2, reducedMotion: 'reduce', serviceWorkers: 'block' })

test('fixed-width and clipped content fail the reflow check', async ({ page }) => {
  await page.setContent(readFileSync(new URL('./fixtures/zoom-negative.html', import.meta.url), 'utf8'))
  expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([640, 360, 2])
  const findings = await auditReflow(page)
  expect(findings.map(({ rule, node }) => [node, rule]).sort()).toEqual([
    ['#clipped', 'content-clipped'],
    ['#cropped', 'content-clipped'],
    ['#two-axis', 'two-axis-scroll'],
    ['html', 'two-axis-scroll']
  ])
  await page.locator('#two-axis, #clipped, #cropped').evaluateAll(elements => elements.forEach(el => el.remove()))
  expect(await auditReflow(page)).toEqual([
    { node: 'html', rule: 'horizontal-scroll', value: '720px content in 640px viewport' }
  ])
  await page.setViewportSize({ width: 1280, height: 720 })
  expect(await auditReflow(page)).toEqual([])

  await page.setViewportSize(zoomViewport)
  const wide = page.locator('#wide')
  await wide.evaluate(el => { (el as HTMLElement).style.width = '641px' })
  expect(await auditReflow(page)).toEqual([])
  await wide.evaluate(el => { (el as HTMLElement).style.width = '642px' })
  expect(await auditReflow(page)).toEqual([
    { node: 'html', rule: 'horizontal-scroll', value: '642px content in 640px viewport' }
  ])
})

for (const theme of variantThemes) for (const journey of variantJourneys) {
  test(`200% zoom / ${theme} / ${journey.name}`, async ({ page }, info) => {
    await visitVariant(page, theme, journey, async state => {
      const scope = { screen: state, theme, viewport: zoomViewport.width }
      const axe = await audit(page, scope, [])
      const findings = {
        axe: axe.findings.filter(finding => finding.disposition === 'new'),
        reflow: await auditReflow(page),
        bodyText: await auditBodyText(page),
        spacing: await auditSpacing(page),
        focus: await auditFocus(page)
      }
      await info.attach(state, { body: JSON.stringify({ scope, ...findings }), contentType: 'application/json' })
      for (const [check, failures] of Object.entries(findings)) {
        expect.soft(failures, `${state} / ${check}`).toEqual([])
      }
    })
  })
}
