import { expect, test } from '@playwright/test'
import { mockApp } from './fixtures/app'

for (const width of [390, 1280]) {
  test(`disconnected partner opens the provider section directly at ${width}px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, 'paper', false, { role: 'admin' })
      const page = await context.newPage()
      await page.goto('/#/read/WEB/Gen/1')
      await expect(page.locator('[data-verse="1"]').first()).toBeVisible()
      await page.keyboard.press('Control+Shift+Y')
      await expect(page.getByText('Study Partner is unavailable')).toBeVisible()
      await page.getByRole('button', { name: 'Open Settings →' }).click()
      await expect(page).toHaveURL(/#\/settings$/)
      await expect(page.locator('#study-partner')).toHaveCount(0)
      const heading = page.locator('#study-partner-admin-settings')
      await expect(heading).toBeFocused()
      await expect(heading).toBeInViewport()
      await page.keyboard.press('Tab')
      await expect(page.locator('#study-provider-kind')).toBeFocused()

      // A second link click while already in Settings must still scroll and focus.
      await page.getByRole('heading', { name: 'Settings', exact: true }).scrollIntoViewIfNeeded()
      await page.keyboard.press('Control+Shift+Y')
      await page.getByRole('button', { name: 'Open Settings →' }).click()
      await expect(page.locator('#study-partner')).toHaveCount(0)
      await expect(heading).toBeFocused()
      await expect(heading).toBeInViewport()
      mock.assertMocked()
    } finally { await context.close() }
  })
}
