import { expect, test } from '@playwright/test'
import { mockApp, themes } from './fixtures/app'
import { contrastRatio } from './fixtures/renderedContrast'

const choices = [
  { name: 'Terracotta', stored: '#8A3B34', ink: '#C56E66' },
  { name: 'Slate', stored: '#3B5280', ink: '#6C87BB' },
  { name: 'Green', stored: '#3E6B4F', ink: '#55946D' },
  { name: 'Ochre', stored: '#7A5A2E', ink: '#AC7F41' }
]

for (const theme of [...themes, 'eink'] as const) {
  test(`Terracotta stays on one line and focus is separate from selection in ${theme}`, async ({ context, page }) => {
    const mock = await mockApp(context, theme)
    await page.goto(theme === 'eink' ? '/?sim=eink#/settings' : '/#/settings')
    const group = page.getByRole('group', { name: 'Accent', exact: true })
    const selected = group.getByRole('button', { name: 'Terracotta', pressed: true })
    await expect(selected).toBeVisible()
    for (const width of [320, 441, 460, 479, 560, 561, 1024]) {
      await page.setViewportSize({ width, height: 900 })
      const fits = await selected.evaluate(button => {
        const range = document.createRange()
        range.selectNodeContents(button.querySelector('span:not([aria-hidden])') ?? button.firstChild!)
        const lines = range.getClientRects()
        const bounds = button.getBoundingClientRect()
        return lines.length === 1 && lines[0]!.left >= bounds.left && lines[0]!.right <= bounds.right
      })
      expect.soft(fits, `Terracotta fits at ${width}px`).toBe(true)
    }
    await selected.press('Tab')
    const focused = group.getByRole('button', { name: 'Slate', pressed: false })
    await expect(focused).toBeFocused()
    await expect(selected).toHaveCSS('border-top-style', 'solid')
    await expect(focused).toHaveCSS('outline-style', 'solid')
    expect(await focused.evaluate(el => parseFloat(getComputedStyle(el).outlineOffset))).toBeGreaterThanOrEqual(4)
    mock.assertMocked()
  })
}

for (const theme of themes) for (const width of [320, 1024]) {
  test(`Settings accent choices have readable names, selected state and contrast at ${theme}/${width}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } })
    try {
      const mock = await mockApp(context, theme)
      const page = await context.newPage()
      await page.goto('/#/settings')
      const group = page.getByRole('group', { name: 'Accent', exact: true })
      await expect(group.getByRole('button')).toHaveCount(4)
      const card = await group.evaluate(element => getComputedStyle(element.closest('.card')!).backgroundColor)
      const buttons = []
      for (const { name } of choices) {
        const button = group.getByRole('button', { name, exact: true })
        const chip = button.locator('.swatch-chip')
        const label = button.getByText(name, { exact: true })
        await expect(label).toBeVisible()
        await expect(button).toHaveAccessibleName(name)
        expect(await button.getAttribute('title')).toBeNull()
        const swatchBox = (await button.boundingBox())!
        const chipBox = (await chip.boundingBox())!
        const labelBox = (await label.boundingBox())!
        expect(swatchBox.width).toBeGreaterThanOrEqual(44)
        expect(swatchBox.height).toBeGreaterThanOrEqual(44)
        expect(labelBox.y).toBeGreaterThanOrEqual(chipBox.y + chipBox.height)
        expect(labelBox.x).toBeGreaterThanOrEqual(swatchBox.x)
        expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(swatchBox.x + swatchBox.width)
        expect(await label.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(14)
        buttons.push(swatchBox)
      }

      for (const { name, stored, ink } of choices) {
        const button = group.getByRole('button', { name, exact: true })
        const chip = button.locator('.swatch-chip')
        const paint = theme === 'ink' ? ink : stored
        const channels = [1, 3, 5].map(offset => Number.parseInt(paint.slice(offset, offset + 2), 16))
        const rgb = `rgb(${channels.join(', ')})`
        await expect(chip).toHaveCSS('background-color', rgb)
        expect(contrastRatio(rgb, card), `${name} on the ${theme} card`).toBeGreaterThanOrEqual(3)

        const saved = page.waitForResponse(response => response.url().includes('/api/me/preferences') && response.request().method() === 'PUT')
        if (name === 'Slate') {
          await group.getByRole('button', { name: 'Terracotta', exact: true }).press('Tab')
          await expect(button).toBeFocused()
          await expect(button).toHaveCSS('outline-style', 'solid')
          await expect(button).toHaveCSS('outline-width', '2px')
          await page.keyboard.press('Space')
        } else await button.click()
        expect((await (await saved).json()).preferences.accent).toBe(stored)
        await expect(page.locator('html')).toHaveCSS('--accent', paint)
        await expect(group.getByRole('button', { pressed: true })).toHaveCount(1)
        await expect(button).toHaveAttribute('aria-pressed', 'true')
        await expect(button.getByText('✓')).toBeVisible()
        const badge = button.getByText('✓')
        const edge = await badge.evaluate(el => {
          const style = getComputedStyle(el)
          return { border: style.borderColor, outline: style.outlineColor, style: style.outlineStyle }
        })
        expect(edge.style).toBe('solid')
        expect(contrastRatio(edge.outline, rgb), `${name} badge against chip`).toBeGreaterThanOrEqual(3)
        expect(contrastRatio(edge.border, card), `${name} badge against card`).toBeGreaterThanOrEqual(3)
        await expect(button).toHaveCSS('border-top-width', '2px')
        await expect(button).toHaveCSS('border-top-style', 'solid')
        expect(contrastRatio(await button.evaluate(el => getComputedStyle(el).borderTopColor), card)).toBeGreaterThanOrEqual(3)
      }
      const [first, second, third, fourth] = buttons
      expect(first!.y).toBe(second!.y)
      expect(third!.y).toBe(fourth!.y)
      if (width === 320) {
        expect(third!.y).toBeGreaterThan(first!.y + first!.height)
        expect(third!.x).toBe(first!.x)
        expect(fourth!.x).toBe(second!.x)
      } else {
        expect(third!.y).toBe(first!.y)
        expect(third!.x).toBeGreaterThan(second!.x + second!.width)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.reload()
      await expect(group.getByRole('button', { name: 'Ochre', exact: true })).toHaveAttribute('aria-pressed', 'true')
      mock.assertMocked()
    } finally { await context.close() }
  })
}
