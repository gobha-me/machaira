import { expect, test, type Locator, type Page } from '@playwright/test'
import { mockApp } from './fixtures/app'
import { measuredContrast } from './fixtures/renderedContrast'

const themes = { Paper: '#F6F2EA', Ink: '#171310' }

async function chooseEink(page: Page) {
  await page.goto('/#/settings')
  const eink = page.getByRole('button', { name: /E-ink$/ })
  await expect(eink).toBeVisible()
  const saved = page.waitForResponse(response => response.url().includes('/api/me/preferences') && response.request().method() === 'PUT')
  await eink.click()
  expect((await (await saved).json()).preferences.theme).toBe('eink')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'eink')
}

async function tabTo(page: Page, control: Locator) {
  const focused = control.and(page.locator(':focus'))
  for (let step = 0; step < 45 && !(await focused.count()); step++) {
    await page.keyboard.press('Tab')
    const focus = await page.locator(':focus').evaluateAll(([element]) => {
      if (!element || element === document.body) return null
      const css = getComputedStyle(element)
      return {
        label: element.getAttribute('aria-label') || element.textContent?.trim() || element.tagName,
        visible: css.outlineStyle !== 'none' && parseFloat(css.outlineWidth) >= 2 &&
          css.outlineColor === 'rgb(0, 0, 0)'
      }
    })
    if (focus) expect(focus.visible, focus.label).toBe(true)
  }
  await expect(control).toBeFocused()
}

async function expectReadableBadge(badge: Locator) {
  await expect(badge).toBeVisible()
  expect(await badge.evaluate(element =>
    parseFloat(getComputedStyle(element).fontSize) /
    parseFloat(getComputedStyle(element.closest('[data-verse]') ?? element.parentElement!).fontSize)
  )).toBeGreaterThanOrEqual(0.8)
}

test('E-ink shows keyboard focus on Settings controls and Study selectors at 320px', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 } })
  try {
    const mock = await mockApp(context, 'paper')
    const page = await context.newPage()
    await chooseEink(page)
    const slate = page.getByRole('button', { name: 'Slate', exact: true })
    await tabTo(page, slate)
    await expect(slate).toHaveCSS('border-top', '1px solid rgb(0, 0, 0)')
    await page.keyboard.press('Space')
    await expect(slate).toHaveAttribute('aria-pressed', 'true')
    await expectReadableBadge(slate.getByText('Selected'))
    const lineHeight = page.getByLabel('Line height', { exact: true })
    await tabTo(page, lineHeight)
    await expect(lineHeight).toHaveCSS('appearance', 'auto')

    await page.goto('/#/study')
    const fromVerse = page.getByRole('combobox', { name: 'From verse' })
    await tabTo(page, fromVerse)
    await expect(fromVerse).toHaveCSS('appearance', 'auto')
    await expect(page.locator('.cverse[data-verse="1"]')).toHaveCSS('border-left', '2px solid rgb(0, 0, 0)')
    await expect(page.getByRole('button', { name: 'Select verse 1' })).toHaveAttribute('aria-pressed', 'false')
    mock.assertMocked()
  } finally { await context.close() }
})

test('E-ink keeps accessible black and white screens and saves preferences without rewriting accents', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 } })
  try {
    const mock = await mockApp(context, 'paper')
    const page = await context.newPage()
    await page.goto('/#/settings')
    for (const [label, background] of Object.entries(themes)) {
      await page.getByRole('button', { name: new RegExp(label + '$') }).click()
      await expect(page.locator('html')).toHaveCSS('--paper', background)
    }
    await chooseEink(page)
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduce')
    const slate = page.getByRole('button', { name: 'Slate', exact: true })
    const target = (await slate.boundingBox())!
    expect(target.width).toBeGreaterThanOrEqual(44)
    expect(target.height).toBeGreaterThanOrEqual(44)
    const saved = page.waitForResponse(response => response.url().includes('/api/me/preferences') && response.request().method() === 'PUT')
    await slate.click()
    expect((await (await saved).json()).preferences.accent).toBe('#3B5280')
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'eink')
    await expect(slate).toHaveAttribute('aria-pressed', 'true')
    await expect(slate.getByText('Selected')).toBeVisible()
    await expect(slate).toHaveCSS('border-top-width', '2px')
    await expect(page.locator('html')).toHaveCSS('--accent', '#000000')

    for (const [route, heading] of [
      ['read/WEB/Gen/1', 'Genesis 1'], ['study', 'Genesis 1:1'], ['library', 'Build your study corpus'],
      ['map', 'The cross-link map'], ['settings', 'Settings'], ['journal', 'Journal']
    ] as const) {
      await page.goto('/#/' + route)
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible()
      const colors = await measuredContrast(page.getByRole('heading', { name: heading, exact: true }))
      expect(colors.ratio, route).toBeGreaterThanOrEqual(7)
      expect(await page.locator('main').evaluate(main => {
        const opaque = new Set(['rgb(0, 0, 0)', 'rgb(255, 255, 255)'])
        return Array.from(main.querySelectorAll('*')).filter(el => {
          if (!el.getClientRects().length) return false
          const style = getComputedStyle(el)
          if (style.visibility !== 'visible' || style.opacity === '0') return false
          const bg = style.backgroundColor
          if (style.backgroundImage !== 'none' || style.boxShadow !== 'none' ||
            !opaque.has(style.color) || (bg !== 'rgba(0, 0, 0, 0)' && !opaque.has(bg))) return true
          const hasText = Array.from(el.childNodes).some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
          if (!hasText) return false
          // Both painted colors are black or white, so matching the nearest
          // opaque background is the only way their contrast falls below AA.
          for (let layer: Element | null = el; layer; layer = layer.parentElement) {
            const background = getComputedStyle(layer).backgroundColor
            if (background !== 'rgba(0, 0, 0, 0)') return !opaque.has(background) || background === style.color
          }
          return true
        }).map(el => `${el.localName}.${el.getAttribute('class') ?? ''}`).slice(0, 20)
      }), route).toEqual([])
    }
    await page.getByRole('button', { name: 'Study partner', exact: true }).click()
    const partner = page.getByRole('dialog', { name: 'Study partner' })
    await expect(partner).toBeVisible()
    expect((await measuredContrast(partner)).ratio).toBeGreaterThanOrEqual(7)

    await page.keyboard.press('Escape')
    await page.goto('/#/settings')
    await page.getByRole('button', { name: /Paper$/ }).click()
    await expect(page.locator('html')).toHaveCSS('--accent', '#3B5280')
    await page.goto('/#/read/WEB/Gen/1')
    await expect(page.locator('[data-verse="2"]')).toHaveCSS('background-color', 'rgba(201, 162, 39, 0.25)')
    mock.assertMocked()
  } finally { await context.close() }
})

test('E-ink distinguishes disabled chapter and verse controls at 320px', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 } })
  try {
    const mock = await mockApp(context, 'paper')
    await context.addInitScript(() => {
      speechSynthesis.speak = utterance => { utterance.dispatchEvent(new Event('start')) }
    })
    const page = await context.newPage()
    await chooseEink(page)
    await page.goto('/#/read/WEB/Gen/1')
    const chapterNav = page.getByRole('navigation', { name: 'Chapter navigation above passage' })
    await page.getByRole('button', { name: 'Listen', exact: true }).click()
    for (const [unavailable, available] of [
      [chapterNav.getByRole('button', { name: 'Previous chapter' }), chapterNav.getByRole('button', { name: /^Next chapter/ })],
      [page.getByRole('button', { name: 'Previous verse' }), page.getByRole('button', { name: 'Next verse' })]
    ] as const) {
      await expect(unavailable).toBeDisabled()
      await expect(unavailable).toHaveCSS('border-top', '1px dashed rgb(0, 0, 0)')
      await expect(available).toBeEnabled()
      await expect(available).toHaveCSS('border-top-style', 'solid')
    }
    mock.assertMocked()
  } finally { await context.close() }
})

test('E-ink separates saved highlights, selection, read-aloud and map strokes using structure', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 } })
  try {
    const mock = await mockApp(context, 'paper')
    await context.route('**/api/highlights', route => route.fulfill({ json: { highlights: [
      { key: 'WEB/Gen/1/1', color: '#fe938a' }, { key: 'WEB/Gen/1/2', color: '#0a0f7a' }
    ] } }))
    await context.addInitScript(() => {
      speechSynthesis.speak = utterance => {
        utterance.dispatchEvent(new Event('start'))
        if (utterance.text.includes('In the beginning')) {
          setTimeout(() => utterance.dispatchEvent(new Event('end')), 100)
        } else if (utterance.text.includes('formless')) {
          utterance.dispatchEvent(new SpeechSynthesisEvent('boundary', {
            utterance, name: 'word', charIndex: utterance.text.indexOf('formless'), charLength: 'formless'.length
          }))
        }
      }
      const stroke = CanvasRenderingContext2D.prototype.stroke
      CanvasRenderingContext2D.prototype.stroke = function (path?: Path2D) {
        if (this.canvas.closest('.map-viewport')) {
          this.canvas.dataset.paintedStroke = JSON.stringify({
            color: this.strokeStyle, dash: this.getLineDash(), opacity: this.globalAlpha, width: this.lineWidth
          })
        }
        if (path) return stroke.call(this, path)
        return Reflect.apply(stroke, this, [])
      }
    })
    const page = await context.newPage()
    await chooseEink(page)
    await page.goto('/#/read/WEB/Gen/1')
    const first = page.locator('[data-verse="1"]'), second = page.locator('[data-verse="2"]')
    await expect(first.locator('.highlight-label')).toHaveText('[2]')
    await expect(second.locator('.highlight-label')).toHaveText('[1]')
    await expectReadableBadge(first.getByText('[2] Pink'))
    await expectReadableBadge(second.getByText('[1] Blue'))
    await expect(first.locator('[data-selection-text]')).toHaveCSS('text-decoration-style', 'dashed')
    await expect(second.locator('[data-selection-text]')).toHaveCSS('text-decoration-style', 'solid')
    await page.getByRole('button', { name: 'Select verse 1' }).press('Enter')
    await page.getByRole('button', { name: 'Close passage tools' }).click()
    await expect(first).toHaveCSS('border-left', '2px solid rgb(0, 0, 0)')
    await page.getByRole('button', { name: 'Listen', exact: true }).click()
    await expect(second.getByText('Reading', { exact: true })).toBeVisible()
    await expectReadableBadge(second.getByText('Reading', { exact: true }))
    await expect(second).toHaveCSS('border-left', '3px double rgb(0, 0, 0)')

    await expect.poll(() => second.evaluate(verse => {
      const highlight = CSS.highlights.get('read-aloud-word')
      const range = highlight && [...highlight][0]
      if (!range || !verse.contains(range.startContainer)) return null
      const style = getComputedStyle(range.startContainer.parentElement!, '::highlight(read-aloud-word)')
      return {
        word: range.toString(), line: style.textDecorationLine,
        thickness: style.textDecorationThickness, color: style.textDecorationColor
      }
    })).toEqual({ word: 'formless', line: 'underline', thickness: '2px', color: 'rgb(0, 0, 0)' })

    await page.goto('/#/map')
    const canvas = page.locator('canvas')
    await expect(page.getByText('Solid lines use link count for width.')).toBeVisible()
    const paint = () => canvas.evaluate(el => JSON.parse(el.getAttribute('data-painted-stroke') ?? '{}'))
    const overview = { color: '#000000', dash: [], opacity: 1, width: 4 }
    await expect.poll(paint).toEqual(overview)
    const similarity = page.getByRole('checkbox', { name: 'Filter by embedding similarity' })
    await similarity.check()
    await expect(page.getByText('Dashed lines show similarity-filtered links.')).toBeVisible()
    await expect.poll(paint).toEqual({ ...overview, dash: [6, 4] })
    await similarity.uncheck()
    await expect.poll(paint).toEqual(overview)
    mock.assertMocked()
  } finally { await context.close() }
})
