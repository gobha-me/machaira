import { test, expect } from '@playwright/test'
import { mockApp } from './fixtures/app'
import { audit } from './audit'

test('member can hide and re-show an installed translation at 320px without removing it', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  try {
    const mock = await mockApp(context, 'paper', false, { compare: true, visibility: true })
    const page = await context.newPage()
    const settings = async (visible: boolean) => {
      await page.goto('/#/settings')
      const choice = page.getByRole('combobox', { name: 'Default translation' }).locator('option[value="KJV"]')
      await expect(choice).toHaveCount(visible ? 1 : 0)
      await expect(page.getByRole('switch', { name: /Compare.*KJV|Compare.*King James/ })).toHaveCount(visible ? 1 : 0)
    }
    const reader = async (visible: boolean) => {
      await page.goto('/#/read/WEB/Gen/1')
      await page.locator('[aria-controls="reader-translation-picker"]').click()
      const picker = page.locator('#reader-translation-picker')
      await expect(picker).toBeVisible()
      await expect(picker.getByRole('button', { name: /KJV|King James Version/ })).toHaveCount(visible ? 1 : 0)
    }
    await settings(true)
    await page.getByRole('combobox', { name: 'Default translation' }).selectOption('KJV')
    await reader(true)
    await page.goto('/#/library')
    const card = page.locator('.source-card').filter({ hasText: 'King James Version' })
    await expect(card.getByText('Installed', { exact: true })).toBeVisible()
    await card.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(card.getByText('Hidden from your reader')).toBeVisible()
    await expect(card.getByText('Installed', { exact: true })).toBeVisible()
    const result = await audit(page, { screen: 'Library hidden translation', theme: 'paper', viewport: 320 }, [])
    expect(result.findings.filter(finding => finding.disposition === 'new')).toEqual([])
    await info.attach('Hidden translation on phone', { body: await page.screenshot(), contentType: 'image/png' })
    await settings(false)
    await expect(page.getByRole('combobox', { name: 'Default translation' })).toHaveValue('')
    await expect(page.getByText(/Your saved default is not visible or installed/)).toBeVisible()
    await reader(false)
    await page.goto('/#/library')
    await card.getByRole('button', { name: 'Details' }).click()
    const drawer = page.getByRole('dialog')
    await drawer.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(drawer.getByText('Hidden from your reader. The translation remains installed for other accounts.')).toHaveCount(0)
    await settings(true)
    await expect(page.getByRole('combobox', { name: 'Default translation' })).toHaveValue('KJV')
    await reader(true)
    mock.assertMocked()
  } finally { await context.close() }
})
