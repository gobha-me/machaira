// Audit the actual self-hosted default faces: Newsreader v26 (scripture)
// and Instrument Sans v4 (UI), including a fallback-detection self-test.
import { test, expect, type Page } from '@playwright/test'
import { mockApp } from './fixtures/app'

const origin = 'http://127.0.0.1:4178'
const preload = '/fonts/newsreader-v26-latin-normal.woff2'
// Verse 3 has plain scripture text, with no verse-number or footnote button in this span.
const prose = '.verse[data-verse="3"] > [data-selection-text]'
const uiLabel = '.global-toolbar button[aria-controls="study-partner"]'

async function platformFonts(page: Page, selector: string) {
  const element = page.locator(selector)
  await expect(element).toBeVisible()
  await expect(element).not.toHaveText('')
  const session = await page.context().newCDPSession(page)
  try {
    await session.send('DOM.enable')
    await session.send('CSS.enable')
    const { root } = await session.send('DOM.getDocument')
    const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector })
    const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId })
    return fonts
  } finally {
    await session.detach()
  }
}

function usesCustomFace(fonts: Awaited<ReturnType<typeof platformFonts>>, family: string) {
  // CDP reports the WOFF2's internal platform family, not its CSS alias.
  const platformFamily = family === 'Newsreader' ? 'Newsreader 16pt' : family
  return fonts.length > 0 && fonts.every(font => font.glyphCount > 0 && font.isCustomFont && font.familyName === platformFamily)
}

async function loadReader(page: Page) {
  await page.goto(`${origin}/#/read/WEB/Gen/1`)
  await expect(page.getByRole('heading', { name: 'Genesis 1', exact: true })).toBeVisible()
  await expect(page.locator('.verse')).toHaveCount(3)
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
}

async function fontState(page: Page) {
  return page.evaluate(async () => {
    await document.fonts.ready
    return {
      scripture: document.fonts.check('16px Newsreader'),
      ui: document.fonts.check('16px "Instrument Sans"'),
      faces: [...document.fonts].map(face => ({
        family: face.family.replace(/["']/g, ''), style: face.style, range: face.unicodeRange, status: face.status
      }))
    }
  })
}

test('cold reader and Settings use only same-origin self-hosted fonts', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } })
  try {
    const mock = await mockApp(context, 'paper', false)
    const page = await context.newPage()
    const requests: { url: string; type: string }[] = []
    page.on('request', request => requests.push({ url: request.url(), type: request.resourceType() }))
    await loadReader(page)
    const readerFonts = await platformFonts(page, prose)
    expect(usesCustomFace(readerFonts, 'Newsreader'), JSON.stringify(readerFonts)).toBe(true)

    await page.goto(`${origin}/#/settings`)
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
    await expect(page.locator('button.toggle[role="switch"]').first()).toBeVisible()
    const state = await fontState(page)
    expect(state.scripture).toBe(true)
    expect(state.ui).toBe(true)
    for (const family of ['Newsreader', 'Instrument Sans']) {
      // Chromium normalizes the CSS unicode-range to U+0-FF for the Latin face.
      const latin = state.faces.filter(face => face.family === family && face.style === 'normal'
        && /^U\+0*-0*FF(?:,|$)/i.test(face.range))
      expect(latin, family).toHaveLength(1)
      expect(latin[0].status, family).toBe('loaded')
    }
    expect(state.faces.filter(face => face.status === 'error')).toEqual([])
    const buttonFonts = await platformFonts(page, uiLabel)
    expect(usesCustomFace(buttonFonts, 'Instrument Sans'), JSON.stringify(buttonFonts)).toBe(true)

    expect(requests.filter(request => new URL(request.url).origin !== origin)).toEqual([])
    expect([...mock.blocked]).toEqual([])
    expect(requests.filter(request => request.url === origin + preload)).toHaveLength(1)
    const fontRequests = requests.filter(request => request.type === 'font')
    expect(fontRequests.map(request => request.url)).toContain(origin + preload)
    expect(fontRequests.filter(request => !new URL(request.url).pathname.startsWith('/fonts/'))).toEqual([])
    mock.assertMocked()
  } finally {
    await context.close()
  }
})

test('platform-font probe detects fallbacks when all local fonts are unavailable', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' })
  try {
    const mock = await mockApp(context, 'paper', false)
    const page = await context.newPage()
    const aborted: string[] = []
    await page.route(`${origin}/fonts/**`, async route => {
      aborted.push(route.request().url())
      await route.abort()
    })
    await loadReader(page)
    expect(aborted).toContain(origin + preload)
    const readerFonts = await platformFonts(page, prose)
    const buttonFonts = await platformFonts(page, uiLabel)
    for (const [fonts, family] of [[readerFonts, 'Newsreader'], [buttonFonts, 'Instrument Sans']] as const) {
      expect(fonts.length, family).toBeGreaterThan(0)
      expect(usesCustomFace(fonts, family), JSON.stringify(fonts)).toBe(false)
    }
    expect([...mock.blocked]).toEqual([])
    mock.assertMocked()
  } finally {
    await context.close()
  }
})
