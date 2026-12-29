import type { MachairaDatabase } from './database.js'
import type { IndexModule } from './semantic-index-signatures.js'
import { getGeneralBookEntries, readPlainChapter, type GeneralBookEntry } from './sword.js'

export interface LegacyEmbeddingSources {
  chapter: typeof readPlainChapter
  generalBookEntries?: (module: string) => Promise<GeneralBookEntry[]>
}

const localSources: LegacyEmbeddingSources = {
  chapter: readPlainChapter,
  generalBookEntries: getGeneralBookEntries
}

interface LegacyChunk {
  module: string
  kind: 'scripture' | 'general-book'
  book: string
  book_name: string
  chapter: number
  verse: number
  locator: string | null
  part: number
  content: string
}

type CatalogEntry = IndexModule & { installed?: boolean }
type ReadChunk = (chunk: LegacyChunk) => string | undefined

function uniqueBy<Key, Value>(values: readonly Value[], keyFor: (value: Value) => Key): Map<Key, Value | null> {
  const matches = new Map<Key, Value | null>()
  for (const value of values) {
    const key = keyFor(value)
    matches.set(key, matches.has(key) ? null : value)
  }
  return matches
}

function sourceGroup({ kind, module, book, chapter }: LegacyChunk): string {
  return kind === 'scripture' ? JSON.stringify([module, book, chapter]) : module
}

async function readGroup(chunk: LegacyChunk, sources: LegacyEmbeddingSources): Promise<ReadChunk | undefined> {
  if (chunk.kind === 'scripture') {
    const { module, book, chapter } = chunk
    const verses = uniqueBy(await sources.chapter(module, book, chapter), verse => verse.verse)
    return row => {
      const verse = verses.get(row.verse)
      if (verse?.module === module && verse.book === book && verse.chapter === chapter && verse.bookName === row.book_name) {
        return verse.content.trim()
      }
    }
  }
  if (!sources.generalBookEntries) return
  const entries = await sources.generalBookEntries(chunk.module)
  const sections = uniqueBy(entries.map((entry, index) => ({ entry, ordinal: index + 1 })), section => section.entry.key)
  return row => {
    const section = sections.get(row.book)
    if (section?.ordinal === row.verse && section.entry.title === row.book_name) return section.entry.content.trim()
  }
}

function validLocator(row: LegacyChunk): boolean {
  if (!row.book || !row.book_name || !Number.isSafeInteger(row.chapter) || !Number.isSafeInteger(row.verse) ||
      !Number.isSafeInteger(row.part) || row.verse < 1 || row.part < 0) return false
  if (row.kind === 'scripture') return row.chapter >= 1 && row.locator === `${row.book}.${row.chapter}.${row.verse}`
  return row.kind === 'general-book' && row.chapter === 0 && row.locator === row.book
}

/** Prove that each cached piece still occurs in order at its exact current source location. */
export async function verifyLegacyEmbeddingSource(
  db: MachairaDatabase, runId: string, catalog: readonly CatalogEntry[], sources: LegacyEmbeddingSources = localSources
): Promise<boolean> {
  const modules = uniqueBy(catalog, module => module.name)
  try {
    const run = db.prepare<[string], { chunk_count: number }>(`
      SELECT chunk_count FROM semantic_index_runs WHERE id = ? AND status = 'ready' AND completed_at IS NOT NULL
    `).get(runId)
    if (!run || !Number.isSafeInteger(run.chunk_count) || run.chunk_count < 0) return false

    const rows = db.prepare<[string], LegacyChunk>(`
      SELECT module, kind, book, book_name, chapter, verse, locator, part, content FROM semantic_chunks
      WHERE run_id = ? ORDER BY module, kind, book, chapter, verse, part
    `).iterate(runId)
    let currentGroup: string | undefined
    let read: ReadChunk | undefined
    let previous: LegacyChunk | undefined
    let offset = 0
    let checked = 0
    for (const row of rows) {
      const module = modules.get(row.module)
      if (!module || module.installed === false || module.locked || !module.version?.trim() || module.kind !== row.kind ||
          !validLocator(row) || !row.content || row.content !== row.content.trim()) return false

      const group = sourceGroup(row)
      const sameGroup = read !== undefined && group === currentGroup && previous?.kind === row.kind
      if (!sameGroup) {
        read = await readGroup(row, sources)
        currentGroup = group
      }
      const prior = sameGroup && previous?.locator === row.locator ? previous : undefined
      if (row.part !== (prior ? prior.part + 1 : 0)) return false
      if (!prior) offset = 0
      const position = read?.(row)?.indexOf(row.content, offset) ?? -1
      if (position < 0) return false
      offset = position + row.content.length
      previous = row
      checked += 1
    }
    return checked === run.chunk_count
  } catch {
    // A failed native read or unavailable legacy data cannot prove an exact match.
    return false
  }
}
