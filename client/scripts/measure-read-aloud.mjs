// Local manual measurement on a production client build, never invoked by CI.
// Usage: SPEECHD_ADDRESS=... node client/scripts/measure-read-aloud.mjs
// Browser speech is not mocked. All application API data is local fixture data.
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright'

const source = JSON.parse(readFileSync(new URL('./fixtures/psalm23-geneva1599.json', import.meta.url), 'utf8'))
const { books, ...chapter } = source
const base = process.env.MEASUREMENT_URL ?? 'http://127.0.0.1:4178'
if (new URL(base).hostname !== '127.0.0.1') throw new Error('Measurement only permits a loopback client preview')
const widths = [320, 390]
const requested = process.env.MEASUREMENT_VOICES?.split('|') ?? ['English (America) espeak-ng', 'English (Great Britain) espeak-ng']
const repeats = Number(process.env.MEASUREMENT_REPEATS ?? 2)
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 5) throw new Error('Use 1–5 repeats')
const browser = await chromium.launch({ channel: 'chromium', headless: true, args: ['--enable-speech-dispatcher'] })
const probe = await browser.newPage()
await probe.setContent('<button>Voice probe</button>')
const voices = await probe.evaluate(async () => {
  const list = () => speechSynthesis.getVoices().map(({ name, lang, voiceURI, localService, default: isDefault }) => ({ name, lang, voiceURI, localService, isDefault }))
  if (!list().length) await new Promise(resolve => {
    speechSynthesis.addEventListener('voiceschanged', resolve, { once: true })
    setTimeout(resolve, 5000)
  })
  return list()
})
const engine = await probe.evaluate(() => navigator.userAgent)
await probe.close()
console.log(JSON.stringify({ type: 'voices', engine, count: voices.length, requested,
  found: voices.filter(v => requested.includes(v.voiceURI)) }))

const now = 1760000000000
const module = {
  id: 'Geneva1599', name: 'Geneva1599', type: 'BIBLE', description: 'Geneva Bible (1599)', abbreviation: 'Gen1599',
  language: 'en', repository: 'CrossWire', distributionLicense: 'Public Domain', version: '2.0',
  about: '1599 Geneva Bible', hasStrongs: false, hasGreekStrongsKeys: false, hasHebrewStrongsKeys: false,
  hasFootnotes: true, hasHeadings: false, hasRedLetterWords: false, hasCrossReferences: false, locked: false, installed: true,
  kind: 'scripture', collection: 'bible', coverage: books.map(b => b.code), coverageSource: 'live', format: 'bundled',
  coverageSummary: '66 books', aiEligibility: 'public-domain'
}
const measure = async (width, voice, repeat) => {
  const context = await browser.newContext({ viewport: { width, height: 844 }, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const preferences = { preferences: { theme: 'paper', defaultModuleName: module.name, browserVoiceURI: voice.voiceURI }, updated_at: now }
  await context.addInitScript(({ preferences }) => {
    localStorage.setItem('sword.settings.v1:audit', JSON.stringify(preferences))
    localStorage.setItem('sword.personal-data-imported.v1.audit', 'true')
    const timings = { click: null, utterances: [] }
    Object.assign(window, { readAloudMeasurement: timings })
    document.addEventListener('click', event => {
      if (event.target instanceof Element && event.target.closest('button')?.textContent?.trim() === 'Listen') timings.click = performance.now()
    }, { capture: true })
    const speak = speechSynthesis.speak.bind(speechSynthesis)
    speechSynthesis.speak = utterance => {
      const row = { text: utterance.text, voice: utterance.voice?.voiceURI ?? null, queued: performance.now(), start: null, end: null, error: null }
      timings.utterances.push(row)
      utterance.addEventListener('start', () => { row.start = performance.now() })
      utterance.addEventListener('end', () => { row.end = performance.now() })
      utterance.addEventListener('error', event => { row.error = event.error })
      speak(utterance)
    }
  }, { preferences })
  const responses = {
    'GET /api/auth/status': { state: 'authenticated', user: { id: 'audit', username: 'Measurement reader', role: 'member', mustChangePassword: false, setupCompleted: true } },
    'GET /api/me/preferences': preferences,
    'GET /api/me/reading-cursor': null,
    'GET /api/catalog': { modules: [module], diagnostics: { refreshedAt: now, usedCachedCatalog: false, repositories: [] } },
    'GET /api/corpus/preferences': { preferences: {} },
    'GET /api/modules/Geneva1599/books': { books },
    'GET /api/read/Geneva1599/Ps/23': chapter,
    'GET /api/notes': { notes: [] },
    'GET /api/highlights': { highlights: [] },
    'GET /api/ai/provider': { provider: null },
    'GET /api/ai/conversations': { conversations: [] },
    'GET /api/embeddings/provider': { provider: null },
    'GET /api/semantic-index': { index: { state: 'unconfigured', chunkCount: 0, modules: [], model: null, updatedAt: null, lastError: null, lastErrorAt: null, staleReason: null, nextManualRebuildAt: null, job: null } },
    'GET /api/tts/config': { config: { order: ['browser'], local: null, cloud: null, remoteAudioCacheSize: 4 } },
    'GET /api/stt/config': { config: { order: ['browser'], local: null, cloud: null } },
    'GET /api/providers/deployment': { providers: {} }
  }
  const unexpected = []
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.origin !== new URL(base).origin) {
      unexpected.push(url.origin)
      return route.abort()
    }
    if (!url.pathname.startsWith('/api/')) return route.continue()
    const key = `${request.method()} ${url.pathname}`
    if (key === 'PUT /api/me/preferences' || key === 'PUT /api/me/reading-cursor') return route.fulfill({ json: request.postDataJSON() })
    if (Object.hasOwn(responses, key)) return route.fulfill({ json: responses[key] })
    unexpected.push(key)
    return route.abort()
  })
  const page = await context.newPage()
  try {
    await page.goto(base + '/#/read/Geneva1599/Ps/23')
    await page.getByRole('heading', { name: 'Psalms 23', exact: true }).waitFor()
    await page.waitForFunction(() => document.querySelectorAll('.verse').length === 6)
    await page.waitForFunction(uri => speechSynthesis.getVoices().some(v => v.voiceURI === uri), voice.voiceURI)
    await page.getByRole('button', { name: 'Listen', exact: true }).click()
    await page.waitForFunction(() => {
      const rows = window.readAloudMeasurement.utterances
      return rows.some(row => row.error) || rows.length === 6 && rows.every(row => row.end !== null)
    }, undefined, { timeout: 180_000 })
    const timings = await page.evaluate(() => window.readAloudMeasurement)
    if (unexpected.length) throw new Error('Unmocked requests: ' + unexpected.join(', '))
    if (timings.click === null || timings.utterances.some(row => row.error || row.start === null || row.end === null
      || row.start < row.queued || row.end < row.start || row.voice !== voice.voiceURI) || timings.utterances.length !== 6
      || JSON.stringify(timings.utterances.map(row => row.text)) !== JSON.stringify(chapter.verses.map(verse => verse.text))) {
      throw new Error('Incomplete real browser speech sample: ' + JSON.stringify(timings))
    }
    return {
      type: 'measurement', width, height: 844, repeat, provider: 'browser speechSynthesis', voice: voice.name, voiceURI: voice.voiceURI,
      firstAudioMs: Math.round(timings.utterances[0].start - timings.click),
      gapsMs: timings.utterances.slice(1).map((row, i) => Math.round(row.start - timings.utterances[i].end)),
      verseDurationsMs: timings.utterances.map(row => Math.round(row.end - row.start)),
      texts: timings.utterances.map(row => row.text)
    }
  } finally { await context.close() }
}
try {
  if (!voices.some(v => requested.includes(v.voiceURI) && v.localService)) process.exitCode = 2
  for (const uri of requested) {
    const voice = voices.find(v => v.voiceURI === uri && v.localService)
    if (!voice) {
      console.log(JSON.stringify({ type: 'unavailable', voiceURI: uri }))
      continue
    }
    for (const width of widths) for (let repeat = 1; repeat <= repeats; repeat++) {
      console.log(JSON.stringify(await measure(width, voice, repeat)))
    }
  }
} finally { await browser.close() }
