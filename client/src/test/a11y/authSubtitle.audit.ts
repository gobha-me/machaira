import { expect, test } from '@playwright/test'

for (const state of ['anonymous', 'bootstrap']) {
  test(`auth subtitle renders at 16px on a narrow screen (${state})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 })
    await page.route('**/api/auth/status', route => route.fulfill({ json: { state } }))
    await page.goto('/')
    const subtitle = page.locator('.auth-card h1 + p')
    await expect(subtitle).toHaveCSS('font-size', '16px')
    await expect(subtitle).toBeInViewport({ ratio: 1 })
  })
}
