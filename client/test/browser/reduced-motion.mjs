// Build the shared workspace first. From client/, with Playwright and Chromium available:
// NODE_ENV=production node --experimental-strip-types --test test/browser/reduced-motion.mjs
// Set CHROMIUM_EXECUTABLE to use a system browser instead of Playwright's Chromium.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { pathologicalModule } from '../../src/test/fixtures/moduleInfo.ts'

const user = { id: 'motion-reader', username: 'Reader', role: 'member' }
const book = { code: 'Gen', name: 'Genesis', section: 'ot', chapters: 50 }
const text = 'In the beginning, God created the heavens and the earth.'
const chapter = {
  module: 'WEB', book: book.code, bookName: book.name, chapter: 1,
  verses: [{ n: 1, text, notes: [], segments: [{ kind: 'text', text }], crossReferences: [] }]
}
const responses = new Map([
  ['/api/auth/status', { state: 'authenticated', user }],
  ['/api/catalog', {
    modules: [{ ...pathologicalModule, id: 'WEB', name: 'WEB', abbreviation: 'WEB', installed: true }],
    diagnostics: { repositories: [], usedCachedCatalog: false, refreshedAt: 1 }
  }],
  ['/api/corpus/preferences', { preferences: {} }],
  ['/api/me/reading-cursor', null],
  ['/api/modules/WEB/books', { books: [book] }],
  ['/api/read/WEB/Gen/1', chapter],
  ['/api/compare/Gen/1/1', { translations: [], bookName: book.name }],
  ['/api/notes', { notes: [] }],
  ['/api/highlights', { highlights: [] }],
  ['/api/ai/provider', { provider: null }],
  ['/api/ai/conversations', { conversations: [] }],
  ['/api/embeddings/provider', { provider: null }],
  ['/api/semantic-index', { index: { state: 'unconfigured', modules: [] } }],
  ['/api/tts/config', { config: {
    order: ['local'], local: {
      provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:8880/v1',
      model: 'test', voice: 'test', hasApiKey: false
    }, cloud: null, remoteAudioCacheSize: 4
  } }],
  ['/api/stt/config', { config: { order: ['browser'], local: null, cloud: null } }],
  ['/api/providers/deployment', { providers: {} }],
  ['/api/cross-reference-map', { nodes: [], edges: [], totalLinks: 0, matchedLinks: 0 }]
])

let app
let browser
let baseURL

before(async () => {
  app = await createServer({ server: { host: '127.0.0.1', port: 0 } })
  await app.listen()
  const address = app.httpServer.address()
  baseURL = `http://127.0.0.1:${address.port}`
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE })
})

after(async () => {
  await browser?.close()
  await app?.close()
})

async function openApp(t, reducedMotion, preference) {
  const page = await browser.newPage({ reducedMotion, baseURL })
  t.after(() => page.close())
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.abort())
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (pathname === '/api/tts/speech') return // Keep the read-aloud preparation state active.
    if (request.method() === 'PUT') {
      await route.fulfill({ json: request.postDataJSON() })
    } else if (pathname === '/api/me/preferences') {
      await route.fulfill({ json: { preferences: { reduceMotion: preference }, updated_at: 1 } })
    } else if (responses.has(pathname)) {
      await route.fulfill({ json: responses.get(pathname) })
    } else {
      await route.fulfill({ status: 404, json: { error: 'Unexpected test API request' } })
    }
  })
  await page.goto('/#/read/WEB/Gen/1')
  await page.getByRole('button', { name: 'Select verse 1' }).waitFor()
  return page
}

async function addMotionProbe(page) {
  // Mount outside #app to exercise Teleported content and keep a live animation
  // available on screens whose normal animations need an interaction to start.
  await page.addStyleTag({ content: `
    @keyframes test-motion { to { opacity: .5 } }
    #motion-probe, #motion-probe::before {
      animation: test-motion 1s infinite alternate;
      transition: color 1s;
      scroll-behavior: smooth;
    }
    #motion-probe::before { content: ' '; }
  ` })
  await page.evaluate(() => {
    const probe = document.createElement('div')
    probe.id = 'motion-probe'
    probe.setAttribute('aria-hidden', 'true')
    document.body.append(probe)
  })
}

async function assertStill(page, screen) {
  const motion = await page.evaluate(() => {
    const probe = document.getElementById('motion-probe')
    return {
      running: document.getAnimations().length,
      styles: [getComputedStyle(probe), getComputedStyle(probe, '::before')].map((style) => [
        style.animationName, style.transitionProperty, style.scrollBehavior
      ])
    }
  })
  assert.equal(motion.running, 0, screen)
  assert.deepEqual(motion.styles, [['none', 'none', 'auto'], ['none', 'none', 'auto']], screen)
}

for (const [name, device, preference] of [
  ['member sets Always on', 'no-preference', 'on'],
  ['member follows a device that requests reduced motion', 'reduce', 'system']
]) {
  test(`stops animations across the app when the ${name}`, async (t) => {
    const page = await openApp(t, device, preference)
    await addMotionProbe(page)
    await assertStill(page, 'Read')

    const rail = page.getByRole('navigation')
    for (const [tab, content] of [
      ['Study', '.study'], ['Library', 'h1:has-text("Build your study corpus")'],
      ['Map', '.map-card'], ['Journal', '.journal'], ['Settings', '#reduce-motion-label']
    ]) {
      await rail.getByRole('button', { name: tab, exact: true }).click()
      await page.locator(content).waitFor()
      await assertStill(page, tab)
    }

    await page.getByRole('button', { name: 'Study partner', exact: true }).click()
    await page.getByRole('heading', { name: 'Study partner' }).waitFor()
    await assertStill(page, 'Study partner')
    await page.getByRole('button', { name: 'Close study partner', exact: true }).click()

    await rail.getByRole('button', { name: 'Read', exact: true }).click()
    await page.getByRole('button', { name: 'Listen' }).click()
    const pause = page.getByRole('button', { name: 'Pause read-aloud' })
    await pause.locator('.listen-spinner.static').waitFor()
    assert.ok(await pause.isEnabled())
    const bounds = await pause.boundingBox()
    assert.ok(bounds.width >= 44 && bounds.height >= 44)
    await assertStill(page, 'Read-aloud preparation')
    await pause.click()
    const resume = page.getByRole('button', { name: 'Resume read-aloud' })
    await resume.waitFor()
    assert.ok(await resume.isEnabled())
    await page.getByText('Paused — verse 1', { exact: true }).waitFor()
    await resume.click()
    await pause.locator('.listen-spinner.static').waitFor()
  })
}

test('keeps motion when the member opts out on a device that requests reduced motion', async (t) => {
  const page = await openApp(t, 'reduce', 'off')
  await addMotionProbe(page)
  await page.getByRole('button', { name: 'Listen' }).click()
  const spinner = page.getByRole('button', { name: 'Pause read-aloud' }).locator('.listen-spinner')
  await spinner.waitFor()
  assert.ok(await spinner.evaluate((element) => element.getAnimations().length > 0))
  assert.ok(await page.evaluate(() => document.getAnimations().length > 0))
})
