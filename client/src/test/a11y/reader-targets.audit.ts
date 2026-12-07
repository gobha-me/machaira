import { expect, test } from '@playwright/test'
import { mockApp } from './fixtures/app'

const targets = ['.vnum', '.noteref', '.verse-note-marker'] as const

for (const viewport of [{ width: 744, height: 1000 }, { width: 390, height: 844 }]) {
  test(`reader hit areas remain usable at ${viewport.width}×${viewport.height}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport, hasTouch: true })
    try {
      const mock = await mockApp(context, 'paper')
      const page = await context.newPage()
      await page.goto('http://127.0.0.1:4178/#/read/WEB/Gen/1')
      await expect(page.getByRole('heading', { name: 'Genesis 1', exact: true })).toBeVisible()
      await expect(page.locator('.verse-note-marker').first()).toBeVisible()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))

      for (const selector of targets) {
        const metrics = await page.locator(selector).evaluateAll(elements => elements.map(element => {
          const box = element.getBoundingClientRect()
          const pseudo = getComputedStyle(element, '::before')
          const owner = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          return {
            width: Math.max(box.width, parseFloat(pseudo.width) || 0, parseFloat(pseudo.minWidth) || 0),
            height: Math.max(box.height, parseFloat(pseudo.height) || 0, parseFloat(pseudo.minHeight) || 0),
            centered: owner === element || element.contains(owner)
          }
        }))
        expect(metrics.length, selector).toBeGreaterThan(0)
        for (const metric of metrics) {
          expect(metric.width, selector).toBeGreaterThanOrEqual(44)
          expect(metric.height, selector).toBeGreaterThanOrEqual(44)
          // Even where enlarged targets approach each other, the visible verse
          // number itself must still receive a tap intended for that verse.
          if (selector === '.vnum') expect(metric.centered, selector).toBe(true)
        }
      }

      async function verseGeometry() {
        return page.locator('.verse').evaluateAll(elements => elements.map(element => {
          const range = document.createRange()
          range.selectNodeContents(element.querySelector('[data-selection-text]')!)
          return Array.from(range.getClientRects(), rect => [rect.x, rect.y, rect.width, rect.height])
        }))
      }
      const withHitAreas = await verseGeometry()
      const disableHitAreas = await page.addStyleTag({ content: '.vnum::before, .noteref::before, .verse-note-marker::before { display: none !important; }' })
      expect(await verseGeometry(), 'Enlarged hit areas must not change the text layout').toEqual(withHitAreas)
      await disableHitAreas.evaluate(element => element.parentNode?.removeChild(element))

      const second = page.getByRole('button', { name: 'Select verse 2' })
      await second.tap()
      await expect(second).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('button', { name: 'Select verse 1' })).toHaveAttribute('aria-pressed', 'false')
      await page.getByRole('button', { name: 'Close passage tools' }).click()
      await page.getByRole('button', { name: 'Listen', exact: true }).click()
      for (const name of ['Previous verse', 'Next verse']) {
        const button = page.getByRole('button', { name })
        await expect(button).toBeVisible()
        const box = await button.boundingBox()
        expect(box!.width, name).toBeGreaterThanOrEqual(44)
        expect(box!.height, name).toBeGreaterThanOrEqual(44)
      }
      mock.assertMocked()
    } finally {
      await context.close()
    }
  })
}
