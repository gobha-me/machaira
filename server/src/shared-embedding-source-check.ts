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

export interface LegacyEmbeddingSourceReport {
  verified: boolean
  indexedModules: ReadonlySet<string>
  unverifiedModules: ReadonlySet<string>
}

interface IndexedModule {
  module: string
  count: number
}

function readIndexedModules(db: MachairaDatabase, runId: string): IndexedModule[] {
  return db.prepare<[string], IndexedModule>(`
    SELECT module, COUNT(*) AS count FROM semantic_chunks WHERE run_id = ? GROUP BY module ORDER BY module
  `).all(runId)
}

function readReadyCount(db: MachairaDatabase, runId: string): number | undefined {
  return db.prepare<[string], { chunk_count: number }>(`
    SELECT chunk_count FROM semantic_index_runs WHERE id = ? AND status = 'ready' AND completed_at IS NOT NULL
  `).get(runId)?.chunk_count
}

async function checkModule(
  db: MachairaDatabase, runId: string, group: IndexedModule,
  module: CatalogEntry | null | undefined, sources: LegacyEmbeddingSources
): Promise<boolean> {
  if (!module || module.installed === false || module.locked || !module.version?.trim()) return false
  const rows = db.prepare<[string, string], LegacyChunk>(`
    SELECT module, kind, book, book_name, chapter, verse, locator, part, content FROM semantic_chunks
    WHERE run_id = ? AND module = ? ORDER BY kind, book, chapter, verse, part
  `).iterate(runId, group.module)
  let currentGroup: string | undefined
  let read: ReadChunk | undefined
  let previous: LegacyChunk | undefined
  let offset = 0
  let checked = 0
  for (const row of rows) {
    const piece = row.content.trim()
    if (module.kind !== row.kind || !validLocator(row) || !piece) return false

    const key = sourceGroup(row)
    const sameGroup = read !== undefined && key === currentGroup
    if (!sameGroup) {
      read = await readGroup(row, sources)
      currentGroup = key
    }
    const prior = sameGroup && previous?.locator === row.locator ? previous : undefined
    if (row.part !== (prior ? prior.part + 1 : 0)) return false
    if (!prior) offset = 0
    const position = read?.(row)?.indexOf(piece, offset) ?? -1
    if (position < 0) return false
    offset = position + piece.length
    previous = row
    checked += 1
  }
  return checked === group.count
}

/** Check cached pieces against their exact current source locations independently for each module. */
export async function checkLegacyEmbeddingSources(
  db: MachairaDatabase, runId: string, catalog: readonly CatalogEntry[], sources: LegacyEmbeddingSources = localSources
): Promise<LegacyEmbeddingSourceReport> {
  const indexedModules = new Set<string>()
  const unverifiedModules = new Set<string>()
  const unavailable = (): LegacyEmbeddingSourceReport => {
    for (const name of indexedModules) unverifiedModules.add(name)
    return { verified: false, indexedModules, unverifiedModules }
  }

  try {
    const groups = readIndexedModules(db, runId)
    for (const group of groups) indexedModules.add(group.module)
    const expectedCount = readReadyCount(db, runId)
    if (expectedCount !== groups.reduce((total, group) => total + group.count, 0)) return unavailable()

    const modules = uniqueBy(catalog, module => module.name)
    for (const group of groups) {
      try {
        if (await checkModule(db, runId, group, modules.get(group.module), sources)) continue
      } catch {
        // A failed local source read invalidates the affected module only.
      }
      unverifiedModules.add(group.module)
    }

    const currentGroups = readIndexedModules(db, runId)
    for (const group of currentGroups) indexedModules.add(group.module)
    if (readReadyCount(db, runId) !== expectedCount || currentGroups.length !== groups.length ||
        currentGroups.some((group, index) => group.module !== groups[index].module || group.count !== groups[index].count)) {
      return unavailable()
    }
    return { verified: unverifiedModules.size === 0, indexedModules, unverifiedModules }
  } catch {
    return unavailable()
  }
}

export async function verifyLegacyEmbeddingSource(
  db: MachairaDatabase, runId: string, catalog: readonly CatalogEntry[], sources?: LegacyEmbeddingSources
): Promise<boolean> {
  return (await checkLegacyEmbeddingSources(db, runId, catalog, sources)).verified
}
