import assert from 'node:assert/strict'
import { it, type TestContext } from 'node:test'
import Fastify from 'fastify'
import NodeSwordInterface from 'node-sword-interface'
import { registerStudy } from '../src/routes/study.js'
import type { CompareRow } from '../src/sword.js'

// Supply small, distinct chapter texts while leaving the real native versification mapper in use.
const modules = [
  { name: 'KJV', versification: 'KJV' },
  { name: 'RusSynodal', versification: 'Synodal' },
  { name: 'Geneva1599', versification: 'NRSV' },
  { name: 'LSV', versification: 'NRSV' }
]

const chapterText: Record<string, Record<number, string>> = {
  'KJV.Ps.51': { 1: 'KJV Psalm 51 opening' },
  'RusSynodal.Ps.50': { 1: 'Synodal Psalm 50 heading', 3: 'Synodal Psalm 50 selected verse' },
  'RusSynodal.Ps.51': { 1: 'Unrelated Synodal Psalm 51 heading' },
  'RusSynodal.Ps.3': { 1: 'Synodal Psalm 3 heading' },
  'KJV.Ps.3': { 1: 'KJV Psalm 3 opening' },
  'KJV.3John.1': { 14: 'KJV combined farewell and greetings' },
  'Geneva1599.3John.1': { 14: 'Geneva farewell', 15: 'Geneva greetings' },
  'LSV.3John.1': { 14: 'LSV farewell', 15: 'LSV greetings' }
}

async function compare(t: TestContext, reference: string, names: string): Promise<CompareRow[]> {
  const binding = NodeSwordInterface.prototype
  t.mock.method(binding, 'getAllLocalModules', (type: string) =>
    type === 'BIBLE' ? modules.map((module) => ({ ...module })) : [])
  t.mock.method(binding, 'getLocalModule', (name: string) => modules.find((module) => module.name === name))
  t.mock.method(binding, 'getChapterText', (moduleCode: string, book: string, chapter: number) =>
    Object.entries(chapterText[`${moduleCode}.${book}.${chapter}`] ?? {}).map(([n, content]) => ({
      moduleCode, bibleBookShortTitle: book, chapter, verseNr: Number(n), absoluteVerseNr: Number(n), content
    })))

  const app = Fastify()
  t.after(() => app.close())
  await registerStudy(app)
  const response = await app.inject(`/api/compare/${reference}?modules=${names}`)
  assert.equal(response.statusCode, 200)
  return response.json<{ translations: CompareRow[] }>().translations
}

it('reads KJV Psalm 51:1 at Psalm 50:3 in RusSynodal', async (t) => {
  const [source, target] = await compare(t, 'Ps/51/1', 'KJV,RusSynodal')
  assert.equal(source.module, 'KJV')
  assert.equal(source.status, 'same')
  assert.deepEqual(source.verses, [{ chapter: 51, n: 1, text: 'KJV Psalm 51 opening' }])
  assert.equal(target.module, 'RusSynodal')
  assert.equal(target.status, 'mapped')
  assert.deepEqual(target.passages, [{ book: 'Ps', chapter: 50, verseStart: 3, verseEnd: 3 }])
  assert.deepEqual(target.verses, [{ chapter: 50, n: 3, text: 'Synodal Psalm 50 selected verse' }])
})

it('reads both Geneva1599 verses for the merged KJV 3 John 1:14', async (t) => {
  const [, target] = await compare(t, '3John/1/14', 'KJV,Geneva1599')
  assert.equal(target.module, 'Geneva1599')
  assert.equal(target.status, 'mapped')
  assert.deepEqual(target.passages, [{ book: '3John', chapter: 1, verseStart: 14, verseEnd: 15 }])
  assert.deepEqual(target.verses, [
    { chapter: 1, n: 14, text: 'Geneva farewell' },
    { chapter: 1, n: 15, text: 'Geneva greetings' }
  ])
})

it('reports an unavailable KJV row for the unmatched RusSynodal Psalm 3 heading', async (t) => {
  const [source, target] = await compare(t, 'Ps/3/1', 'RusSynodal,KJV')
  assert.deepEqual(source.verses, [{ chapter: 3, n: 1, text: 'Synodal Psalm 3 heading' }])
  assert.equal(target.module, 'KJV')
  assert.equal(target.status, 'unavailable')
  assert.deepEqual(target.verses, [])
})

it('reads the same 3 John verse for translations sharing NRSV numbering', async (t) => {
  const [, target] = await compare(t, '3John/1/15', 'Geneva1599,LSV')
  assert.equal(target.module, 'LSV')
  assert.equal(target.status, 'same')
  assert.equal(target.passages, undefined)
  assert.deepEqual(target.verses, [{ chapter: 1, n: 15, text: 'LSV greetings' }])
})

async function noteMappings(t: TestContext, payload: object) {
  const binding = NodeSwordInterface.prototype
  t.mock.method(binding, 'getLocalModule', (name: string) => {
    const module = modules.find(candidate => candidate.name === name)
    return module && { ...module, type: 'Biblical Texts', locked: false }
  })
  t.mock.method(binding, 'getBookList', () => ['3John', 'Ps'])
  t.mock.method(binding, 'getBookChapterCount', (_module: string, book: string) => book === '3John' ? 1 : 150)
  t.mock.method(binding, 'getChapterVerseCount', (module: string, book: string) => book === '3John' ? (module === 'KJV' ? 14 : 15) : 20)
  const read = t.mock.method(binding, 'getChapterText', () => { throw new Error('Reference mappings must not read verse text') })
  const app = Fastify()
  t.after(() => app.close())
  await registerStudy(app)
  const response = await app.inject({ method: 'POST', url: '/api/verse-mappings', payload })
  assert.equal(read.mock.callCount(), 0)
  return response
}

it('maps an active chapter back to multiple note-source translations in one request', async (t) => {
  const response = await noteMappings(t, { module: 'Geneva1599', book: '3John', chapter: 1, modules: ['KJV', 'LSV', 'Missing'] })
  assert.equal(response.statusCode, 200)
  const { mappings } = response.json()
  const source = (module: string, verse: number) => mappings.find((row: { module: string }) => row.module === module)?.verses.find((row: { verse: number }) => row.verse === verse)?.targets
  assert.deepEqual(source('KJV', 14), [{ book: '3John', chapter: 1, verseStart: 14, verseEnd: 14 }])
  assert.deepEqual(source('KJV', 15), [{ book: '3John', chapter: 1, verseStart: 14, verseEnd: 14 }])
  assert.deepEqual(source('LSV', 15), [{ book: '3John', chapter: 1, verseStart: 15, verseEnd: 15 }])
  assert.equal(source('Missing', 15), undefined)
})

it('maps across chapters and leaves a verse without correspondence unmapped', async (t) => {
  const response = await noteMappings(t, { module: 'RusSynodal', book: 'Ps', chapter: 50, modules: ['KJV'] })
  assert.equal(response.statusCode, 200)
  const { mappings } = response.json()
  assert.deepEqual(mappings[0].verses.find((row: { verse: number }) => row.verse === 3).targets, [{ book: 'Ps', chapter: 51, verseStart: 1, verseEnd: 1 }])
  assert.deepEqual(mappings[0].verses.find((row: { verse: number }) => row.verse === 1).targets, [])
})

it('rejects malformed chapter requests without reading verse text', async (t) => {
  const response = await noteMappings(t, { module: 'KJV', book: '3John', chapter: 0, modules: ['Geneva1599'] })
  assert.equal(response.statusCode, 400)
})
