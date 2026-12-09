import { test, expect } from '@playwright/test'
import { mockApp } from './fixtures/app'

test('Dyslexia-friendly preset is operable on a 320px phone', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  try {
    const mock = await mockApp(context, 'paper', false)
    const page = await context.newPage()
    await page.goto('/#/settings')
    const preset = page.getByRole('switch', { name: 'Dyslexia-friendly', exact: true })
    await expect(preset).toBeVisible()
    await expect(preset).toHaveAttribute('aria-checked', 'false')
    await preset.press('Space')
    await expect(preset).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'cream')
    await expect(page.locator('html')).toHaveAttribute('data-reader-font', 'atkinson')
    await expect(page.getByRole('switch', { name: 'Extra letter and word spacing' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('#reader-line-height')).toHaveValue('2')
    await preset.scrollIntoViewIfNeeded()
    await info.attach('Dyslexia-friendly preset at 320px', { body: await page.screenshot(), contentType: 'image/png' })
    await page.locator('#reader-line-height').selectOption('1.7')
    await expect(preset).toHaveAttribute('aria-checked', 'false')
    await expect(page.locator('html')).toHaveAttribute('data-reader-font', 'atkinson')
    await expect(page.locator('#reader-line-height')).toHaveValue('1.7')
    mock.assertMocked()
  } finally { await context.close() }
})
