import { expect, test } from '@playwright/test'
import { mockApp } from './fixtures/app'

for (const scenario of ['mobile shortcut', 'desktop breakpoint'] as const) {
  test(`foreground modal owns focus and Escape: ${scenario}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: scenario === 'mobile shortcut' ? 390 : 1280, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, 'paper')
      const page = await context.newPage()
      await page.goto('/#/library')
      const opener = page.locator('.source-card').filter({ hasText: 'World English Bible' }).getByRole('button', { name: 'Details' })
      if (scenario === 'desktop breakpoint') {
        await page.getByRole('button', { name: 'Study partner', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Close study partner' })).toBeVisible()
      }
      await opener.click()
      const lower = page.locator('[role="dialog"]').filter({ has: page.getByRole('heading', { name: 'World English Bible', exact: true, includeHidden: true }) })
      await expect(lower).toBeVisible()
      const close = lower.locator('[aria-label="Close details"]')
      await expect(close).toBeFocused()
      if (scenario === 'mobile shortcut') await page.keyboard.press('Control+Shift+Y')
      else await page.setViewportSize({ width: 390, height: 900 })
      const upper = page.getByRole('dialog', { name: 'Study partner' })
      await expect(upper).toBeVisible()
      await expect(page.locator('[role="dialog"]')).toHaveCount(2)
      await expect(lower).toHaveAttribute('inert', '')
      await expect(lower).toHaveAttribute('aria-hidden', 'true')
      await expect(upper.getByRole('button', { name: 'History', exact: true })).toBeFocused()
      // Both Tab directions must stay in the foreground, never the lower dialog or app.
      await page.keyboard.press('Shift+Tab')
      expect(await upper.evaluate(element => element.contains(document.activeElement))).toBe(true)
      await page.keyboard.press('Tab')
      expect(await upper.evaluate(element => element.contains(document.activeElement))).toBe(true)
      await page.keyboard.press('Escape')
      await expect(upper).toHaveCount(0)
      await expect(lower).toBeVisible()
      await expect(lower).not.toHaveAttribute('inert', '')
      await expect(close).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(page.locator('[role="dialog"]')).toHaveCount(0)
      await expect(page.locator('#app')).not.toHaveAttribute('inert', '')
      await expect(page.locator('#app')).not.toHaveAttribute('aria-hidden', 'true')
      await expect(opener).toBeFocused()
      mock.assertMocked()
    } finally { await context.close() }
  })
}

test('More sheet resumes only after the foreground partner closes', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 900 }, reducedMotion: 'reduce' })
  try {
    const mock = await mockApp(context, 'paper')
    const page = await context.newPage()
    await page.goto('/#/library')
    const opener = page.getByRole('button', { name: 'More', exact: true })
    await opener.click()
    const lower = page.locator('[role="dialog"]').filter({ has: page.getByRole('heading', { name: 'More', exact: true, includeHidden: true }) })
    await expect(lower).toBeVisible()
    const previousFocus = await lower.evaluate(element => element.contains(document.activeElement))
    expect(previousFocus).toBe(true)
    await page.keyboard.press('Control+Shift+Y')
    const partner = page.getByRole('dialog', { name: 'Study partner' })
    await expect(partner).toBeVisible()
    await expect(lower).toHaveAttribute('inert', '')
    await page.keyboard.press('Escape')
    await expect(partner).toHaveCount(0)
    await expect(lower).not.toHaveAttribute('inert', '')
    expect(await lower.evaluate(element => element.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('Escape')
    await expect(lower).toHaveCount(0)
    await expect(opener).toBeFocused()
    await expect(page.locator('#app')).not.toHaveAttribute('inert', '')
    mock.assertMocked()
  } finally { await context.close() }
})
