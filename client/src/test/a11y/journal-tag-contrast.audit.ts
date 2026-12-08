import { expect, test } from '@playwright/test'
import { mockApp, themes, widths } from './fixtures/app'
import { measuredContrast } from './fixtures/renderedContrast'

for (const theme of themes) for (const width of widths) {
  test(`${theme} ${width}px: Journal tag text is legible in unselected and selected notes`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, theme)
      await context.route('http://127.0.0.1:4178/api/notes', async route => {
        if (route.request().method() !== 'GET') return route.fallback()
        await route.fulfill({ json: { notes: [
          { id: 'note-1', title: 'Creation reflection', body: 'A reflection on creation.', tags: ['creation'], refs: [], createdAt: 1, updatedAt: 2 },
          { id: 'note-2', title: 'Other reflection', body: 'Another note.', tags: [], refs: [], createdAt: 1, updatedAt: 1 }
        ] } })
      })
      const page = await context.newPage()
      await page.goto('/#/journal')
      const row = page.locator('.item').filter({ hasText: 'Creation reflection' })
      const badge = row.locator('.tagchip')
      await expect(badge).toHaveText('creation')
      await expect(badge).toBeVisible()
      await page.locator('.item').filter({ hasText: 'Other reflection' }).click()
      await expect(row).not.toHaveClass(/\bactive\b/)
      await page.mouse.move(0, 0)
      const unselected = await measuredContrast(badge)
      await row.click()
      await expect(row).toHaveClass(/\bactive\b/)
      await page.mouse.move(0, 0)
      const selected = await measuredContrast(badge)
      console.log(`${theme}/${width} Journal tag contrast:`, JSON.stringify({ unselected, selected }))
      expect(unselected.ratio, JSON.stringify(unselected)).toBeGreaterThanOrEqual(4.5)
      expect(selected.ratio, JSON.stringify(selected)).toBeGreaterThanOrEqual(4.5)
      mock.assertMocked()
    } finally { await context.close() }
  })
}
