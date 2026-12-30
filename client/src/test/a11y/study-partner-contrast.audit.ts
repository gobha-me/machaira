import { expect, test } from '@playwright/test'
import { mockApp, themes, widths } from './fixtures/app'
import { measuredContrast } from './fixtures/renderedContrast'

for (const theme of themes) for (const width of widths) {
  test(`${theme} ${width}px: Study partner titles use readable foreground on the rendered card`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, theme)
      const page = await context.newPage()
      await page.goto('/#/read/WEB/Gen/1')
      await expect(page.getByRole('heading', { name: 'Genesis 1' })).toBeVisible()
      await page.getByRole('button', { name: 'Study partner', exact: true }).click()
      const title = page.locator('#study-partner-title')
      const emptyTitle = page.locator('#study-partner .dn-title')
      await expect(title).toBeVisible()
      await expect(emptyTitle).toHaveText('Study Partner is unavailable')
      const measurements = await Promise.all([title, emptyTitle].map(measuredContrast))
      console.log(`${theme}/${width} Study partner foreground and background:`, JSON.stringify(measurements))
      for (const measurement of measurements) {
        expect(measurement.ratio, JSON.stringify(measurement)).toBeGreaterThanOrEqual(4.5)
      }
      mock.assertMocked()
    } finally { await context.close() }
  })
}
