import { expect, test, type Locator } from '@playwright/test'
import { mockApp } from './fixtures/app'

async function expectSize(element: Locator, pixels: number) {
  await expect(element).toBeVisible()
  await expect.poll(() => element.evaluate(node => parseFloat(getComputedStyle(node).fontSize)))
    .toBeCloseTo(pixels, 1)
}

for (const { width, studyBase } of [{ width: 1280, studyBase: 20 }, { width: 390, studyBase: 18 }]) {
  test(`scripture text size scales Study passage and Compare at ${width}px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, 'paper', false, { compare: true })
      const page = await context.newPage()
      await page.goto('/#/study')
      const passage = page.locator('[data-passage-context] .cverse').first()
      const compared = page.locator('.cp-list.page .cp-verse')
      await expect(compared).toHaveCount(2)
      await expectSize(passage, studyBase)
      await expectSize(compared.first(), 16.5)
      await expectSize(compared.last(), 16.5)

      await page.goto('/#/settings')
      const increase = page.getByRole('button', { name: 'Increase scripture text size' })
      for (let i = 0; i < 8; i++) await increase.click()
      await expect(page.locator('html')).toHaveCSS('--vs', '1.4')

      await page.goto('/#/study')
      await expectSize(passage, studyBase * 1.4)
      await expectSize(compared.first(), 16.5 * 1.4)
      await expectSize(compared.last(), 16.5 * 1.4)
      await page.goto('/#/read/WEB/Gen/1')
      await expectSize(page.locator('.verses .verse').first(), 28)
      mock.assertMocked()
    } finally { await context.close() }
  })
}
