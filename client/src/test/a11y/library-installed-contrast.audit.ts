import { expect, test } from '@playwright/test'
import { mockApp, themes, widths } from './fixtures/app'
import { measuredContrast } from './fixtures/renderedContrast'

for (const theme of themes) for (const width of widths) {
  test(`${theme} ${width}px: installed Library badges remain legible`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, theme)
      const page = await context.newPage()
      await page.goto('/#/library')
      const badges = page.locator('.source-card .installed')
      await expect(badges).toHaveCount(2)
      const results = []
      for (const translation of ['World English Bible', 'Book of Enoch']) {
        const badge = page.locator('.source-card').filter({ hasText: translation }).locator('.installed')
        await expect(badge).toHaveText('Installed')
        await badge.scrollIntoViewIfNeeded()
        await expect(badge).toBeVisible()
        results.push({ translation, ...(await measuredContrast(badge)) })
      }
      await expect(page.locator('.source-card').filter({ hasText: 'King James Version' }).locator('.installed')).toHaveCount(0)
      console.log(`${theme}/${width} Library installed badge contrast:`, JSON.stringify(results))
      for (const result of results) expect(result.ratio, JSON.stringify(result)).toBeGreaterThanOrEqual(4.5)
      mock.assertMocked()
    } finally { await context.close() }
  })
}
