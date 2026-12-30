import { expect, test, type Page } from '@playwright/test'
import { auditFocus } from './manualChecks'
import { mockApp } from './fixtures/app'

async function expectVisibleFocus(page: Page) {
  const findings = await auditFocus(page)
  expect(findings.filter(f => f.rule === 'focus-indicator')).toEqual([])
}

for (const theme of ['paper', 'ink'] as const) {
  for (const width of [320, 1280]) {
    test(`form controls and journal graph show keyboard focus at ${theme}/${width}`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
      try {
        const mock = await mockApp(context, theme, false, { role: 'admin' })
        const page = await context.newPage()
        await page.goto('/#/settings')
        const preferences = page.getByRole('tabpanel', { name: 'Preferences' })
        await expect(preferences).toBeVisible()
        await expect(page.locator('#embedding-provider-batch-size')).toBeHidden()
        await expectVisibleFocus(page)
        await page.getByRole('tab', { name: 'Administration' }).click()
        const administration = page.getByRole('tabpanel', { name: 'Administration' })
        await expect(administration.locator('#embedding-provider-batch-size')).toBeVisible()
        await expect(administration.locator('#study-provider-base-url')).toBeVisible()
        await expectVisibleFocus(page)
        await page.goto('/#/search')
        const query = page.getByRole('textbox', { name: 'Search words or phrases' })
        await query.fill('light')
        await query.press('Enter')
        await expect(page.locator('.count')).toContainText('Showing 2 results')
        await expectVisibleFocus(page)
        await page.getByRole('button', { name: 'By meaning', exact: true }).click()
        await expect(page.locator('.count')).toContainText('top 50 corpus matches')
        await expectVisibleFocus(page)
        await page.goto('/#/journal')
        await page.locator('.item').filter({ hasText: 'Creation reflection' }).click()
        await expect(page.locator('.title-input')).toHaveValue('Creation reflection')
        await expect(page.locator('svg .node[tabindex]')).toHaveCount(2)
        await expectVisibleFocus(page)
        mock.assertMocked()
      } finally { await context.close() }
    })
  }
}

test('signed-out form uses a changed visible keyboard outline', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 } })
  try {
    const mock = await mockApp(context, 'paper', true, { startAnonymous: true })
    const page = await context.newPage()
    await page.goto('/#/read/WEB/Gen/1')
    await expect(page.getByLabel('Username', { exact: true })).toBeVisible()
    await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
    await expectVisibleFocus(page)
    mock.assertMocked()
  } finally { await context.close() }
})
