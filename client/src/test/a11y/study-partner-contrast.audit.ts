import { expect, test, type Locator } from '@playwright/test'
import { mockApp, themes, widths } from './fixtures/app'

function luminance(color: string): number {
  const match = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(color)
  if (!match) throw new Error(`Expected opaque computed RGB, got ${color}`)
  const [r, g, b] = match.slice(1).map(channel => {
    const srgb = Number(channel) / 255
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

async function measuredContrast(label: Locator) {
  const colors = await label.evaluate(node => {
    const foreground = getComputedStyle(node).color
    for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
      const background = getComputedStyle(ancestor).backgroundColor
      if (background !== 'rgba(0, 0, 0, 0)') return { foreground, background }
    }
    throw new Error('Study partner has no rendered background')
  })
  const a = luminance(colors.foreground)
  const b = luminance(colors.background)
  return { ...colors, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) }
}

for (const theme of themes) for (const width of widths) {
  test(`${theme} ${width}px: Study partner titles use readable foreground on the rendered card`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, theme)
      const page = await context.newPage()
      await page.goto('/#/read/WEB/Gen/1')
      await expect(page.getByRole('heading', { name: 'Genesis 1' })).toBeVisible()
      await page.getByRole('button', { name: 'Study partner', exact: true }).click()
      const title = page.locator('#study-partner-title')
      const emptyTitle = page.locator('#study-partner .dn-title')
      await expect(title).toBeVisible()
      await expect(emptyTitle).toHaveText('Bring your own model')
      const measurements = await Promise.all([title, emptyTitle].map(measuredContrast))
      console.log(`${theme}/${width} Study partner foreground and background:`, JSON.stringify(measurements))
      for (const measurement of measurements) {
        expect(measurement.ratio, JSON.stringify(measurement)).toBeGreaterThanOrEqual(4.5)
      }
      mock.assertMocked()
    } finally { await context.close() }
  })
}
