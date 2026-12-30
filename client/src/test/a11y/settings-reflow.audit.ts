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

for (const { width, zoom } of [{ width: 320, zoom: 1 }, { width: 640, zoom: 2 }]) {
  test(`Shared embedder administration fits at ${width}px and ${zoom * 100}% zoom`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, 'paper', false, { role: 'admin' })
      const page = await context.newPage()
      await page.goto('/#/settings')
      await page.evaluate(scale => { document.documentElement.style.zoom = String(scale) }, zoom)
      const preferences = page.getByRole('tab', { name: 'Preferences' })
      const administration = page.getByRole('tab', { name: 'Administration' })
      const provider = page.getByLabel('Embedding provider', { exact: true })
      await expect(provider).toBeHidden()
      await preferences.focus()
      await page.keyboard.press('ArrowRight')
      await expect(administration).toBeFocused()
      await expect(administration).toHaveAttribute('aria-selected', 'true')

      const panel = page.getByRole('tabpanel', { name: 'Administration' })
      await expect(panel.getByRole('heading', { name: 'Shared semantic search' })).toBeVisible()
      await expect(provider).toBeVisible()
      await expect(panel.locator('.semantic-job-status > span:first-child')).toContainText('Ready')
      await expect(panel.getByRole('button', { name: 'Rebuild', exact: true })).toBeVisible()
      const card = panel.locator('.card').filter({ has: provider })
      expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      mock.assertMocked()
    } finally { await context.close() }
  })
}

test('Storage rows and keyboard confirmation fit at 320px', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 640 } })
  try {
    const mock = await mockApp(context, 'paper', false, { role: 'admin' })
    const page = await context.newPage()
    const module = 'Translation'.repeat(11)
    const voices = [{ voice: 'voice'.repeat(40), bytes: 1_000_000 }]
    await page.route('**/api/tts/cache', route => route.fulfill({ json: {
      enabled: false, totalBytes: 1_000_000, voices, translations: [{ module, bytes: 1_000_000, voices }]
    } }))
    await page.goto('/#/settings')
    await page.getByRole('tab', { name: 'Administration' }).click()
    const storage = page.getByRole('region', { name: 'Storage' })
    const clear = storage.getByRole('button', { name: `Clear ${module} audio` })
    await expect(clear).toBeEnabled()
    await clear.focus()
    expect(await storage.evaluate(element => Array.from(element.querySelectorAll('.row, button, li')).every(child => {
      const bounds = child.getBoundingClientRect()
      return bounds.left >= 0 && bounds.right <= window.innerWidth && child.scrollWidth <= child.clientWidth + 1
    }))).toBe(true)

    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: `Clear ${module} audio?` })
    const cancel = dialog.getByRole('button', { name: 'Cancel' })
    await expect(cancel).toBeFocused()
    await expect(dialog).toHaveAccessibleDescription(
      'This removes audio used only by this translation. Audio will be generated again the next time anyone plays it.'
    )
    expect(await dialog.locator('.storage-dialog').evaluate(element => {
      const bounds = element.getBoundingClientRect()
      return bounds.left >= 0 && bounds.right <= window.innerWidth && element.scrollWidth <= element.clientWidth + 1
    })).toBe(true)
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('button', { name: 'Clear', exact: true })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(cancel).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(clear).toBeFocused()
    mock.assertMocked()
  } finally { await context.close() }
})
