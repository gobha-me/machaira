import { expect, test } from '@playwright/test'
import { auditSpacing } from './manualChecks'
import { mockApp, themes, widths } from './fixtures/app'

for (const theme of themes) for (const width of widths) {
  test(`Search status and general-book entry labels reflow at ${theme}/${width}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, theme)
      const page = await context.newPage()
      await page.goto('/#/search')
      const query = page.getByRole('textbox', { name: 'Search words or phrases' })
      await query.fill('light')
      await query.press('Enter')
      await expect(page.locator('.count')).toContainText('Showing 2 results')
      const live = page.locator('.semantic-live[aria-live="polite"]')
      const visibleStatus = page.locator('.status[role="status"]')
      await expect(visibleStatus).toBeVisible()
      await expect(visibleStatus).toContainText('Ready · Last rebuild failed: Fixture rebuild failed.')
      await expect(live).toContainText('Ready')
      expect(await live.evaluate(el => {
        const css = getComputedStyle(el)
        const rect = el.getBoundingClientRect()
        return css.position === 'absolute' && css.clipPath === 'inset(50%)' && rect.width <= 1 && rect.height <= 1
      })).toBe(true)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      expect.soft(await auditSpacing(page), 'Exact search visible text').toEqual([])
      await page.getByRole('button', { name: 'By meaning', exact: true }).click()
      await expect(page.locator('.count')).toContainText('top 50 corpus matches')
      expect.soft(await auditSpacing(page), 'Meaning search visible text').toEqual([])
      await page.locator('.result').filter({ hasText: 'Enoch chapter 1' }).click()
      await expect(page.getByRole('heading', { name: 'Enoch chapter 1' })).toBeVisible()
      const next = page.getByRole('button', { name: /^Next entry/ })
      await expect(next).toBeEnabled()
      expect.soft(await auditSpacing(page), 'General-book navigation labels must reflow').toEqual([])
      await next.click()
      await expect(page.getByRole('heading', { name: 'Enoch chapter 2' })).toBeVisible()
      mock.assertMocked()
    } finally { await context.close() }
  })
}
