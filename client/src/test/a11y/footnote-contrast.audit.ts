import { expect, test, type Locator } from '@playwright/test'
import { ACCENTS } from '../../theme'
import { mockApp, themes } from './fixtures/app'
import { measuredContrast } from './fixtures/renderedContrast'

function luminosity(rgb: readonly number[]): number {
  const linear = rgb.map(channel => {
    const srgb = channel / 255
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

async function contrast(label: Locator): Promise<number> {
  const colors = await label.evaluate(node => {
    const foreground = getComputedStyle(node).color
    for (let current: Element | null = node; current; current = current.parentElement) {
      const background = getComputedStyle(current).backgroundColor
      if (background !== 'rgba(0, 0, 0, 0)') return { foreground, background }
    }
    throw new Error('No rendered background behind footnote label')
  })
  const parseRgb = (color: string) => {
    const match = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(color)
    if (!match) throw new Error(`Expected opaque computed color, got ${color}`)
    return match.slice(1).map(Number)
  }
  const a = luminosity(parseRgb(colors.foreground))
  const b = luminosity(parseRgb(colors.background))
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

const previousGold = { paper: '#A8842C', cream: '#8F6F22', softBlue: '#86681F' }

for (const theme of themes) {
  test(`${theme}: inline footnote and chapter Notes labels remain legible and share visibility`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, theme)
      const page = await context.newPage()
      await page.goto('/#/read/WEB/Gen/1')
      const inline = page.locator('.noteref')
      const notes = page.locator('.note-mark')
      await expect(inline).toHaveCount(2)
      await expect(notes).toHaveCount(2)
      expect(await inline.allTextContents()).toEqual(await notes.allTextContents())
      for (const label of [inline.first(), notes.first(), notes.last()]) {
        await expect(label).toBeVisible()
        expect(await contrast(label), `${theme} ${await label.getAttribute('class')}`).toBeGreaterThanOrEqual(4.5)
      }

      // Negative control: the original light-theme colors must fail the same rendered check.
      if (theme !== 'ink') {
        const correctedGold = await page.locator('html').evaluate(node => getComputedStyle(node).getPropertyValue('--gold'))
        await page.evaluate(color => document.documentElement.style.setProperty('--gold', color), previousGold[theme])
        expect(await contrast(inline.first())).toBeLessThan(4.5)
        expect(await contrast(notes.first())).toBeLessThan(4.5)
        await page.evaluate(color => document.documentElement.style.setProperty('--gold', color), correctedGold)
      }

      await page.goto('/#/settings')
      const toggle = page.locator('.row').filter({ has: page.getByText('Footnotes', { exact: true }) }).getByRole('switch')
      await expect(toggle).toHaveAttribute('aria-checked', 'true')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-checked', 'false')
      await page.goto('/#/read/WEB/Gen/1')
      await expect(inline).toHaveCount(0)
      await expect(notes).toHaveCount(0)

      await page.goto('/#/settings')
      await toggle.click()
      await page.goto('/#/read/WEB/Gen/1')
      await expect(inline).toHaveCount(2)
      await expect(notes).toHaveCount(2)
      expect(await inline.allTextContents()).toEqual(await notes.allTextContents())
      mock.assertMocked()
    } finally { await context.close() }
  })
}

test.describe('follow-along footnote contrast', () => {
  test.use({ viewport: { width: 320, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' })

  for (const theme of themes) for (const accent of ACCENTS) {
    test(`${theme} ${accent}: a footnote outside the selection stays legible when read aloud`, async ({ context, page }, info) => {
      const mock = await mockApp(context, theme, false, { accent })
      await page.addInitScript(() => {
        let current: SpeechSynthesisUtterance
        Object.defineProperty(speechSynthesis, 'speak', {
          value: (utterance: SpeechSynthesisUtterance) => {
            current = utterance
            utterance.dispatchEvent(new Event('start'))
          }
        })
        document.addEventListener('advance-test-speech', () => current.dispatchEvent(new Event('end')))
      })
      await page.goto('/#/read/WEB/Gen/1')
      const first = page.locator('[data-verse="1"]')
      const spoken = page.locator('[data-verse="2"]')
      await first.getByRole('button', { name: 'Select verse 1', exact: true }).click()
      await expect(first).toHaveClass(/is-selected/)
      await page.getByRole('button', { name: 'Close passage tools' }).click()
      await page.getByRole('button', { name: 'Listen', exact: true }).click()
      await expect(first).toHaveClass(/is-reading/)
      await page.evaluate(() => document.dispatchEvent(new Event('advance-test-speech')))
      await expect(spoken).toHaveClass(/is-reading/)
      await expect(first).toHaveClass(/is-selected/)
      await expect(spoken).not.toHaveClass(/is-selected/)
      await expect(spoken).toHaveCSS('opacity', '1')
      await expect(spoken).toHaveCSS('background-color', /\/ 0\.18\)$/)
      const footnote = spoken.locator('.noteref')
      await expect(footnote).toBeVisible()
      const measurement = await measuredContrast(footnote)
      await info.attach('spoken footnote contrast', { body: JSON.stringify(measurement), contentType: 'application/json' })
      expect(measurement.ratio).toBeGreaterThanOrEqual(4.5)
      mock.assertMocked()
    })
  }
})
