// Audit the actual self-hosted default faces: Newsreader v26 (scripture)
// and Instrument Sans v4 (UI), including a fallback-detection self-test.
import { test, expect, type Page } from '@playwright/test'
import { mockApp } from './fixtures/app'

const origin = 'http://127.0.0.1:4178'
const preload = '/fonts/newsreader-v26-latin-normal.woff2'
// Verse 3 has plain scripture text, with no verse-number or footnote button in this span.
const prose = '.verse[data-verse="3"] > [data-selection-text]'
const uiLabel = '.global-toolbar button[aria-controls="study-partner"]'

const readerFonts = [
  ['atkinson', 'Atkinson Hyperlegible'],
  ['opendyslexic', 'OpenDyslexic'],
  ['lexend', 'Lexend'],
] as const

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

test('member font choice loads real faces in Reader, Settings and teleported controls, with default on sign-out', async ({ browser }, info) => {
  const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } })
  try {
    const mock = await mockApp(context, 'paper')
    const page = await context.newPage()
    const requests: string[] = []
    page.on('request', request => requests.push(request.url()))
    let active: string | null = null
    const saved = new Map<string, { preferences: Record<string, unknown>; updated_at: number }>()
    function user(id: string) { return { id, username: id, role: 'member', mustChangePassword: false, setupCompleted: true } }
    await page.route('**/api/auth/status', route => route.fulfill({ json: active ? { state: 'authenticated', user: user(active) } : { state: 'anonymous' } }))
    await page.route('**/api/auth/login', async route => {
      active = (route.request().postDataJSON() as { username: string }).username
      await route.fulfill({ json: { user: user(active) } })
    })
    await page.route('**/api/auth/logout', async route => { active = null; await route.fulfill({ status: 204 }) })
    await page.route('**/api/me/preferences**', async route => {
      if (!active) { await route.fulfill({ status: 401 }); return }
      if (route.request().method() === 'PUT') {
        const input = route.request().postDataJSON() as { preferences: Record<string, unknown>; updated_at: number }
        saved.set(active, { ...input, preferences: { ...saved.get(active)?.preferences, ...input.preferences } })
      }
      await route.fulfill({ json: saved.get(active) ?? null })
    })

    async function signIn(id: string) {
      await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
      await expect(page.locator('html')).not.toHaveAttribute('data-reader-font', /.+/)
      const family = await page.getByLabel('Username').evaluate(element => getComputedStyle(element).fontFamily)
      expect(family).toContain('Instrument Sans')
      await page.getByLabel('Username').fill(id)
      await page.getByLabel('Password', { exact: true }).fill('fixture permanent password')
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect(page.locator('.verse')).toHaveCount(3)
    }
    async function settings() {
      await page.goto(`${origin}/#/settings`)
      await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
    }
    async function renderedFamily(selector: string, family: string) {
      const element = page.locator(selector)
      await expect(element).toBeVisible()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      expect(await element.evaluate(el => getComputedStyle(el).fontFamily)).toContain(family)
      const fonts = await platformFonts(page, selector)
      expect(fonts.some(font => font.isCustomFont && font.glyphCount > 0 && font.familyName.includes(family)), JSON.stringify(fonts)).toBe(true)
    }
    await page.goto(`${origin}/#/read/WEB/Gen/1`)
    await signIn('font-a')
    await renderedFamily(prose, 'Newsreader')
    for (const [id, label] of readerFonts) {
      await settings()
      const option = page.getByRole('group', { name: 'Reader font' }).getByRole('button', { name: label, exact: true })
      await option.click()
      await expect(option).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('html')).toHaveAttribute('data-reader-font', id)
      await expect.poll(() => saved.get('font-a')?.preferences.readerFont).toBe(id)
      await renderedFamily('[aria-pressed="true"] ~ .font-sample', label)
      await expect(page.locator('#tts-local-model')).toHaveCount(0)
      const voicePriority = page.locator('#tts-browser-priority')
      await expect(voicePriority).toBeVisible()
      await expect(voicePriority).toHaveCSS('font-family', new RegExp(label))
      await info.attach(`settings-${id}`, { body: await page.screenshot(), contentType: 'image/png' })
      await loadReader(page)
      await renderedFamily(prose, label)
      await renderedFamily(uiLabel, label)
      await info.attach(`reader-${id}`, { body: await page.screenshot(), contentType: 'image/png' })
      await page.getByRole('button', { name: 'Select verse 1' }).press('Shift+F10')
      await expect(page.getByRole('toolbar', { name: 'Passage actions' })).toBeVisible()
      const menuButton = page.locator('.passage-actions button').filter({ hasText: 'Note' })
      await expect(menuButton).toBeVisible()
      expect(await menuButton.evaluate(el => getComputedStyle(el).fontFamily)).toContain(label)
      await page.keyboard.press('Escape')
    }

    await settings()
    await page.getByRole('button', { name: 'Sign out' }).click()
    await signIn('font-b')
    await renderedFamily(prose, 'Newsreader')
    await settings()
    await page.getByRole('group', { name: 'Reader font' }).getByRole('button', { name: 'OpenDyslexic', exact: true }).click()
    await expect.poll(() => saved.get('font-b')?.preferences.readerFont).toBe('opendyslexic')
    await page.getByRole('button', { name: 'Sign out' }).click()
    await signIn('font-a')
    await renderedFamily(prose, 'Lexend')
    await settings()
    await page.getByRole('group', { name: 'Reader font' }).getByRole('button', { name: 'Default', exact: true }).click()
    await expect.poll(() => saved.get('font-a')?.preferences.readerFont).toBeNull()
    await loadReader(page)
    await renderedFamily(prose, 'Newsreader')
    await renderedFamily(uiLabel, 'Instrument Sans')
    expect(requests.filter(url => new URL(url).origin !== origin)).toEqual([])
    expect([...mock.blocked]).toEqual([])
    mock.assertMocked()
  } finally { await context.close() }
})

for (const [id, label] of readerFonts) {
  test(`admin Local TTS model control inherits ${label}`, async ({ context, page }) => {
    const mock = await mockApp(context, 'paper', false, { role: 'admin', readerFont: id })
    await page.goto(`${origin}/#/settings`)
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-reader-font', id)
    const localModel = page.locator('#tts-local-model')
    await expect(localModel).toBeVisible()
    await expect(localModel).toHaveCSS('font-family', new RegExp(label))
    expect([...mock.blocked]).toEqual([])
    mock.assertMocked()
  })
}
