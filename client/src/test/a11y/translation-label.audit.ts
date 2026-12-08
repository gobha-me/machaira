import AxeBuilder from '@axe-core/playwright'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import type { ModuleInfo } from '../../services/api'
import { pathologicalModule } from '../fixtures/moduleInfo'
import { mockApp, type Theme } from './fixtures/app'

const origin = 'http://127.0.0.1:4178'
const web = { code: 'WEB', name: 'World English Bible' }
const nasb = { code: 'NASB95', name: 'New American Standard Bible 1995' }
const eight = { code: 'ABCDEFGH', name: 'Eight Character Fixture Bible' }
const geneva = { code: 'Gen1599', name: 'Geneva 1599' }
const translations = [web, nasb]
type Translation = typeof web
const chipSelector = '[aria-controls="reader-translation-picker"]'
const accessibleName = (translation: Translation) => `${translation.code}, ${translation.name}`
const normalize = (text: string) => text.replace(/\s+/g, ' ').trim()

// Register exact same-origin overrides after mockApp so all other routes retain
// its strict no-network and unexpected-request checks.
async function addTranslation(context: BrowserContext, installed = translations) {
  const modules: ModuleInfo[] = installed.map(translation => ({
    ...pathologicalModule,
    id: translation.code, name: translation.code, abbreviation: translation.code,
    description: translation.name, installed: true, collection: 'bible',
    coverage: ['Gen'], coverageSummary: 'Genesis', language: 'en'
  }))
  await context.route(origin + '/api/catalog', route => route.fulfill({ json: {
    modules, diagnostics: { refreshedAt: 1760000000000, usedCachedCatalog: false,
      repositories: [{ name: 'Fixture', status: 'healthy', moduleCount: modules.length }] }
  } }))
  if (installed.includes(eight)) {
    await context.route(origin + '/api/modules/ABCDEFGH/books', route => route.fulfill({ json: {
      books: [{ code: 'Gen', name: 'Genesis', section: 'ot', chapters: 50 }]
    } }))
    await context.route(origin + '/api/read/ABCDEFGH/Gen/1', route => route.fulfill({ json: {
      module: 'ABCDEFGH', book: 'Gen', bookName: 'Genesis', chapter: 1,
      verses: [{ n: 1, text: 'Fixture verse', segments: [], notes: [], crossReferences: [] }]
    } }))
  }
  if (installed.includes(geneva)) {
    await context.route(origin + '/api/modules/Gen1599/books', route => route.fulfill({ json: {
      books: [{ code: 'Gen', name: 'Genesis', section: 'ot', chapters: 50 }]
    } }))
    await context.route(origin + '/api/read/Gen1599/Gen/1', route => route.fulfill({ json: {
      module: 'Gen1599', book: 'Gen', bookName: 'Genesis', chapter: 1,
      verses: [{ n: 1, text: 'Fixture verse', segments: [], notes: [], crossReferences: [] }]
    } }))
  }
  await context.route(origin + '/api/modules/NASB95/books', route => route.fulfill({ json: {
    books: [{ code: 'Gen', name: 'Genesis', section: 'ot', chapters: 50 }]
  } }))
  await context.route(origin + '/api/read/NASB95/Gen/1', route => route.fulfill({ json: {
    module: 'NASB95', book: 'Gen', bookName: 'Genesis', chapter: 1,
    verses: [{ n: 1, text: 'Fixture verse', segments: [], notes: [], crossReferences: [] }]
  } }))
}

async function loadReader(page: Page, theme: Theme, translation: Translation) {
  await page.goto(`${origin}/#/read/${translation.code}/Gen/1`)
  await expect(page.getByRole('heading', { name: 'Genesis 1', exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  await expect(page.locator(chipSelector)).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
}

// Return all failures, rather than throwing at the first one, so the negative
// control and the positive matrix exercise exactly the same geometry checks.
async function chipViolations(page: Page, width: number, translation: Translation) {
  const expectedLabel = width < 480 ? translation.code : translation.name
  const chip = page.locator(chipSelector)
  const metrics = await chip.evaluate(element => {
    const code = element.querySelector<HTMLElement>('.chip-code')!
    const full = element.querySelector<HTMLElement>('.chip-full-name')!
    const caret = element.querySelector<HTMLElement>('.caret')!
    const visibleLabel = code.getClientRects().length ? code : full
    const box = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    const innerLeft = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
    const innerRight = box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)
    // Measure the natural short-code width with the current, loaded font even
    // when a regression hides it. This is independent of the chip's grid width.
    const probe = code.cloneNode(true) as HTMLElement
    Object.assign(probe.style, { display: 'inline-block', position: 'absolute', visibility: 'hidden', width: 'max-content' })
    probe.style.setProperty('display', 'inline-block', 'important')
    element.append(probe)
    const naturalCodeWidth = probe.getBoundingClientRect().width
    probe.remove()
    const labelBox = visibleLabel.getBoundingClientRect()
    return {
      width: box.width, height: box.height,
      scrollWidth: visibleLabel.scrollWidth, clientWidth: visibleLabel.clientWidth,
      labelWidth: labelBox.width, naturalCodeWidth,
      contentFits: labelBox.left >= innerLeft - 1 && caret.getBoundingClientRect().right <= innerRight + 1
    }
  })
  if (translation === eight && width === 320) {
    console.log(`320px eight-character chip measurements: ${JSON.stringify(metrics)}`)
  }
  const violations: string[] = []
  const visibleText = normalize((await chip.innerText()).replace(/▾/g, ''))
  if (visibleText !== expectedLabel) violations.push(`Visible label "${visibleText}" should be "${expectedLabel}"`)
  if (metrics.width < 44 || metrics.height < 44) violations.push(`Chip target below 44×44: ${metrics.width}×${metrics.height}`)
  if (width < 480) {
    if (metrics.scrollWidth > metrics.clientWidth) violations.push('Ellipsized phone chip label')
    if (!metrics.contentFits) violations.push('Phone chip content exceeds its box')
    if (metrics.labelWidth > metrics.naturalCodeWidth + 1) violations.push('Oversized phone chip label')
  }
  return violations
}

async function expectNoOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const topbar = document.querySelector<HTMLElement>('.topbar')!
    return { document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      topbar: topbar.scrollWidth - topbar.clientWidth }
  })
  expect(overflow.document, 'Document horizontal overflow').toBeLessThanOrEqual(0)
  expect(overflow.topbar, 'Topbar horizontal overflow').toBeLessThanOrEqual(0)
}

async function checkReader(page: Page, width: number, translation: Translation, installed = translations) {
  const chip = page.locator(chipSelector)
  const code = chip.locator('.chip-code')
  const full = chip.locator('.chip-full-name')
  const visible = width < 480 ? code : full
  const hidden = width < 480 ? full : code
  await expect(visible).toBeVisible()
  await expect(hidden).toBeHidden()
  await expect(visible).toHaveText(width < 480 ? translation.code : translation.name)
  expect(await chipViolations(page, width, translation)).toEqual([])
  await expect(chip.and(page.getByRole('button', { name: accessibleName(translation), exact: true }))).toBeVisible()
  expect(accessibleName(translation)).toContain(await visible.innerText())
  const chapter = page.locator('[aria-controls="reader-book-picker"]')
  await expect(chapter.locator('.chip-label')).toHaveText('Genesis 1')
  const geometry = await page.locator('.topbar .chip').evaluateAll(chips => chips.map(element => {
    const box = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    const label = [...element.querySelectorAll('.chip-label')].find(node => getComputedStyle(node).display !== 'none')!
    const labelBox = label.getBoundingClientRect()
    return { width: box.width, height: box.height, radius: style.borderRadius, padding: style.padding,
      labelCenter: (labelBox.top + labelBox.bottom) / 2, chipCenter: (box.top + box.bottom) / 2 }
  }))
  expect(geometry).toHaveLength(2)
  expect(geometry[0]!.width).toBeGreaterThanOrEqual(44)
  expect(geometry[0]!.height).toBeGreaterThanOrEqual(44)
  expect(geometry[0]!.height).toBe(geometry[1]!.height)
  expect(geometry[0]!.radius).toBe(geometry[1]!.radius)
  expect(geometry[0]!.padding).toBe(geometry[1]!.padding)
  for (const chip of geometry) expect(Math.abs(chip.labelCenter - chip.chipCenter)).toBeLessThan(1)
  if (width < 480) {
    const typography = await code.evaluate(element => {
      const style = getComputedStyle(element)
      return { numeric: style.fontVariantNumeric, spacing: parseFloat(style.letterSpacing), fontSize: parseFloat(style.fontSize) }
    })
    expect(typography.numeric).toBe('tabular-nums')
    expect(typography.spacing / typography.fontSize).toBeCloseTo(0.01, 3)
  }
  if (width === 320 || width === 375) {
    expect(Math.abs(geometry[0]!.labelCenter - geometry[1]!.labelCenter)).toBeLessThan(1)
    const lines = await chapter.locator('.chip-label').evaluate(element => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return [...range.getClientRects()].map(rect => rect.top)
    })
    expect(lines.length).toBeGreaterThan(0)
    expect(Math.max(...lines) - Math.min(...lines)).toBeLessThan(1)
    const chapterLabel = await chapter.locator('.chip-label').evaluate(element => ({
      scrollWidth: element.scrollWidth, clientWidth: element.clientWidth
    }))
    expect(chapterLabel.scrollWidth, 'Chapter title must not be ellipsized').toBeLessThanOrEqual(chapterLabel.clientWidth)
    await test.info().attach(`header-${width}px-${translation.code}`, {
      body: await page.locator('.topbar').screenshot({ animations: 'disabled' }), contentType: 'image/png'
    })
  }
  await expectNoOverflow(page)
  await chip.click()
  const items = page.locator('#reader-translation-picker .trans-item')
  await expect(items).toHaveCount(installed.length)
  for (const itemTranslation of installed) {
    const item = items.and(page.getByRole('button', { name: accessibleName(itemTranslation), exact: true }))
    await expect(item).toBeVisible()
    const box = (await item.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
    await expect(item.locator('.trans-tag')).toHaveText(itemTranslation.code)
    await expect(item.locator('.trans-name')).toHaveText(itemTranslation.name)
    expect((await item.textContent())?.trim()).toBe(`${itemTranslation.code} ${itemTranslation.name}`)
    const text = normalize(await item.innerText())
    expect(text).toBe(`${itemTranslation.code} ${itemTranslation.name}`)
    expect(accessibleName(itemTranslation).replace(', ', ' ')).toContain(text)
  }
  await expectNoOverflow(page)
}

for (const theme of ['paper', 'ink', 'cream'] as const) {
  for (const [width, translation] of [
    ...[320, 360, 375, 414, 479, 480, 600, 768, 1280].map(width => [width, web] as const),
    [320, nasb] as const
  ]) {
    test(`${theme} ${width}px ${translation.code} translation label and targets`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
      try {
        const mock = await mockApp(context, theme)
        await addTranslation(context)
        const page = await context.newPage()
        const fontRequests: string[] = []
        page.on('request', request => {
          if (request.resourceType() === 'font') fontRequests.push(request.url())
        })
        await loadReader(page, theme, translation)
        await checkReader(page, width, translation)
        const faces = await page.evaluate(() => [...document.fonts].filter(face => face.status === 'loaded').map(face => face.family.replace(/["']/g, '')))
        expect(faces).toContain('Instrument Sans')
        expect(fontRequests.every(url => url.startsWith(origin + '/fonts/'))).toBe(true)
        console.log(`${theme}/${width}/${translation.code}: fonts=${JSON.stringify(faces)}, font requests=${JSON.stringify(fontRequests)}, blocked=${JSON.stringify([...mock.blocked])}`)
        expect([...mock.blocked]).toEqual([])
        mock.assertMocked()
      } finally {
        await context.close()
      }
    })
  }
}

for (const width of [320, 375]) {
  test(`paper ${width}px eight-character ${eight.code} translation label and targets`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
    try {
      const mock = await mockApp(context, 'paper')
      const installed = [...translations, eight]
      await addTranslation(context, installed)
      const page = await context.newPage()
      await loadReader(page, 'paper', eight)
      await checkReader(page, width, eight, installed)
      const faces = await page.evaluate(() => [...document.fonts].filter(face => face.status === 'loaded').map(face => face.family.replace(/["']/g, '')))
      expect(faces).toContain('Instrument Sans')
      expect([...mock.blocked]).toEqual([])
      mock.assertMocked()
    } finally {
      await context.close()
    }
  })
}

test('paper 320px Gen1599 code spacing and chapter chip geometry', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  try {
    const mock = await mockApp(context, 'paper')
    const installed = [...translations, geneva]
    await addTranslation(context, installed)
    const page = await context.newPage()
    await loadReader(page, 'paper', geneva)
    await checkReader(page, 320, geneva, installed)
    mock.assertMocked()
  } finally {
    await context.close()
  }
})

// Keep the axe check independent of the DOM-text assertion so both regressions
// are observable even if the compiler drops the separating text node.
for (const theme of ['paper', 'ink', 'cream', 'softBlue'] as const) {
  for (const width of [320, 1280]) {
    test(`${theme} ${width}px open translation list label-content-name-mismatch`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
      try {
        const mock = await mockApp(context, theme)
        await addTranslation(context)
        const page = await context.newPage()
        await loadReader(page, theme, web)
        await page.locator(chipSelector).click()
        const items = page.locator('#reader-translation-picker .trans-item')
        await expect(items).toHaveCount(translations.length)
        for (const translation of translations) {
          const item = items.and(page.getByRole('button', { name: accessibleName(translation), exact: true }))
          await expect(item).toBeVisible()
          expect.soft((await item.textContent())?.trim()).toBe(`${translation.code} ${translation.name}`)
        }
        const result = await new AxeBuilder({ page }).withRules(['label-content-name-mismatch']).analyze()
        expect(result.violations).toEqual([])
        expect([...mock.blocked]).toEqual([])
        mock.assertMocked()
      } finally {
        await context.close()
      }
    })
  }
}

test('negative control detects a full name forced onto a phone chip', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  try {
    const mock = await mockApp(context, 'paper')
    await addTranslation(context)
    const page = await context.newPage()
    await loadReader(page, 'paper', web)
    expect(await chipViolations(page, 320, web)).toEqual([])
    await page.addStyleTag({ content: '.chip-code { display: none !important; } .chip-full-name { display: block !important; }' })
    const violations = await chipViolations(page, 320, web)
    expect(violations.length).toBeGreaterThan(0)
    expect(violations.some(violation => /Ellipsized|Oversized/.test(violation)), JSON.stringify(violations)).toBe(true)
    mock.assertMocked()
  } finally {
    await context.close()
  }
})
