import { expect, test } from '@playwright/test'
import { auditFocus, auditSpacing } from './manualChecks'
import { mockApp, themes, widths } from './fixtures/app'

for (const theme of themes) for (const width of widths) {
  test(`Settings theme choices and visible status reflow at ${theme}/${width}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, theme)
      const page = await context.newPage()
      await page.goto('/#/settings')
      await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
      for (const label of ['Paper', 'Cream', 'Soft blue', 'Ink']) {
        await expect(page.getByRole('button', { name: new RegExp(label + '$') })).toBeVisible()
      }
      const passwordHint = page.locator('.password-form .row-sub')
      await expect(passwordHint).toBeVisible()
      await expect(passwordHint).toHaveCSS('font-size', '16px')
      const status = page.locator('.semantic-job-status > span:first-child')
      const live = page.locator('.semantic-live[aria-live="polite"]')
      await expect(status).toBeVisible()
      await expect(status).toContainText('Ready')
      await expect(live).toContainText('Ready')
      expect(await live.evaluate(el => {
        const css = getComputedStyle(el)
        const rect = el.getBoundingClientRect()
        return css.position === 'absolute' && css.clipPath === 'inset(50%)' && rect.width <= 1 && rect.height <= 1
      }), 'Live announcement remains intentionally hidden rather than losing visible text').toBe(true)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      expect.soft(await auditSpacing(page), 'Visible text must not clip or overlap under WCAG spacing').toEqual([])
      expect(await auditFocus(page), 'Every focused Settings control must have visible, unobscured focus').toEqual([])
      mock.assertMocked()
    } finally { await context.close() }
  })
}
