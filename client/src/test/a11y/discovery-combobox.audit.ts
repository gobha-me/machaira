import { expect, test, type Locator } from '@playwright/test'
import { mockApp } from './fixtures/app'

async function expectVisibleActive(input: Locator, listbox: Locator, id: string) {
  await expect(input).toBeFocused()
  const activeId = await input.getAttribute('aria-activedescendant')
  expect(activeId).toBeTruthy()
  const active = listbox.locator(`[id="${activeId}"]`)
  await expect(active).toContainText(id)
  const isVisible = await active.evaluate(option => {
    const list = option.closest('[role="listbox"]')!
    const optionBox = option.getBoundingClientRect()
    const listBox = list.getBoundingClientRect()
    const visibleTop = listBox.top + list.clientTop
    return optionBox.top >= visibleTop - 1 && optionBox.bottom <= visibleTop + list.clientHeight + 1
  })
  expect(isVisible, `${id} should be within the popup's visible area`).toBe(true)
}

test('provider discovery keeps long-list navigation visible and Tabs directly between fields', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })
  try {
    const mock = await mockApp(context, 'paper', false, { role: 'admin' })
    const page = await context.newPage()
    const models = Array.from({ length: 24 }, (_, i) => ({
      id: `model-${String(i).padStart(2, '0')}`,
      name: `Model ${String(i).padStart(2, '0')}`,
      compatibility: i < 14 ? 'confirmed' : 'unknown', capabilities: ['tts']
    }))
    await page.route('**/api/providers/discover', route => route.fulfill({
      json: { supported: true, source: 'openai-compatible', cached: false, fetchedAt: 1, truncated: false, models, voices: [] }
    }))
    await page.goto('/#/settings')
    const load = page.locator('#tts-local-discovery')
    const input = page.getByRole('combobox', { name: 'Local TTS model' })
    const before = page.locator('#tts-local-base-url')
    const after = page.getByRole('combobox', { name: 'Local TTS voice' })
    await load.click()
    await expect(load).toHaveText('Refresh models')
    await input.focus()
    const listbox = page.getByRole('listbox')
    await expect(listbox.getByRole('option')).toHaveCount(24)
    expect(await listbox.evaluate(list => list.scrollHeight > list.clientHeight)).toBe(true)
    for (let i = 0; i < 24; i++) {
      await input.press('ArrowDown')
      await expectVisibleActive(input, listbox, `model-${String(i).padStart(2, '0')}`)
    }
    await input.press('ArrowDown')
    await expectVisibleActive(input, listbox, 'model-00')
    await input.press('ArrowUp')
    await expectVisibleActive(input, listbox, 'model-23')
    await input.press('Enter')
    await expect(input).toHaveValue('model-23')
    await expect(listbox).toHaveCount(0)
    await expect(input).toBeFocused()

    // Reopen without applying the active option. Neither group may get Tab focus.
    await input.press('ArrowDown')
    await expect(listbox).toBeVisible()
    await input.press('Tab')
    await expect(after).toBeFocused()
    await expect(listbox).toHaveCount(0)
    await expect(input).toHaveValue('model-23')
    await after.press('Shift+Tab')
    await expect(input).toBeFocused()
    await expect(listbox).toBeVisible()
    await input.press('Shift+Tab')
    await expect(before).toBeFocused()
    await expect(listbox).toHaveCount(0)
    await expect(input).toHaveValue('model-23')

    // Filtering, pointer selection (confirmed group), and manual commit retain their contract.
    await input.focus()
    await input.fill('Model 03')
    await expect(listbox.getByRole('option')).toHaveCount(1)
    await listbox.getByRole('option').click()
    await expect(input).toHaveValue('model-03')
    await expect(input).toBeFocused()
    await expect(listbox).toHaveCount(0)
    await input.fill('Model 20')
    await expect(listbox.getByRole('option')).toHaveCount(1)
    await listbox.getByRole('option').click()
    await expect(input).toHaveValue('model-20')
    await expect(input).toBeFocused()
    await input.fill('Model 02')
    await input.press('ArrowDown')
    await expectVisibleActive(input, listbox, 'model-02')
    await input.press('Enter')
    await expect(input).toHaveValue('model-02')
    await input.fill('  custom-model  ')
    await expect(listbox).toContainText('No loaded option matches')
    await input.press('Tab')
    await expect(after).toBeFocused()
    await expect(input).toHaveValue('custom-model')
    await expect(listbox).toHaveCount(0)
    mock.assertMocked()
  } finally { await context.close() }
})
