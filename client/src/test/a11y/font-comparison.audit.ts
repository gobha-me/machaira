import { expect, test, type Locator } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { mockApp } from './fixtures/app'

const verse = 'Your word is a lamp to my feet, and a light for my path.'
const labels = ['Default', 'Atkinson Hyperlegible', 'OpenDyslexic', 'Lexend']

async function assertTarget(button: Locator) {
  const box = (await button.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  await button.press('Tab')
  await button.page().keyboard.press('Shift+Tab')
  await expect(button).toBeFocused()
  const focus = await button.evaluate(el => {
    const css = getComputedStyle(el)
    return css.outlineStyle !== 'none' && parseFloat(css.outlineWidth) >= 2
  })
  expect(focus).toBe(true)
}

for (const surface of ['Settings', 'first setup'] as const) {
  test(`${surface} compares readable cards inline and keeps controls reachable at 320px and 640px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, 'paper', surface === 'first setup')
      const page = await context.newPage()
      await page.goto('/#/settings')
      if (surface === 'first setup') {
        await page.getByLabel('Temporary password').fill('fixture temporary password')
        await page.getByLabel('New password', { exact: true }).fill('fixture permanent password')
        await page.getByLabel('Confirm new password').fill('fixture permanent password')
        await page.getByRole('button', { name: 'Save new password' }).click()
        await page.getByRole('button', { name: 'Next' }).click()
        await expect(page.getByRole('heading', { name: 'Text size and font' })).toBeVisible()
      } else {
        await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
      }

      const group = page.getByRole('group', { name: 'Reader font' })
      const hear = page.getByRole('button', { name: 'Hear this verse' })
      await expect(group.getByRole('button')).toHaveCount(4)
      const cards = await group.getByRole('button').all()
      const samples = await group.locator('.font-sample').all()
      expect(samples).toHaveLength(4)
      for (const [index, card] of cards.entries()) {
        await expect(group.locator('.font-name').nth(index)).toHaveText(labels[index]!)
        await expect(card).toHaveAccessibleName(labels[index]!)
        await expect(card).toHaveAccessibleDescription(verse)
        await expect(samples[index]!).toHaveText(verse)
        await expect(samples[index]!).toHaveCSS('font-family', new RegExp(index ? labels[index]! : 'Newsreader'))
      }
      await expect(hear).toBeVisible()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))

      for (const width of [320, 639, 640, 1280]) {
        await page.setViewportSize({ width, height: 640 })
        const rects = await Promise.all(cards.map(card => card.boundingBox()))
        const groupBox = (await group.boundingBox())!
        for (const rect of rects) {
          expect(rect!.x).toBeGreaterThanOrEqual(0)
          expect(rect!.x + rect!.width).toBeLessThanOrEqual(width)
          expect(rect!.width).toBeGreaterThanOrEqual(44)
          expect(rect!.height).toBeGreaterThanOrEqual(44)
        }
        if (width < 640) {
          for (const [index, rect] of rects.entries()) {
            expect(rect!.width).toBeCloseTo(groupBox.width, 0)
            if (index) expect(rect!.y).toBeGreaterThanOrEqual(rects[index - 1]!.y + rects[index - 1]!.height)
          }
        } else {
          expect(rects[0]!.y).toBe(rects[1]!.y)
          expect(rects[2]!.y).toBe(rects[3]!.y)
          expect(rects[1]!.x).toBeGreaterThanOrEqual(rects[0]!.x + rects[0]!.width)
          expect(rects[2]!.y).toBeGreaterThanOrEqual(rects[0]!.y + rects[0]!.height)
        }
      }

      await page.setViewportSize({ width: 320, height: 640 })
      for (const card of cards) await assertTarget(card)
      await assertTarget(hear)
      const lexendSample = samples[3]!
      await lexendSample.scrollIntoViewIfNeeded()
      const sampleBox = (await lexendSample.boundingBox())!
      await page.mouse.click(sampleBox.x + sampleBox.width / 2, sampleBox.y + sampleBox.height / 2)
      await expect(cards[3]!).toHaveAttribute('aria-pressed', 'true')
      const selected = cards[2]!
      const selectedCard = group.locator('.font-option').nth(2)
      await selected.press('Space')
      await expect(selected).toHaveAttribute('aria-pressed', 'true')
      await expect(selectedCard).toContainText('Selected')
      await expect(selectedCard).toContainText('✓')
      await expect(selectedCard.getByText('Selected', { exact: true })).toHaveCSS('font-weight', /^(700|800|900)$/)
      await expect(selected).toHaveCSS('border-top-style', 'solid')
      const selectedWidth = await selected.evaluate(el => parseFloat(getComputedStyle(el).borderTopWidth))
      expect(selectedWidth).toBeGreaterThan(await cards[0]!.evaluate(el => parseFloat(getComputedStyle(el).borderTopWidth)))
      await expect(group.locator('[aria-pressed="true"]')).toHaveCount(1)
      await expect(group.getByText('Selected', { exact: true })).toHaveCount(1)
      const results = await new AxeBuilder({ page }).include('.font-comparison').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
      expect(results.violations).toEqual([])
      if (surface === 'first setup') {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
        await assertTarget(page.getByRole('button', { name: 'Next' }))
        await assertTarget(page.getByRole('button', { name: 'Skip' }))
        await page.getByRole('button', { name: 'Next' }).click()
        await expect(page.getByRole('heading', { name: 'Which read-aloud voice?' })).toBeVisible()
        await page.getByRole('button', { name: 'Finish and read' }).click()
        await expect(page.getByRole('heading', { name: 'Genesis 1', exact: true })).toBeVisible()
      } else {
        await expect(page.locator('html')).toHaveAttribute('data-reader-font', 'opendyslexic')
      }
      mock.assertMocked()
    } finally { await context.close() }
  })
}
