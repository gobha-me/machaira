import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import * as sqliteVec from 'sqlite-vec'

type Method = 'baseline' | 'normalized' | 'hybrid'
type Candidate = {
  ref: string; ordinal: number; content: string; normalizedContent: string
  original: string; normalized: string
}
type Query = {
  text: string; targets: string[]; vector: string
  lexical: { idf: Record<string, number>; meanLength: number; maximum: number }
  ranks: Record<Method, Record<string, number>>
  top10: Record<Method, string[]>
  verifiedThrough: Record<Method, number>
}
type Fixture = {
  model: { id: string; revision: string; sha256: string; dimension: number }
  corpus: { module: string; verses: number; skippedEmptyCount: number; sha256: string }
  normalizationMap: Record<string, string>; changedVerses: number
  candidates: Candidate[]; queries: Query[]
}

const vector = (encoded: string) => {
  const bytes = Buffer.from(encoded, 'base64')
  assert.equal(bytes.length, 768 * 4, 'BGE base vectors are float32[768]')
  let length = 0
  for (let i = 0; i < bytes.length; i += 4) {
    const value = bytes.readFloatLE(i)
    assert.ok(Number.isFinite(value))
    length += value * value
  }
  assert.ok(Math.abs(length - 1) < 1e-4, 'embeddings are unit vectors')
  return bytes
}

const words = (text: string) => text.toLowerCase().match(/[a-z]+/g) ?? []
function lexical(candidate: Candidate, query: Query) {
  const tokens = words(candidate.normalizedContent)
  const { idf, meanLength, maximum } = query.lexical
  const score = Object.entries(idf).reduce((sum, [term, weight]) => {
    const count = tokens.filter(token => token === term).length
    return sum + weight * (count * 2.2) / (count + 1.2 * (0.25 + 0.75 * tokens.length / meanLength))
  }, 0)
  return maximum ? score / maximum : 0
}

test('offline Geneva BGE vectors reproduce the measured ranking prefixes with the main cosine metric', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/semantic-geneva/ranking.json', import.meta.url), 'utf8')) as Fixture
  assert.equal(fixture.model.id, 'BAAI/bge-base-en-v1.5')
  assert.equal(fixture.model.sha256, '9bc579acdba21c253c62a9bf866891355a63ffa3442b52c8a37d75b2ccb91848')
  assert.equal(fixture.model.revision, 'a5beb1e3e68b9ab74eb54cfd186867f64f240e1a')
  assert.equal(fixture.model.dimension, 768)
  assert.equal(fixture.corpus.module, 'Geneva1599')
  assert.equal(fixture.corpus.verses, 31064)
  assert.equal(fixture.corpus.skippedEmptyCount, 40)
  assert.equal(fixture.corpus.sha256, '8a42de34a3cc6d468c028604d6860f457eba49f705f81f6467141c1e97f70df9')
  assert.ok(fixture.changedVerses > 0 && fixture.changedVerses < fixture.corpus.verses)
  assert.deepEqual(fixture.queries.map(q => q.text), ['do not be anxious about tomorrow', 'the Lord is my shepherd', 'love your enemies'])
  assert.deepEqual(fixture.queries.map(q => q.targets), [['Matt.6.34'], ['Ps.23.1'], ['Matt.5.44', 'Luke.6.27']])
  assert.deepEqual(fixture.queries.map(q => q.ranks), [
    { baseline: { 'Matt.6.34': 24 }, normalized: { 'Matt.6.34': 6 }, hybrid: { 'Matt.6.34': 69 } },
    { baseline: { 'Ps.23.1': 46 }, normalized: { 'Ps.23.1': 1 }, hybrid: { 'Ps.23.1': 2 } },
    { baseline: { 'Matt.5.44': 1, 'Luke.6.27': 4 }, normalized: { 'Matt.5.44': 1, 'Luke.6.27': 2 }, hybrid: { 'Matt.5.44': 2, 'Luke.6.27': 1 } }
  ])
  assert.deepEqual(fixture.queries[0].top10.baseline.slice(0, 5), ['Matt.24.20', 'Mark.13.18', 'Ps.91.5', 'Eccl.8.13', 'Prov.4.5'])
  assert.equal(fixture.candidates.length, 143)
  assert.equal(new Set(fixture.candidates.map(c => c.ref)).size, fixture.candidates.length)
  const db = new Database(':memory:')
  try {
    sqliteVec.load(db)
    const distance = db.prepare('SELECT vec_distance_cosine(?, ?) AS distance')
    const candidates = fixture.candidates.map(candidate => {
      const expected = candidate.content.replace(/[A-Za-z]+/g, word => {
        const updated = fixture.normalizationMap[word.toLowerCase()]
        if (!updated) return word
        if (word === word.toUpperCase()) return updated.toUpperCase()
        if (word[0] === word[0].toUpperCase()) return updated[0].toUpperCase() + updated.slice(1)
        return updated
      })
      assert.equal(candidate.normalizedContent, expected, candidate.ref)
      if (expected === candidate.content) assert.equal(candidate.original, candidate.normalized, candidate.ref)
      return { ...candidate, raw: vector(candidate.original), modern: vector(candidate.normalized) }
    })
    assert.equal(new Set(candidates.map(c => c.ordinal)).size, candidates.length)
    // The same vec0 schema/partition query shape as SemanticIndexService.search.
    db.exec('CREATE VIRTUAL TABLE ranking_vectors USING vec0(chunk_id INTEGER PRIMARY KEY, embedding FLOAT[768] distance_metric=cosine, run_id TEXT PARTITION KEY, module TEXT)')
    const insert = db.prepare('INSERT INTO ranking_vectors(chunk_id,embedding,run_id,module) VALUES (?, ?, ?, ?)')
    db.transaction(() => {
      for (const c of candidates) insert.run(BigInt(c.ordinal + 1), c.raw, 'fixture', fixture.corpus.module)
    })()
    const byOrdinal = new Map(candidates.map(c => [c.ordinal + 1, c.ref]))
    const nearest = db.prepare('SELECT chunk_id, distance FROM ranking_vectors WHERE embedding MATCH ? AND k = ? AND run_id = ? AND module = ? ORDER BY distance')
    for (const query of fixture.queries) {
      const q = vector(query.vector)
      const knn = nearest.all(q, 10, 'fixture', fixture.corpus.module) as Array<{chunk_id: number; distance: number}>
      assert.deepEqual(knn.map(row => byOrdinal.get(row.chunk_id)), query.top10.baseline, `${query.text}: main vec0 top ten`)
      const scored = candidates.map(candidate => {
        const cosine = (embedding: Buffer) => 1 - (distance.get(embedding, q) as { distance: number }).distance
        const baseline = cosine(candidate.raw)
        return { ref: candidate.ref, ordinal: candidate.ordinal, baseline,
          normalized: cosine(candidate.modern), hybrid: 0.8 * baseline + 0.2 * lexical(candidate, query) }
      })
      for (const method of ['baseline', 'normalized', 'hybrid'] as const) {
        const ordered = scored.toSorted((a, b) => b[method] - a[method] || a.ordinal - b.ordinal)
        assert.deepEqual(ordered.slice(0, 10).map(row => row.ref), query.top10[method], `${query.text}: ${method} top ten`)
        for (const ref of query.targets) {
          const rank = ordered.findIndex(row => row.ref === ref) + 1
          assert.ok(rank > 0, ref)
          const measured = query.ranks[method][ref]
          if (measured <= query.verifiedThrough[method]) assert.equal(rank, measured, `${query.text}: ${method} rank of ${ref}`)
          else assert.ok(rank > query.verifiedThrough[method], `${ref} must remain below the measured prefix`)
        }
      }
    }
  } finally { db.close() }
})
