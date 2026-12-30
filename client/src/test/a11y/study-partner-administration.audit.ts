import { expect, test } from '@playwright/test'
import { mockApp } from './fixtures/app'

test('a member can use Study Partner without accessing provider settings', async ({ context, page }) => {
  const mock = await mockApp(context, 'paper')
  await page.route('**/api/ai/provider', route => route.fulfill({ json: { available: true } }))
  await page.goto('/#/settings')
  await expect(page.getByRole('tab', { name: 'Preferences' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Administration', includeHidden: true })).toHaveCount(0)
  await expect(page.getByText('Draw on the apocrypha', { exact: true })).toBeVisible()
  await expect(page.locator('#study-provider-base-url, #study-provider-model, #study-provider-api-key')).toHaveCount(0)
  await page.goto('/#/read/WEB/Gen/1')
  await page.getByRole('button', { name: 'Study partner', exact: true }).click()
  await expect(page.getByPlaceholder('Ask about Genesis 1')).toBeEnabled()
  mock.assertMocked()
})

test('an administrator can navigate and save the shared provider at narrow widths and enlarged text', async ({ context, page }) => {
  const mock = await mockApp(context, 'paper', false, { role: 'admin' })
  await page.setViewportSize({ width: 320, height: 900 })
  await page.goto('/#/settings')
  const preset = page.getByRole('switch', { name: 'Dyslexia-friendly' })
  await preset.press('Space')
  await expect(preset).toHaveAttribute('aria-checked', 'true')
  const preferences = page.getByRole('tab', { name: 'Preferences' })
  const administration = page.getByRole('tab', { name: 'Administration' })
  await expect(preferences).toHaveAttribute('aria-selected', 'true')
  await expect(administration).toHaveAttribute('tabindex', '-1')
  await preferences.focus()
  await page.keyboard.press('ArrowRight')
  await expect(administration).toBeFocused()
  await expect(administration).toHaveAttribute('aria-selected', 'true')
  await expect(administration).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Home')
  await expect(preferences).toBeFocused()
  await page.keyboard.press('End')
  await expect(administration).toBeFocused()

  const panel = page.getByRole('tabpanel', { name: 'Administration' })
  await expect(panel.getByText('Applies to all users')).toBeVisible()
  for (const fontSize of ['100%', '200%']) {
    await page.evaluate(size => { document.documentElement.style.fontSize = size }, fontSize)
    for (const id of ['study-provider-kind', 'study-provider-base-url', 'study-provider-model', 'study-provider-api-key']) {
      const input = panel.locator('#' + id)
      await expect(input).toBeVisible()
      const box = await input.boundingBox()
      expect(box!.x, id).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width, id).toBeLessThanOrEqual(320)
    }
  }

  const endpoint = 'https://provider.invalid/v1'
  const key = 'fixture-key'
  let saved: unknown
  await page.route('**/api/ai/provider', async route => {
    if (route.request().method() !== 'PUT') return route.fallback()
    saved = route.request().postDataJSON()
    await route.fulfill({ json: {
      provider: { kind: 'openai-compatible', baseUrl: endpoint, model: 'fixture-chat', hasApiKey: true }
    } })
  })
  await panel.getByLabel('Base URL', { exact: true }).fill(endpoint)
  await panel.getByRole('combobox', { name: 'Study partner model' }).fill('fixture-chat')
  await panel.locator('#study-provider-api-key').fill(key)
  await panel.getByRole('button', { name: 'Save provider' }).click()
  await expect(panel.getByText('Provider saved for everyone')).toBeVisible()
  expect(saved).toEqual({ kind: 'openai-compatible', baseUrl: endpoint, model: 'fixture-chat', apiKey: key })
  await expect(panel.locator('#study-provider-api-key')).toHaveValue('')
  mock.assertMocked()
})
