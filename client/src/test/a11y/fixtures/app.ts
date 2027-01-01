import { expect, type BrowserContext } from '@playwright/test'
import { mapFixture, mapDistances } from './map'
import { READER_TYPOGRAPHY_FIELDS, type UserPreferences } from '@machaira/scripture'
import type { ChapterPayload, ModuleInfo, SearchHit, ConnectionsPayload, SemanticIndexStatus } from '../../../services/api'

export const themes = ['paper', 'ink', 'cream', 'softBlue'] as const
export const widths = [320, 1280] as const
export type Theme = typeof themes[number]
const now = 1760000000000
const moduleBase: ModuleInfo = {
  id: 'WEB', name: 'WEB', type: 'Biblical Texts', description: 'World English Bible',
  abbreviation: 'WEB', language: 'en', repository: 'Fixture', distributionLicense: 'Public domain',
  version: '1.0', about: 'A public domain English translation.', hasStrongs: false,
  hasGreekStrongsKeys: false, hasHebrewStrongsKeys: false, hasFootnotes: true, hasHeadings: false,
  hasRedLetterWords: false, hasCrossReferences: true, locked: false, installed: true,
  kind: 'scripture', collection: 'bible', coverage: ['Gen'], coverageSource: 'live',
  format: 'bundled', coverageSummary: 'Genesis', aiEligibility: 'public-domain'
}
const modules: ModuleInfo[] = [
  moduleBase,
  { ...moduleBase, id: 'KJV', name: 'KJV', abbreviation: 'KJV', description: 'King James Version', installed: false },
  { ...moduleBase, id: 'Enoch', name: 'Enoch', abbreviation: 'Enoch', description: 'Book of Enoch',
    kind: 'general-book', collection: 'ancient-writings', coverage: [], coverageSummary: 'Ancient writing', format: 'standalone' }
]
const chapter: ChapterPayload = {
  module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter: 1,
  verses: [
    { n: 1, text: 'In the beginning, God created the heavens and the earth.',
      notes: [{ label: 'a', text: 'Or, at the beginning.' }],
      segments: [{ kind: 'text', text: 'In the beginning, God created the heavens and the earth.' },
        { kind: 'note', label: 'a', text: 'Or, at the beginning.' }], crossReferences: ['Genesis 1:3'] },
    { n: 2, text: 'The earth was formless and empty.',
      notes: [{ label: 'b', text: 'Or, waste and void.' }],
      segments: [{ kind: 'text', text: 'The earth was formless and empty.' },
        { kind: 'note', label: 'b', text: 'Or, waste and void.' }], crossReferences: [] },
    { n: 3, text: 'God said, “Let there be light,” and there was light.', notes: [], segments: [], crossReferences: [] }
  ]
}
const index: SemanticIndexStatus = {
  state: 'ready', chunkCount: 3, modules: ['WEB'], model: 'fixture-embedding',
  updatedAt: now, lastError: 'Fixture rebuild failed.', lastErrorAt: now,
  staleReason: null, nextManualRebuildAt: null, job: null
}
const hits: SearchHit[] = [
  { kind: 'scripture', module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter: 1, verse: 3,
    content: chapter.verses[2]!.text },
  { kind: 'general-book', module: 'Enoch', key: '1', title: 'Enoch chapter 1',
    content: 'A reflection on light and creation.' }
]
const connections: ConnectionsPayload = {
  nodes: [
    { id: 'seed', module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter: 1, verseStart: 1, verseEnd: 1,
      label: 'Genesis 1:1', content: chapter.verses[0]!.text, seed: true },
    { id: 'related', module: 'WEB', book: 'Gen', bookName: 'Genesis', chapter: 1, verseStart: 3, verseEnd: 3,
      label: 'Genesis 1:3', content: chapter.verses[2]!.text, seed: false }
  ],
  edges: [{ source: 'seed', target: 'related', kind: 'cross-reference' },
    { source: 'seed', target: 'related', kind: 'thematic', distance: 0.2 }],
  semanticState: 'ready', warnings: []
}

export async function mockApp(context: BrowserContext, theme: Theme | 'eink', firstSignIn = false, { accent = '#8A3B34', compare = false, readerFont, startAnonymous = false, visibility = false, role = 'member' }: { accent?: string; compare?: boolean; startAnonymous?: boolean; visibility?: boolean; readerFont?: 'atkinson' | 'opendyslexic' | 'lexend'; role?: 'admin' | 'member' } = {}) {
  const preferences = { preferences: { theme, accent, defaultModuleName: 'WEB', ...(readerFont ? { readerFont } : {}) }, updated_at: now }
  let savedPreferences: UserPreferences = preferences
  const user = { id: 'audit', username: 'Audit reader', role, mustChangePassword: firstSignIn, setupCompleted: !firstSignIn }
  const unexpected: string[] = []
  const blocked = new Set<string>()
  await context.addInitScript(({ preferences }) => {
    localStorage.setItem('sword.settings.v1:audit', JSON.stringify(preferences))
    localStorage.setItem('sword.personal-data-imported.v1.audit', 'true')
    Object.defineProperty(speechSynthesis, 'getVoices', {
      value: () => [{ voiceURI: 'fixture-voice', name: 'Fixture voice', lang: 'en-US', localService: true, default: true }]
    })
  }, { preferences })
  const catalogModules = (compare ? modules.map(module => module.name === 'KJV' ? { ...module, installed: true } : module) : modules)
    .map(module => module.installed && module.kind === 'scripture' ? { ...module, visible: true } : module)
  const responses: Record<string, unknown> = {
    'GET /api/auth/status': startAnonymous ? { state: 'anonymous' } : { state: 'authenticated', user },
    ...(role === 'admin' ? {
      'GET /api/users': { users: [user] },
      'GET /api/tts/cache': { enabled: true, totalBytes: 0, voices: [], translations: [] }
    } : {}),
    'GET /api/me/preferences': preferences,
    'GET /api/me/reading-cursor': null,
    'GET /api/catalog': { modules: catalogModules, diagnostics: { refreshedAt: now, usedCachedCatalog: false,
      repositories: [{ name: 'Fixture', status: 'healthy', moduleCount: modules.length }] } },
    'GET /api/corpus/preferences': { preferences: {} },
    'GET /api/modules/WEB/books': { books: [{ code: 'Gen', name: 'Genesis', section: 'ot', chapters: 50 }] },
    'GET /api/read/WEB/Gen/1': chapter,
    'GET /api/general-books/Enoch/entries': { entries: [
      { key: '1', title: 'Enoch chapter 1', content: 'A reflection on light and creation.', depth: 1 },
      { key: '2', title: 'Enoch chapter 2', content: 'A second entry.', depth: 1 }
    ] },
    'GET /api/notes': { notes: [{ id: 'note-1', title: 'Creation reflection', body: 'A reflection on creation.',
      tags: ['creation'], refs: ['Genesis 1:1'], createdAt: now, updatedAt: now }] },
    'GET /api/highlights': { highlights: [{ key: 'WEB/Gen/1/2', color: 'rgba(201,162,39,0.25)' }] },
    'GET /api/ai/provider': { available: false },
    'GET /api/embeddings/provider': { provider: { kind: 'local', baseUrl: 'http://fixture.invalid', model: 'fixture-embedding', batchSize: 32, hasApiKey: false } },
    'GET /api/semantic-index': { index },
    'GET /api/tts/config': { config: { order: ['browser'], local: null, cloud: null, remoteAudioCacheSize: 4 } },
    'GET /api/stt/config': { config: { order: ['browser'], local: null, cloud: null } },
    'GET /api/ai/conversations': { conversations: [] },
    'GET /api/providers/deployment': { providers: {} },
    'GET /api/search': { results: hits },
    'POST /api/semantic-search': { results: hits.map(hit => ({ ...hit, distance: 0.2 })) },
    'POST /api/connections': connections,
    'GET /api/compare/Gen/1/1': {
      bookName: 'Genesis',
      translations: [
        { module: 'WEB', hasStrongs: false, license: 'Public domain', status: 'same',
          verses: [{ n: 1, chapter: 1, text: chapter.verses[0]!.text }] },
        ...(compare ? [{ module: 'KJV', hasStrongs: false, license: 'Public domain', status: 'same',
          verses: [{ n: 1, chapter: 1, text: 'In the beginning God created the heaven and the earth.' }] }] : [])
      ]
    }
  }
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== 'http://127.0.0.1:4178') {
      blocked.add(url.hostname)
      await route.abort()
      return
    }
    if (!url.pathname.startsWith('/api/')) { await route.continue(); return }
    const key = `${request.method()} ${url.pathname}`
    if (key === 'POST /api/auth/login' && startAnonymous) {
      responses['GET /api/auth/status'] = { state: 'authenticated', user }
      await route.fulfill({ json: { user } })
    } else if (key === 'POST /api/auth/password') {
      user.mustChangePassword = false
      await route.fulfill({ status: 204 })
    } else if (key === 'POST /api/auth/setup-complete') {
      user.setupCompleted = true
      await route.fulfill({ status: 204 })
    } else if (visibility && key === 'PUT /api/sources/KJV/visibility') {
      const input = request.postDataJSON() as { visible: boolean }
      const module = catalogModules.find(module => module.name === 'KJV' && module.installed)
      if (!module || typeof input.visible !== 'boolean') {
        unexpected.push(key)
        await route.abort()
        return
      }
      module.visible = input.visible
      await route.fulfill({ json: { visible: input.visible } })
    } else if (key === 'PUT /api/me/preferences') {
      const input = request.postDataJSON() as UserPreferences
      if (input.updated_at > savedPreferences.updated_at) {
        // The real reader-state API preserves omitted display/voice keys.
        // Returning only the sent patch would incorrectly reset the active font
        // whenever a user toggles an unrelated preference like the partner drawer.
        const preserved = Object.fromEntries([...READER_TYPOGRAPHY_FIELDS, 'browserVoiceURI' as const]
          .filter(field => input.preferences[field] === undefined && savedPreferences.preferences[field] !== undefined)
          .map(field => [field, savedPreferences.preferences[field]]))
        savedPreferences = { ...input, preferences: { ...input.preferences, ...preserved } }
        responses['GET /api/me/preferences'] = savedPreferences
      }
      await route.fulfill({ json: savedPreferences })
    } else if (key === 'POST /api/cross-reference-map') {
      await route.fulfill({ json: mapFixture(request.postDataJSON()) })
    } else if (key === 'POST /api/cross-reference-map/similarity') {
      await route.fulfill({ json: { state: 'ready', distances: mapDistances(request.postDataJSON().scope) } })
    } else if (key === 'POST /api/cross-reference-map/resolve' && request.postDataJSON().reference === 'Gen.1.1') {
      await route.fulfill({ json: { target: { book: 'Gen', chapter: 1, verseStart: 1, verseEnd: 1 } } })
    } else if (key === 'PUT /api/me/reading-cursor') {
      await route.fulfill({ json: request.postDataJSON() as object })
    } else if (Object.hasOwn(responses, key)) {
      await route.fulfill({ json: responses[key] })
    } else {
      unexpected.push(key)
      await route.abort()
    }
  })
  return {
    blocked,
    assertMocked: () => expect(unexpected, 'Unmocked API requests').toEqual([])
  }
}
