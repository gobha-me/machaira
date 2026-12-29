import type { MachairaDatabase } from './database.js'
import { SharedSemanticCorpus } from './semantic-corpus.js'
import { MAX_DIMENSION, moduleSignature, providerSignature, sharedModuleSignature, type IndexModule, type IndexProvider } from './semantic-index-signatures.js'

export interface LegacyReadyRun {
  id: string
  provider_signature: string
  module_signature: string
  dimension: number | null
  chunk_count: number
}

export function legacyReadyRun(db: MachairaDatabase, owner: string | null): LegacyReadyRun | undefined {
  if (!owner) return undefined
  return db.prepare(`
    SELECT run.id, run.provider_signature, run.module_signature, run.dimension, run.chunk_count
    FROM semantic_active_indexes AS active
    JOIN semantic_index_runs AS run ON run.id = active.run_id AND run.user_id = active.user_id
    WHERE active.user_id = ? AND run.status = 'ready' AND run.completed_at IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM embedding_provider_opt_outs AS opt_out WHERE opt_out.user_id = active.user_id
      )
  `).get(owner) as LegacyReadyRun | undefined
}

function compatibleIndexedModules(
  db: MachairaDatabase, run: LegacyReadyRun, catalog: readonly IndexModule[]
): IndexModule[] | null {
  const eligible = new SharedSemanticCorpus(db).eligibleModules(catalog)
  const allowed = new Map(eligible.map(module => [module.name, module]))
  if (allowed.size !== eligible.length) return null

  const chunks = db.prepare('SELECT DISTINCT module, kind FROM semantic_chunks WHERE run_id = ?').all(run.id) as
    { module: string; kind: string }[]
  if (chunks.some(chunk => {
    const module = allowed.get(chunk.module)
    return !module?.version?.trim() || module.kind !== chunk.kind
  })) return null
  const indexed = new Set(chunks.map(({ module }) => module))
  const members = eligible.filter(module => indexed.has(module.name))
  return run.module_signature === moduleSignature(eligible) ||
    run.module_signature === moduleSignature(members) ? members : null
}

function completeVectors(db: MachairaDatabase, run: LegacyReadyRun, source: string): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(source)) return false
  const { count } = db.prepare(`SELECT COUNT(*) AS count FROM ${source} WHERE run_id = ?`).get(run.id) as { count: number }
  if (count !== run.chunk_count) return false
  const { matched } = db.prepare(`
    SELECT COUNT(*) AS matched
    FROM semantic_chunks AS chunk
    JOIN ${source} AS vector
      ON vector.chunk_id = chunk.id AND vector.run_id = chunk.run_id AND vector.module = chunk.module
    WHERE chunk.run_id = ?
  `).get(run.id) as { matched: number }
  return matched === count
}

/** Run within the provider and corpus carry-over transaction. */
export function promoteSharedEmbeddingRun(
  db: MachairaDatabase, run: LegacyReadyRun, provider: IndexProvider, catalog: readonly IndexModule[]
): void {
  if (run.provider_signature !== providerSignature(provider)) return
  const members = compatibleIndexedModules(db, run, catalog)
  if (!members) return
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM semantic_chunks WHERE run_id = ?').get(run.id) as { count: number }
  if (count !== run.chunk_count) return
  const dimension = run.dimension
  if (dimension === null ? count !== 0 : !Number.isSafeInteger(dimension) || dimension < 1 || dimension > MAX_DIMENSION) return
  const source = dimension === null ? null : `semantic_vectors_d${dimension}`
  if (source !== null && !completeVectors(db, run, source)) return

  db.prepare(`
    INSERT INTO shared_semantic_index_runs (id, provider_signature, module_signature, dimension, chunk_count, created_at, completed_at)
    SELECT id, provider_signature, ?, dimension, chunk_count, created_at, completed_at
    FROM semantic_index_runs WHERE id = ?
  `).run(sharedModuleSignature(members), run.id)
  db.prepare(`
    INSERT INTO shared_semantic_chunks (id, run_id, module, book, book_name, chapter, verse, content, kind, locator, part)
    SELECT id, run_id, module, book, book_name, chapter, verse, content, kind, locator, part
    FROM semantic_chunks WHERE run_id = ?
  `).run(run.id)
  if (source !== null) {
    const target = `shared_semantic_vectors_d${dimension}`
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS ${target} USING vec0(
        chunk_id INTEGER PRIMARY KEY, embedding FLOAT[${dimension}] distance_metric=cosine,
        run_id TEXT PARTITION KEY, module TEXT
      )
    `)
    db.prepare(`
      INSERT INTO ${target} (chunk_id, embedding, run_id, module)
      SELECT chunk_id, embedding, run_id, module FROM ${source} WHERE run_id = ?
    `).run(run.id)
  }
  db.prepare('INSERT INTO shared_semantic_active_index (id, run_id) VALUES (1, ?)').run(run.id)
}
