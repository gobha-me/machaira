import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { openDatabase } from '../src/database.ts'
import { checkLegacyEmbeddingSources, verifyLegacyEmbeddingSource } from '../src/shared-embedding-source-check.ts'

const scripture = { name: 'A', version: '1', kind: 'scripture', locked: false, aiEligibility: 'public-domain' } as const
const generalBook = { ...scripture, kind: 'general-book' } as const
const firstVerse = { module: 'A', book: 'Gen', bookName: 'Genesis', chapter: 1, verse: 1, content: 'A phrase with several pieces.' }
const secondVerse = { ...firstVerse, verse: 2, content: 'Another verse.' }

function fixture(t: TestContext, declaredCount: number) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  db.exec(`
    INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
    VALUES ('admin', 'admin', 'admin', 'unused', 'admin', 1)
  `)
  db.prepare(`
    INSERT INTO semantic_index_runs
      (id, user_id, provider_signature, module_signature, dimension, status, chunk_count, created_at, completed_at)
    VALUES ('legacy', 'admin', 'provider', 'catalog', 2, 'ready', ?, 1, 2)
  `).run(declaredCount)
  const insert = db.prepare(`
    INSERT INTO semantic_chunks (run_id, module, book, book_name, chapter, verse, kind, locator, part, content)
    VALUES ('legacy', @module, @book, @bookName, @chapter, @verse, @kind, @locator, @part, @content)
  `)
  return { db, insert }
}

test('verifies arbitrary ordered pieces and reads each scripture chapter once', async t => {
  const { db, insert } = fixture(t, 3)
  const scriptureRow = { ...firstVerse, kind: 'scripture', locator: 'Gen.1.1' }
  insert.run({ ...scriptureRow, part: 0, content: '  A phrase with se ' })
  insert.run({ ...scriptureRow, part: 1, content: ' veral pieces.  ' })
  insert.run({ ...scriptureRow, verse: 2, locator: 'Gen.1.2', part: 0, content: secondVerse.content })

  let reads = 0
  assert.equal(await verifyLegacyEmbeddingSource(db, 'legacy', [scripture], {
    chapter: async (...target) => {
      reads += 1
      assert.deepEqual(target, ['A', 'Gen', 1])
      return [{ ...firstVerse, content: `  ${firstVerse.content}  ` }, secondVerse]
    }
  }), true)
  assert.equal(reads, 1)
})

test('rejects replacement text at the same catalog name and version', async t => {
  const { db, insert } = fixture(t, 1)
  insert.run({ ...firstVerse, kind: 'scripture', locator: 'Gen.1.1', part: 0 })
  const replacement = { ...firstVerse, content: 'Different content at the same locator.' }
  assert.equal(await verifyLegacyEmbeddingSource(db, 'legacy', [scripture], {
    chapter: async () => [replacement, { ...secondVerse, content: firstVerse.content }]
  }), false)
})

test('rejects mismatching metadata, ambiguous reads and incomplete legacy rows', async t => {
  const invalidCases = [
    'different title', 'missing locator', 'wrong locator', 'blank piece', 'wrong order',
    'part gap', 'short run', 'unavailable run', 'locked module', 'uninstalled module',
    'missing module', 'ambiguous module', 'unsupported kind', 'ambiguous verse', 'read exception'
  ]
  for (const reason of invalidCases) {
    await t.test(reason, async child => {
      const { db, insert } = fixture(child, reason === 'short run' ? 2 : 1)
      insert.run({
        ...firstVerse, kind: 'scripture', locator: reason === 'missing locator' ? null : reason === 'wrong locator' ? 'Gen.1.2' : 'Gen.1.1',
        part: reason === 'part gap' ? 1 : 0, content: reason === 'blank piece' ? '  ' : reason === 'wrong order' ? 'pieces.' : firstVerse.content
      })
      if (reason === 'wrong order') {
        db.exec("UPDATE semantic_index_runs SET chunk_count = 2 WHERE id = 'legacy'")
        insert.run({ ...firstVerse, kind: 'scripture', locator: 'Gen.1.1', part: 1, content: 'A phrase' })
      }
      const catalog = reason === 'missing module' ? [] : reason === 'ambiguous module' ? [scripture, scripture] : [{
        ...scripture,
        locked: reason === 'locked module',
        installed: reason !== 'uninstalled module',
        kind: reason === 'unsupported kind' ? 'commentary' as const : scripture.kind
      }]
      assert.equal(await verifyLegacyEmbeddingSource(db, reason === 'unavailable run' ? 'missing' : 'legacy', catalog, {
        chapter: async () => {
          if (reason === 'read exception') throw new Error('Unavailable local source')
          if (reason === 'ambiguous verse') return [firstVerse, firstVerse]
          if (reason === 'different title') return [{ ...firstVerse, bookName: 'Different title' }]
          return [firstVerse]
        }
      }), false)
    })
  }
})

test('verifies general-book key, ordinal, title and text using a single source read', async t => {
  const { db, insert } = fixture(t, 2)
  const first = { key: '/Notes/First', title: 'First', content: 'First entry.', depth: 1 }
  const second = { key: '/Notes/Second', title: 'Second', content: 'Second entry.', depth: 1 }
  for (const [index, entry] of [first, second].entries()) {
    insert.run({
      module: 'A', kind: 'general-book', book: entry.key, bookName: entry.title, chapter: 0, verse: index + 1,
      locator: entry.key, part: 0, content: entry.content
    })
  }
  let reads = 0
  const sources = {
    chapter: async () => { throw new Error('Unexpected scripture lookup') },
    generalBookEntries: async () => { reads += 1; return [first, second] }
  }
  assert.equal(await verifyLegacyEmbeddingSource(db, 'legacy', [generalBook], sources), true)
  assert.equal(reads, 1)
  assert.equal(await verifyLegacyEmbeddingSource(db, 'legacy', [generalBook], { ...sources, generalBookEntries: async () => [second, first] }), false)
  assert.equal(await verifyLegacyEmbeddingSource(db, 'legacy', [generalBook], { ...sources, generalBookEntries: async () => [first, second, second] }), false)
})

test('reports a changed module without discarding verified evidence from a later module', async t => {
  const { db, insert } = fixture(t, 2)
  const secondModule = { ...scripture, name: 'B' }
  const row = { ...firstVerse, kind: 'scripture', locator: 'Gen.1.1', part: 0 }
  insert.run(row)
  insert.run({ ...row, module: 'B' })
  const reads: string[] = []
  const report = await checkLegacyEmbeddingSources(db, 'legacy', [scripture, secondModule], {
    chapter: async module => {
      reads.push(module)
      return [{ ...firstVerse, module, content: module === 'A' ? 'Changed at the same version.' : firstVerse.content }]
    }
  })
  assert.equal(report.verified, false)
  assert.deepEqual(report.indexedModules, new Set(['A', 'B']))
  assert.deepEqual(report.unverifiedModules, new Set(['A']))
  assert.deepEqual(reads, ['A', 'B'])
})

test('marks every indexed module unverified when the run count or state is invalid', async t => {
  const { db, insert } = fixture(t, 3)
  const secondModule = { ...scripture, name: 'B' }
  const row = { ...firstVerse, kind: 'scripture', locator: 'Gen.1.1', part: 0 }
  insert.run(row)
  insert.run({ ...row, module: 'B' })
  const sources = {
    chapter: async () => { assert.fail('Unusable run must skip source reads') }
  }
  for (const invalidate of [
    "UPDATE semantic_index_runs SET chunk_count = 3, status = 'ready' WHERE id = 'legacy'",
    "UPDATE semantic_index_runs SET chunk_count = 2, status = 'failed' WHERE id = 'legacy'"
  ]) {
    db.exec(invalidate)
    const report = await checkLegacyEmbeddingSources(db, 'legacy', [scripture, secondModule], sources)
    assert.equal(report.verified, false)
    assert.deepEqual(report.indexedModules, new Set(['A', 'B']))
    assert.deepEqual(report.unverifiedModules, new Set(['A', 'B']))
  }
})
