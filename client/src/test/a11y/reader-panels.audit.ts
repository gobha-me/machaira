import { expect, test } from '@playwright/test'
import { mockApp, themes, widths } from './fixtures/app'
import { auditFocus } from './manualChecks'

for (const theme of themes) {
  for (const width of widths) {
    test(`reader panels keep keyboard focus visible at ${width}px in ${theme}`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 900 })
      const mock = await mockApp(context, theme)
      await page.goto('/#/read/WEB/Gen/1')
      const verse = page.getByRole('button', { name: 'Select verse 1', exact: true })
      await expect(verse).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))

      for (const id of ['reader-book-picker', 'reader-translation-picker']) {
        const trigger = page.locator(`[aria-controls="${id}"]`)
        const panel = page.locator(`#${id}`)
        await trigger.press('Enter')
        await expect(panel).toBeVisible()
        expect(await auditFocus(page), id).toEqual([])
        await expect(panel).toBeHidden()
        await trigger.click()
        if (id === 'reader-book-picker') {
          await panel.locator('.chapter-cell.active').hover()
          expect(await auditFocus(page), 'active chapter hover').toEqual([])
          await expect(panel).toBeHidden()
          await trigger.click()
        }
        await trigger.press('Tab')
        await expect(panel.locator('button').first()).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(panel).toBeHidden()
        await expect(trigger).toBeFocused()
      }

      const toolbar = page.getByRole('toolbar', { name: 'Passage actions' })
      await verse.press('Shift+F10')
      await expect(toolbar.locator('button').first()).toBeFocused()
      expect(await auditFocus(page), 'passage actions').toEqual([])
      await page.keyboard.press('Shift+Tab')
      await expect(toolbar.getByRole('button', { name: 'Note' })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(toolbar).toBeHidden()
      await expect(verse).toBeFocused()
      await verse.press('Shift+F10')
      await toolbar.getByRole('button', { name: 'Connections' }).press('Enter')
      await expect(page.locator('.connections-panel')).toContainText('Genesis 1:3')
      expect(await auditFocus(page), 'connections').toEqual([])
      await page.keyboard.press('Escape')
      await expect(verse).toBeFocused()
      if (width === 320) {
        await expect(page.locator('#passage-tools')).toBeHidden()
        await verse.click({ button: 'right' })
        await page.keyboard.press('Tab')
        await expect(toolbar.locator('button').first()).toBeFocused()
        await toolbar.getByRole('button', { name: 'Connections' }).click()
        await expect(page.locator('.connections-panel')).toContainText('Genesis 1:3')
        const close = page.getByRole('button', { name: 'Close passage tools' })
        await close.focus()
        await page.keyboard.press('Shift+Tab')
        await expect(page.locator('#passage-tools :focus')).toHaveCount(1)
        await page.keyboard.press('Tab')
        await expect(close).toBeFocused()
      }
      mock.assertMocked()
    })
  }
}
