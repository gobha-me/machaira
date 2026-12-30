import { expect, test } from '@playwright/test'
import { mockApp, themes, widths } from './fixtures/app'
import { measuredContrast } from './fixtures/renderedContrast'

for (const theme of themes) for (const width of widths) {
  test(`${theme} ${width}px: available and installed Library drawer text remains legible`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, theme, false, { role: 'admin' })
      const page = await context.newPage()
      await page.goto('/#/library')
      const results = []
      for (const translation of ['King James Version', 'World English Bible']) {
        await page.locator('.source-card').filter({ hasText: translation }).getByRole('button', { name: 'Details' }).click()
        const drawer = page.getByRole('dialog', { name: translation })
        const title = drawer.getByRole('heading', { name: translation })
        const about = drawer.locator('p:not([class])')
        const metadata = drawer.locator('dd')
        const coverage = drawer.locator('.coverage > span')
        await expect(title).toBeVisible()
        await expect(about).toBeVisible()
        await expect(metadata).toHaveCount(6)
        await expect(coverage).toHaveCount(1)
        const groups = { title: [title], about: [about], metadata: await metadata.all(), coverage: await coverage.all() }
        for (const [type, labels] of Object.entries(groups)) for (const label of labels) {
          await expect(label).toBeVisible()
          results.push({ translation, type, ...(await measuredContrast(label)) })
        }
        if (translation === 'World English Bible') {
          const aiLabel = drawer.locator('.ai-toggle strong')
          await expect(aiLabel).toBeVisible()
          results.push({ translation, type: 'AI eligibility', ...(await measuredContrast(aiLabel)) })
        }
        await drawer.getByRole('button', { name: 'Close details' }).click()
      }
      const colors = [...new Map(results.map(result => [`${result.type}:${result.foreground}:${result.background}`, {
        type: result.type, foreground: result.foreground, background: result.background, ratio: result.ratio
      }])).values()]
      console.log(`${theme}/${width} Library drawer foreground and background:`, JSON.stringify(colors))
      for (const result of results) expect(result.ratio, JSON.stringify(result)).toBeGreaterThanOrEqual(4.5)
      mock.assertMocked()
    } finally { await context.close() }
  })
}
