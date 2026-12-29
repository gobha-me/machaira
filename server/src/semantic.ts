import { createHash, randomUUID } from 'node:crypto'
import { addAbortListener } from 'node:events'
import timers from 'node:timers/promises'
import type { CrossReferenceMapNode, CrossReferenceMapEdge, CrossReferenceMapSimilarity } from '@machaira/scripture'
import type { MachairaDatabase } from './database.js'
import type { SecretStore } from './secrets.js'
import { SHARED_EMBEDDING_KEY } from './shared-embedding-provider.js'
import { parseCorpusPreference, SharedSemanticCorpus } from './semantic-corpus.js'
import { parseDeploymentProvider, type DeploymentProviderConfig } from './deployment-providers.js'
import { bookCode, bookReferenceNames, isDeuterocanonicalBook, localProviderEndpoint } from '@machaira/scripture'
import { parseSearchScope, scopeIncludesKind } from './search-scope.js'
import { MAX_DIMENSION, moduleSignature, providerSignature, sharedModuleSignature } from './semantic-index-signatures.js'
import { fixedFailure, knownFailure, providerHttpFailure, storedFailure, SEMANTIC_FAILURE_MESSAGES, SemanticInputError, type SemanticFailure } from './semantic-errors.js'
import {
  getModuleBooks,
  getGeneralBookEntries,
  listInstalledModules,
  readPlainChapter,
  readPlainChapterWithSummary,
  type PlainChapter,
  type ModuleBook,
  type PlainVerse,
  type RepoModuleInfo,
  type GeneralBookEntry
} from './sword.js'

export type EmbeddingProviderKind = 'openai-compatible' | 'local'

export interface EmbeddingProviderConfig {
  deploymentDefault?: boolean
  kind: EmbeddingProviderKind
  baseUrl: string
  model: string
  batchSize: number
  hasApiKey: boolean
}

interface SemanticIndexSummary {
  indexedSourceCount: number
  skippedEmptyCount: number
  skippedTooLongCount: number | null
  splitCount: number
  truncatedCount: number
}

type RebuildSummary = SemanticIndexSummary & { skippedTooLongCount: number }
type RestartStatus = 'resumed' | 'provider-changed' | 'modules-changed' | 'checkpoint-invalid'

export interface SemanticIndexStatus {
  state: 'unconfigured' | 'empty' | 'building' | 'ready' | 'stale' | 'error'
  chunkCount: number
  summary: SemanticIndexSummary | null
  modules: string[]
  model: string | null
  updatedAt: number | null
  lastError: string | null
  lastErrorAt: number | null
  staleReason: 'embedding provider changed' | 'library changed' | null
  nextManualRebuildAt: number | null
  job: {
    processed: number
    planned: number
    percent: number
    restarted: boolean
    restartStatus: RestartStatus | null
    retries: number
    startedAt: number
  } | null
}

export interface SemanticScriptureHit {
  kind: 'scripture'
  module: string
  book: string
  bookName: string
  chapter: number
  verse: number
  content: string
  distance: number
}

export interface SemanticGeneralBookHit {
  kind: 'general-book'
  module: string
  key: string
  title: string
  content: string
  distance: number
}

export type SemanticSearchHit = SemanticScriptureHit | SemanticGeneralBookHit

export interface SemanticPassageSeed {
  module: string
  book: string
  chapter: number
  verseStart: number | null
  verseEnd: number | null
}

export interface SemanticNeighborResult {
  state: SemanticIndexStatus['state']
  results: SemanticSearchHit[]
}

interface StoredEmbeddingConfig {
  kind: EmbeddingProviderKind
  base_url: string
  model: string
  batch_size: number
}

interface RunRow {
  id: string
  user_id: string
  provider_signature: string
  module_signature: string
  dimension: number | null
  status: 'building' | 'ready' | 'failed'
  chunk_count: number
  indexed_source_count: number | null
  skipped_empty_count: number
  skipped_too_long_count: number | null
  split_count: number
  truncated_count: number
  created_at: number
  completed_at: number | null
  error: string | null
  error_code: string | null
  planned: number
  restarted: number
  retries: number
  trigger: 'manual' | 'restart' | null
  checkpoint_json: string | null
  restart_status: RestartStatus | null
}

export interface SemanticSources {
  installed(): Promise<RepoModuleInfo[]>
  books(module: string): Promise<ModuleBook[]>
  chapter(module: string, book: string, chapter: number): Promise<PlainVerse[]>
  chapterWithSummary?(module: string, book: string, chapter: number): Promise<PlainChapter>
  generalBookEntries?(module: string): Promise<GeneralBookEntry[]>
}

const DEFAULT_SOURCES: SemanticSources = {
  installed: listInstalledModules,
  books: getModuleBooks,
  chapter: readPlainChapter,
  chapterWithSummary: readPlainChapterWithSummary,
  generalBookEntries: getGeneralBookEntries
}

const API_KEY_SECRET = 'embedding-provider-api-key'
const PROVIDER_REQUIRED = SEMANTIC_FAILURE_MESSAGES.provider_required
const NOTHING_INDEXED = SEMANTIC_FAILURE_MESSAGES.nothing_indexed
const PROVIDER_REMOVED = SEMANTIC_FAILURE_MESSAGES.provider_removed
const DEFAULT_URLS: Record<EmbeddingProviderKind, string> = {
  'openai-compatible': 'https://api.openai.com/v1',
  local: 'http://127.0.0.1:11434/v1'
}
const PROVIDER_KINDS = new Set<EmbeddingProviderKind>(['openai-compatible', 'local'])
const DEFAULT_REBUILD_BATCH_SIZE = 32
const MAX_EMBEDDING_BATCH_SIZE = 64
const MAX_EMBEDDING_INPUT_LENGTH = 20_000
// Leave 2,000 UTF-16 units of headroom, including the locator prefix.
const SAFE_EMBEDDING_INPUT_LENGTH = 18_000
// Below this many UTF-16 units, do not bisect a provider-rejected input again.
const MIN_ADAPTIVE_INPUT_LENGTH = 256
const MAX_ADAPTIVE_HALVINGS = 4
const MAX_LENGTH_RETRY_CALLS = 200
const REBUILD_BACKOFF_MS = [2000, 8000, 30_000]
const MANUAL_REBUILD_WINDOW_MS = 60 * 60 * 1000
const MAX_EMBEDDING_RETRY_DELAY_MS = 30_000
const CANONICAL_BOOKS = [...new Set(bookReferenceNames().map(bookCode)
  .filter((code): code is string => code !== null && !isDeuterocanonicalBook(code)))]

export { SemanticInputError } from './semantic-errors.js'
export class SemanticStateError extends Error {}
export class SemanticRebuildLimitError extends Error {
  constructor(readonly nextAllowedAt: number) {
    super('Manual rebuild limit reached')
  }
}
export class EmbeddingProviderError extends Error {
  readonly code: string
  // Body is only used for in-flight adaptive length/batch classification.
  // A private field prevents normal Error serialization/logging from including it.
  readonly #responseBody?: string
  constructor(
    failure: SemanticFailure,
    readonly status?: number,
    responseBody?: string,
    readonly timedOut = false,
    readonly retryAfterMs?: number,
    readonly networkError = false
  ) {
    super(failure.message)
    this.code = failure.code
    this.#responseBody = responseBody
    this.name = 'EmbeddingProviderError'
  }

  get responseBody(): string | undefined { return this.#responseBody }
}

function stringField(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) throw new SemanticInputError(`${name} is required`)
  const result = value.trim()
  if (result.length > max) throw new SemanticInputError(`${name} is too long`)
  return result
}

function integerField(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new SemanticInputError(`${name} must be an integer between ${min} and ${max}`)
  }
  return value
}

function providerUrl(value: unknown, kind: EmbeddingProviderKind): string {
  const raw = value == null || value === '' ? DEFAULT_URLS[kind] : stringField(value, 'Base URL', 2048)
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new SemanticInputError('Base URL must be a valid HTTP or HTTPS URL')
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new SemanticInputError('Base URL must use HTTP or HTTPS')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new SemanticInputError('Base URL cannot include credentials, a query, or a fragment')
  }
  url.pathname = url.pathname.replace(/\/+$/, '')
  return url.toString().replace(/\/$/, '')
}

function endpoint(baseUrl: string, suffix: string): string {
  const url = new URL(baseUrl)
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${suffix.replace(/^\/+/, '')}`
  return url.toString()
}

interface CorpusChunk {
  kind: 'scripture' | 'general-book'
  module: string
  book: string
  bookName: string
  chapter: number
  verse: number
  content: string
  locator: string | null
}

interface StagedSource {
  indexedParts: number
  split: boolean
  truncated: boolean
  skippedTooLong: boolean
  skippedEmpty: boolean
}

interface StagedChunk extends CorpusChunk {
  source: StagedSource
  input: string
}

interface BatchCursor { moduleIndex: number; offset: number }

interface RebuildCheckpoint extends BatchCursor {
  version: 1
  planSignature: string
  nextSource: StagedSource | null
  effectiveBatchSize: number
  lengthRetryCalls: number
}

// Hash the staged content and order, not just installed module metadata. A
// same-version replacement or changed enumeration must not reuse old vectors.
function stagedPlanSignature(chunks: StagedChunk[][], summary: RebuildSummary): string {
  const hash = createHash('sha256').update(JSON.stringify(summary))
  for (const pending of chunks) {
    hash.update(`\n${pending.length}`)
    for (const chunk of pending) hash.update('\n' + JSON.stringify(chunk))
  }
  return hash.digest('hex')
}

function normalizeCursor(chunks: StagedChunk[][], moduleIndex: number, offset: number): BatchCursor {
  while (moduleIndex < chunks.length && offset === chunks[moduleIndex].length) {
    moduleIndex++
    offset = 0
  }
  return { moduleIndex, offset }
}

function checkpointAt(chunks: StagedChunk[][], cursor: BatchCursor, planSignature: string,
  effectiveBatchSize: number, lengthRetryCalls: number): RebuildCheckpoint {
  const nextSource = chunks[cursor.moduleIndex]?.[cursor.offset]?.source
  return { version: 1, ...cursor, planSignature, nextSource: nextSource ? { ...nextSource } : null,
    effectiveBatchSize, lengthRetryCalls }
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function validSource(value: unknown): value is StagedSource {
  if (!value || typeof value !== 'object') return false
  const source = value as Partial<StagedSource>
  return nonnegativeInteger(source.indexedParts) && typeof source.split === 'boolean'
    && typeof source.truncated === 'boolean' && typeof source.skippedTooLong === 'boolean'
    && typeof source.skippedEmpty === 'boolean'
}

function readCheckpoint(run: RunRow, chunks: StagedChunk[][], planSignature: string): RebuildCheckpoint | null {
  if (!run.checkpoint_json) return null
  let value: unknown
  try { value = JSON.parse(run.checkpoint_json) } catch { return null }
  if (!value || typeof value !== 'object') return null
  const checkpoint = value as Partial<RebuildCheckpoint>
  const { moduleIndex, offset, nextSource, effectiveBatchSize, lengthRetryCalls } = checkpoint
  if (checkpoint.version !== 1 || checkpoint.planSignature !== planSignature
    || !nonnegativeInteger(moduleIndex) || !nonnegativeInteger(offset) || moduleIndex > chunks.length
    || !nonnegativeInteger(effectiveBatchSize) || effectiveBatchSize < 1 || effectiveBatchSize > MAX_EMBEDDING_BATCH_SIZE
    || !nonnegativeInteger(lengthRetryCalls) || lengthRetryCalls > MAX_LENGTH_RETRY_CALLS
    || !nonnegativeInteger(run.chunk_count) || !nonnegativeInteger(run.planned) || run.planned < run.chunk_count
    || !nonnegativeInteger(run.indexed_source_count) || run.indexed_source_count > run.chunk_count
    || !nonnegativeInteger(run.skipped_empty_count) || !nonnegativeInteger(run.skipped_too_long_count)
    || !nonnegativeInteger(run.split_count) || !nonnegativeInteger(run.truncated_count)
    || (run.chunk_count === 0 ? run.dimension !== null : !nonnegativeInteger(run.dimension) || run.dimension < 1 || run.dimension > MAX_DIMENSION)) return null
  const pending = chunks[moduleIndex]
  if (pending ? offset >= pending.length || !validSource(nextSource) || nextSource.indexedParts > run.chunk_count
    : offset !== 0 || nextSource !== null) return null
  const remaining = (pending ? pending.length - offset : 0) + chunks.slice(moduleIndex + 1).reduce((count, batch) => count + batch.length, 0)
  if (run.planned !== run.chunk_count + remaining) return null
  return checkpoint as RebuildCheckpoint
}

interface EmbeddedChunk {
  chunk: StagedChunk
  vector: number[]
}

// A hard cut must not separate the two UTF-16 units of a supplementary character.
function safeCut(text: string, end: number): number {
  const last = text.charCodeAt(end - 1)
  const next = text.charCodeAt(end)
  return last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
    ? end - 1 : end
}

function stageChunk(chunk: CorpusChunk, pending: StagedChunk[], summary: RebuildSummary): void {
  const content = chunk.content.trim()
  if (!content) {
    summary.skippedEmptyCount += 1
    return
  }

  const source: StagedSource = { indexedParts: 0, split: false, truncated: false, skippedTooLong: false, skippedEmpty: false }
  const suffix = chunk.kind === 'scripture' ? ` ${chunk.chapter}:${chunk.verse}\n` : '\n'
  let prefix = chunk.bookName + suffix
  // A pathological title could itself fill the entire input. Shorten only the
  // embedding prefix in that case, preserving the original display title and locator.
  if (prefix.length > SAFE_EMBEDDING_INPUT_LENGTH - 2 && prefix.length + content.length > SAFE_EMBEDDING_INPUT_LENGTH) {
    const titleLimit = Math.floor(SAFE_EMBEDDING_INPUT_LENGTH / 2) - suffix.length
    prefix = chunk.bookName.slice(0, safeCut(chunk.bookName, titleLimit)) + suffix
    source.truncated = true
    summary.truncatedCount += 1
  }
  const available = SAFE_EMBEDDING_INPUT_LENGTH - prefix.length
  let part = 0
  for (let start = 0; start < content.length;) {
    let end = safeCut(content, Math.min(start + available, content.length))
    if (end < content.length) {
      // Prefer whitespace near the end of the piece; hard-split long words.
      const earliest = start + Math.floor(available * 3 / 4)
      for (let boundary = end - 1; boundary > earliest; boundary -= 1) {
        if (/\s/.test(content[boundary])) {
          end = boundary + 1
          break
        }
      }
    }
    const piece = content.slice(start, end).trim()
    if (piece) {
      pending.push({ ...chunk, content: piece, source, input: prefix + piece })
      part += 1
    }
    start = end
  }
  if (part > 1) {
    source.split = true
    summary.splitCount += 1
  }
}

function vectorTable(dimension: number): string {
  if (!Number.isSafeInteger(dimension) || dimension < 1 || dimension > MAX_DIMENSION) {
    throw new EmbeddingProviderError(fixedFailure('response_unsupported_dimension'))
  }
  return `semantic_vectors_d${dimension}`
}

function ensureVectorTable(db: MachairaDatabase, dimension: number, prefix = ''): string {
  const table = prefix + vectorTable(dimension)
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS ${table} USING vec0(
      chunk_id INTEGER PRIMARY KEY,
      embedding FLOAT[${dimension}] distance_metric=cosine,
      run_id TEXT PARTITION KEY,
      module TEXT
    )
  `)
  return table
}

async function limitedBody(response: Response, signals: readonly AbortSignal[], max = 8 * 1024 * 1024): Promise<string> {
  const checkAborted = () => {
    for (const signal of signals) signal.throwIfAborted()
  }
  if (!response.body) {
    checkAborted()
    return ''
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let result = ''
  let cancelling = false
  const cancel = () => {
    if (cancelling) return
    cancelling = true
    // Closing the reader settles pending reads immediately. Do not await an
    // underlying source's own asynchronous cleanup during shutdown or timeout.
    void reader.cancel().catch(() => undefined)
  }
  // Observe the original signals directly, independently of fetch's composite
  // signal wiring after headers. Keep the deadline observed throughout the read.
  const listeners = signals.map(signal => addAbortListener(signal, cancel))
  try {
    checkAborted()
    while (result.length <= max) {
      const { done, value } = await reader.read()
      checkAborted()
      result += decoder.decode(value, { stream: !done })
      if (done) break
    }
  } finally {
    for (const listener of listeners) listener[Symbol.dispose]()
    if (result.length > max || signals.some(signal => signal.aborted)) cancel()
    reader.releaseLock()
  }
  if (result.length > max) throw new EmbeddingProviderError(fixedFailure('response_oversized'))
  return result
}

function validateEmbeddingProviderChange(input: unknown, existing: EmbeddingProviderConfig | null, shared = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SemanticInputError('Embedding provider configuration is required')
  }
  const body = input as Record<string, unknown>
  if (typeof body.kind !== 'string' || !PROVIDER_KINDS.has(body.kind as EmbeddingProviderKind)) {
    throw new SemanticInputError('Embedding provider kind is invalid')
  }
  const kind = body.kind as EmbeddingProviderKind
  const baseUrl = providerUrl(body.baseUrl, kind)
  const model = stringField(body.model, 'Embedding model', 200)
  const batchSize = body.batchSize === undefined
    ? existing?.batchSize ?? DEFAULT_REBUILD_BATCH_SIZE
    : integerField(body.batchSize, 'Embedding batch size', 1, MAX_EMBEDDING_BATCH_SIZE)
  const apiKey = body.apiKey === undefined ? undefined : stringField(body.apiKey, 'API key', 4096)
  if (body.clearApiKey !== undefined && typeof body.clearApiKey !== 'boolean') {
    throw new SemanticInputError('clearApiKey must be a boolean')
  }
  if (apiKey !== undefined && body.clearApiKey === true) {
    throw new SemanticInputError('Cannot replace and clear the API key together')
  }

  const identityChanged = existing !== null
    && (existing.kind !== kind || (shared
      ? existing.baseUrl !== baseUrl
      : kind === 'local' && localProviderEndpoint(existing.baseUrl) !== localProviderEndpoint(baseUrl)))
  const willHaveKey = apiKey !== undefined
    || (!identityChanged && body.clearApiKey !== true && existing?.hasApiKey === true)
  if (kind === 'openai-compatible' && !willHaveKey) {
    throw new SemanticInputError('An API key is required for this provider')
  }
  return { kind, baseUrl, model, batchSize, apiKey, clearKey: body.clearApiKey === true || identityChanged }
}

function keylessEmbeddingDefault(provider: DeploymentProviderConfig): EmbeddingProviderConfig {
  return {
    kind: 'local', baseUrl: provider.baseUrl, model: provider.model, batchSize: provider.batchSize!,
    hasApiKey: false, deploymentDefault: true
  }
}

export class EmbeddingProviderService {
  private readonly deploymentDefault?: DeploymentProviderConfig
  constructor(
    private readonly db: MachairaDatabase,
    private readonly secrets: SecretStore,
    deploymentDefault?: DeploymentProviderConfig
  ) {
    this.deploymentDefault = deploymentDefault === undefined
      ? undefined : parseDeploymentProvider('embeddings', deploymentDefault)
  }

  get(userId: string): EmbeddingProviderConfig | null {
    const row = this.db.prepare(`
      SELECT kind, base_url, model, batch_size FROM embedding_provider_configs WHERE user_id = ?
    `).get(userId) as StoredEmbeddingConfig | undefined
    if (!row) {
      if (!this.deploymentDefault || this.db.prepare(
        'SELECT 1 FROM embedding_provider_opt_outs WHERE user_id = ?'
      ).get(userId)) return null
      return keylessEmbeddingDefault(this.deploymentDefault)
    }
    return {
      kind: row.kind,
      baseUrl: row.base_url,
      model: row.model,
      batchSize: row.batch_size,
      hasApiKey: this.secrets.has(userId, API_KEY_SECRET)
    }
  }

  save(userId: string, input: unknown): EmbeddingProviderConfig {
    const { kind, baseUrl, model, batchSize, apiKey, clearKey } = validateEmbeddingProviderChange(input, this.get(userId))

    this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO embedding_provider_configs (user_id, kind, base_url, model, batch_size, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          kind = excluded.kind,
          base_url = excluded.base_url,
          model = excluded.model,
          batch_size = excluded.batch_size,
          updated_at = excluded.updated_at
      `).run(userId, kind, baseUrl, model, batchSize, Date.now())
      this.db.prepare('DELETE FROM embedding_provider_opt_outs WHERE user_id = ?').run(userId)
      if (apiKey !== undefined) this.secrets.set(userId, API_KEY_SECRET, apiKey)
      else if (clearKey) this.secrets.remove(userId, API_KEY_SECRET)
    })()
    return this.get(userId)!
  }

  remove(userId: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM embedding_provider_configs WHERE user_id = ?').run(userId)
      // Disconnect is an explicit opt-out, including when a deployment default exists.
      this.db.prepare('INSERT OR IGNORE INTO embedding_provider_opt_outs (user_id) VALUES (?)').run(userId)
      this.secrets.remove(userId, API_KEY_SECRET)
    })()
  }

  credentials(userId: string): { config: EmbeddingProviderConfig; apiKey: string | null } {
    const config = this.get(userId)
    if (!config) throw new SemanticStateError(PROVIDER_REQUIRED)
    const apiKey = config.deploymentDefault ? null : this.secrets.get(userId, API_KEY_SECRET)
    if (config.kind === 'openai-compatible' && !apiKey) {
      throw new SemanticStateError('The configured embedding provider needs an API key')
    }
    return { config, apiKey }
  }
}

/** Deployment-scoped provider storage for the shared semantic index. */
export class SharedEmbeddingProviderService {
  private readonly deploymentDefault?: DeploymentProviderConfig

  constructor(
    private readonly db: MachairaDatabase,
    private readonly secrets: SecretStore,
    deploymentDefault?: DeploymentProviderConfig
  ) {
    this.deploymentDefault = deploymentDefault === undefined
      ? undefined : parseDeploymentProvider('embeddings', deploymentDefault)
  }

  get(): EmbeddingProviderConfig | null {
    const row = this.db.prepare(`
      SELECT kind, base_url, model, batch_size, use_default FROM shared_embedding_provider WHERE id = 1
    `).get() as (StoredEmbeddingConfig & { use_default: number }) | { kind: null; use_default: number } | undefined
    if (!row) return null
    if (row.kind === null) {
      return row.use_default === 1 && this.deploymentDefault ? keylessEmbeddingDefault(this.deploymentDefault) : null
    }
    return {
      kind: row.kind, baseUrl: row.base_url, model: row.model, batchSize: row.batch_size,
      hasApiKey: this.secrets.hasDeployment(SHARED_EMBEDDING_KEY)
    }
  }

  save(input: unknown): EmbeddingProviderConfig {
    return this.db.transaction(() => {
      const { kind, baseUrl, model, batchSize, apiKey, clearKey } = validateEmbeddingProviderChange(input, this.get(), true)
      const updated = this.db.prepare(`
        UPDATE shared_embedding_provider SET kind = ?, base_url = ?, model = ?, batch_size = ?, use_default = 1
        WHERE id = 1
      `).run(kind, baseUrl, model, batchSize)
      if (updated.changes !== 1) throw new SemanticStateError('The shared embedding provider is not initialized')
      if (apiKey !== undefined) this.secrets.setDeployment(SHARED_EMBEDDING_KEY, apiKey)
      else if (clearKey) this.secrets.removeDeployment(SHARED_EMBEDDING_KEY)
      return this.get()!
    }).immediate()
  }

  remove(): void {
    this.db.transaction(() => {
      const updated = this.db.prepare(`
        UPDATE shared_embedding_provider SET kind = NULL, base_url = NULL, model = NULL, batch_size = NULL, use_default = 0
        WHERE id = 1
      `).run()
      if (updated.changes !== 1) throw new SemanticStateError('The shared embedding provider is not initialized')
      this.secrets.removeDeployment(SHARED_EMBEDDING_KEY)
    }).immediate()
  }

  credentials(): { config: EmbeddingProviderConfig; apiKey: string | null } {
    const config = this.get()
    if (!config) throw new SemanticStateError(PROVIDER_REQUIRED)
    const apiKey = config.deploymentDefault ? null : this.secrets.getDeployment(SHARED_EMBEDDING_KEY)
    if (config.kind === 'openai-compatible' && !apiKey) {
      throw new SemanticStateError('The configured embedding provider needs an API key')
    }
    return { config, apiKey }
  }
}

export async function requestEmbeddings(
  credentials: { config: EmbeddingProviderConfig; apiKey: string | null },
  inputs: string[],
  signal?: AbortSignal
): Promise<number[][]> {
  if (inputs.length < 1 || inputs.length > MAX_EMBEDDING_BATCH_SIZE) {
    throw new SemanticInputError(
      `Embedding batches must contain between 1 and ${MAX_EMBEDDING_BATCH_SIZE} inputs`
    )
  }
  if (inputs.some((input) => !input || input.length > MAX_EMBEDDING_INPUT_LENGTH)) {
    throw new SemanticInputError('Embedding inputs must contain between 1 and 20,000 characters')
  }
  const timeout = AbortSignal.timeout(60_000)
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (credentials.apiKey) headers.authorization = `Bearer ${credentials.apiKey}`

  let response: Response
  let raw: string
  try {
    response = await fetch(endpoint(credentials.config.baseUrl, 'embeddings'), {
      method: 'POST',
      redirect: 'error',
      signal: combinedSignal,
      headers,
      body: JSON.stringify({ model: credentials.config.model, input: inputs })
    })
    // Reading a streamed response can time out after fetch has received its headers.
    raw = await limitedBody(response, signal ? [signal, timeout] : [timeout])
  } catch (error) {
    if (signal?.aborted) throw new EmbeddingProviderError(fixedFailure('request_cancelled'))
    if (timeout.aborted) throw new EmbeddingProviderError(fixedFailure('request_timeout'), undefined, undefined, true)
    if (error instanceof EmbeddingProviderError) throw error
    throw new EmbeddingProviderError(fixedFailure('provider_network'), undefined, undefined, false, undefined, true)
  }

  if (!response.ok) {
    const detail = raw.slice(0, 2000)
    throw new EmbeddingProviderError(
      providerHttpFailure(response.status),
      response.status,
      detail,
      false,
      embeddingRetryAfterMs(response.headers.get('retry-after'))
    )
  }
  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    throw new EmbeddingProviderError(fixedFailure('response_invalid_json'))
  }
  const data = (payload as { data?: unknown })?.data
  if (!Array.isArray(data) || data.length !== inputs.length) {
    throw new EmbeddingProviderError(fixedFailure('response_vector_count'))
  }
  const ordered = data.map((entry, fallbackIndex) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new EmbeddingProviderError(fixedFailure('response_invalid_vector'))
    }
    const item = entry as { index?: unknown; embedding?: unknown }
    const index = typeof item.index === 'number' ? item.index : fallbackIndex
    if (!Array.isArray(item.embedding) || item.embedding.length < 1 || item.embedding.length > MAX_DIMENSION) {
      throw new EmbeddingProviderError(fixedFailure('response_invalid_vector'))
    }
    const embedding = item.embedding.map((value) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new EmbeddingProviderError(fixedFailure('response_non_numeric'))
      }
      return value
    })
    return { index, embedding }
  }).sort((left, right) => left.index - right.index)

  if (ordered.some((entry, index) => entry.index !== index)) {
    throw new EmbeddingProviderError(fixedFailure('response_vector_indexes'))
  }
  const dimension = ordered[0].embedding.length
  if (ordered.some((entry) => entry.embedding.length !== dimension)) {
    throw new EmbeddingProviderError(fixedFailure('response_dimensions'))
  }
  return ordered.map((entry) => entry.embedding)
}

interface AdaptiveEmbeddingResult {
  embedded: EmbeddedChunk[]
  reducedBatchSize: number | null
}

function embeddingRetryAfterMs(header: string | null): number | undefined {
  if (header === null) return undefined
  const value = header.trim()
  // Retry-After accepts unsigned integer seconds or an HTTP date. Other numeric
  // forms must not fall through to Date.parse (which also accepts e.g. "-1").
  const milliseconds = /^\d+$/.test(value)
    ? Number(value) * 1000
    : Number.isNaN(Number(value)) ? Date.parse(value) - Date.now() : NaN
  if (Number.isNaN(milliseconds)) return undefined
  return Math.min(MAX_EMBEDDING_RETRY_DELAY_MS, Math.max(0, milliseconds))
}

function isTransientEmbeddingError(error: unknown): error is EmbeddingProviderError {
  return error instanceof EmbeddingProviderError && (
    error.networkError || error.timedOut || error.status === 408 || error.status === 429 || (error.status !== undefined && error.status >= 500 && error.status <= 599)
  )
}

interface RetryOptions {
  backoffMs: readonly number[]
  beforeRequest(): void | Promise<void>
  onRetry(): void
}

async function requestEmbeddingsWithRetries(
  credentials: { config: EmbeddingProviderConfig; apiKey: string | null },
  inputs: string[],
  signal: AbortSignal,
  retry: RetryOptions
): Promise<number[][]> {
  for (let attempt = 0; ; attempt += 1) {
    signal.throwIfAborted()
    await retry.beforeRequest()
    signal.throwIfAborted()
    try {
      return await requestEmbeddings(credentials, inputs, signal)
    } catch (error) {
      if (signal.aborted || !isTransientEmbeddingError(error) || attempt === 3) throw error
      const backoff = retry.backoffMs[attempt] ?? REBUILD_BACKOFF_MS[attempt]
      await timers.setTimeout(Math.max(backoff, error.retryAfterMs ?? 0), undefined, { signal })
      signal.throwIfAborted()
      retry.onRetry()
    }
  }
}

function isBatchLimitError(error: unknown): error is EmbeddingProviderError {
  if (!(error instanceof EmbeddingProviderError) || ![400, 413, 422].includes(error.status ?? 0)) {
    return false
  }
  const detail = `${error.responseBody ?? ''}\n${error.message}`
  return /\bbatch(?:[\s_-]+size)?\b/i.test(detail)
    && /(?:too[\s_-]+(?:large|many)|max(?:imum)?|limit|exceed|greater[\s_-]+than|>)/i.test(detail)
}

// Match limits on the input text itself, not an unrelated field mentioned
// after a generic prefix such as "Invalid input:" or "Input validation error:".
const INPUT_TOO_LARGE = /\binputs?(?:\s+text)?\s+(?:(?:is|are|was|were)\s+)?too\s+(?:long|large)\b/i
const INPUT_LENGTH_LIMIT = /\binputs?(?:\s+text)?\s+(?:length|size|(?:token|character)\s+(?:count|length|limit))\s+(?:(?:is|are|must\s+be|must\s+not)\s+)?(?:\b(?:exceed\w*|limit\w*|too\s+(?:long|large)|at\s+most|(?:greater|less)\s+than)\b|[<>]=?)/i
const MAX_INPUT_LENGTH = /\b(?:max(?:imum)?(?:\s+allowed)?|allowed)\s+inputs?(?:\s+text)?\s+(?:length|size|tokens?|characters?)\b/i
const INPUT_EXCEEDS_LENGTH = /\binputs?(?:\s+text)?\s+exceed\w*\s+(?:the\s+)?(?:max(?:imum)?(?:\s+allowed)?|allowed)\s+(?:length|size|(?:token|character)\s+limit)\b/i
const INPUT_UNIT_LIMIT = /\binputs?(?:\s+text)?\s+(?:(?:must|may|can)\s+)?(?:have|has|contain|contains|be|is|are)\s+(?:(?:at\s+most|no\s+more\s+than|(?:less|fewer|greater|longer|shorter)\s+than|up\s+to|limited\s+to|between\s+[\d,]+\s+and)\s+[\d,]+\s*|too\s+many\s+)(?:chars?|characters?|tokens?)\b/i
const INPUT_EXCEEDS_UNITS = /\binputs?(?:\s+text)?\s+(?:must\s+not\s+)?exceed\w*\s+(?:(?:the\s+)?max(?:imum)?(?:\s+of)?\s+)?[\d,]+\s*(?:chars?|characters?|tokens?)\b/i

function isInputLengthError(error: unknown): boolean {
  if (!(error instanceof EmbeddingProviderError) || ![400, 413, 422].includes(error.status ?? 0)) {
    return false
  }
  const detail = (error.responseBody || error.message).replace(/[_-]/g, ' ')
  return INPUT_TOO_LARGE.test(detail)
    || INPUT_LENGTH_LIMIT.test(detail)
    || MAX_INPUT_LENGTH.test(detail)
    || INPUT_EXCEEDS_LENGTH.test(detail)
    || INPUT_UNIT_LIMIT.test(detail)
    || INPUT_EXCEEDS_UNITS.test(detail)
}

function skipTooLong(chunk: StagedChunk, summary: RebuildSummary): void {
  if (!chunk.source.skippedTooLong) {
    chunk.source.skippedTooLong = true
    summary.skippedTooLongCount += 1
  }
}

function halveChunk(chunk: StagedChunk, summary: RebuildSummary): StagedChunk[] {
  const mid = safeCut(chunk.input, Math.floor(chunk.input.length / 2))
  const prefixLength = chunk.input.length - chunk.content.length
  if (mid <= prefixLength) {
    // The first half would contain only locator/title context. Drop it rather
    // than create a searchable chunk with no source text.
    if (!chunk.source.truncated) {
      chunk.source.truncated = true
      summary.truncatedCount += 1
    }
    return [{ ...chunk, input: chunk.input.slice(mid) }]
  }
  const contentMid = mid - prefixLength
  const halves = [
    { ...chunk, input: chunk.input.slice(0, mid), content: chunk.content.slice(0, contentMid) },
    { ...chunk, input: chunk.input.slice(mid), content: chunk.content.slice(contentMid) }
  ].filter((piece) => piece.content.trim().length > 0)
  if (halves.length === 0 && !chunk.source.skippedEmpty) {
    chunk.source.skippedEmpty = true
    summary.skippedEmptyCount += 1
  }
  if (halves.length > 1 && !chunk.source.split) {
    chunk.source.split = true
    summary.splitCount += 1
  }
  return halves
}

function appendEmbedded(target: EmbeddedChunk[], incoming: EmbeddedChunk[]): void {
  if (target.length && incoming.length && target[0].vector.length !== incoming[0].vector.length) {
    throw new EmbeddingProviderError(fixedFailure('batch_dimension_changed'))
  }
  target.push(...incoming)
}

function reportedBatchLimit(error: EmbeddingProviderError, attempted: number): number | null {
  const detail = `${error.responseBody ?? ''}\n${error.message}`
  const patterns = [
    /max(?:imum)?(?:\s+allowed)?\s+batch(?:\s+size)?\D{0,12}(\d+)/i,
    /batch(?:\s+size)?\s+(?:limit|max(?:imum)?|must\s+be)\D{0,12}(\d+)/i,
    /(?:limit|max(?:imum)?)\D{0,12}(\d+)\s+(?:inputs?|items?)/i
  ]
  for (const pattern of patterns) {
    const value = Number(detail.match(pattern)?.[1])
    if (Number.isSafeInteger(value) && value >= 1 && value < attempted) return value
  }
  return null
}

async function requestEmbeddingsAdaptive(
  credentials: { config: EmbeddingProviderConfig; apiKey: string | null },
  chunks: StagedChunk[],
  signal: AbortSignal,
  retry: RetryOptions,
  summary: RebuildSummary,
  lengthRetries: { calls: number },
  halvingDepth = 0
): Promise<AdaptiveEmbeddingResult> {
  try {
    const vectors = await requestEmbeddingsWithRetries(credentials, chunks.map((chunk) => chunk.input), signal, retry)
    return { embedded: chunks.map((chunk, index) => ({ chunk, vector: vectors[index] })), reducedBatchSize: null }
  } catch (error) {
    if (!(error instanceof EmbeddingProviderError) || signal.aborted) throw error

    if (isInputLengthError(error)) {
      // Isolate the offending input before changing the text. Only a singleton
      // still rejected for length may be split or skipped.
      if (lengthRetries.calls >= MAX_LENGTH_RETRY_CALLS) {
        for (const chunk of chunks) skipTooLong(chunk, summary)
        return { embedded: [], reducedBatchSize: null }
      }
      let pieces = chunks
      let nextDepth = halvingDepth
      if (chunks.length === 1) {
        if (chunks[0].input.length <= MIN_ADAPTIVE_INPUT_LENGTH || halvingDepth >= MAX_ADAPTIVE_HALVINGS) {
          skipTooLong(chunks[0], summary)
          return { embedded: [], reducedBatchSize: null }
        }
        pieces = halveChunk(chunks[0], summary)
        nextDepth += 1
      }
      const embedded: EmbeddedChunk[] = []
      for (const piece of pieces) {
        signal.throwIfAborted()
        if (lengthRetries.calls >= MAX_LENGTH_RETRY_CALLS) {
          skipTooLong(piece, summary)
          continue
        }
        // Charge isolation and halving requests, not independent transient retries.
        lengthRetries.calls += 1
        const result = await requestEmbeddingsAdaptive(credentials, [piece], signal, retry, summary, lengthRetries, nextDepth)
        appendEmbedded(embedded, result.embedded)
      }
      return { embedded, reducedBatchSize: null }
    }

    if ((!error.timedOut && !isBatchLimitError(error)) || chunks.length === 1) throw error

    // Only timeouts and explicit batch limits suggest smaller batches can help.
    // A permanently timing-out batch of size n takes at most
    // 4 * (floor(log2(n)) + 1) requests: each level halves
    // with floor, and the first failing sub-batch throws before any sibling runs.
    // For n = 8: four attempts each at 8, 4, 2, 1 = 16 requests, not a full tree.
    const chunkSize = (isBatchLimitError(error) ? reportedBatchLimit(error, chunks.length) : null)
      ?? Math.max(1, Math.floor(chunks.length / 2))
    const embedded: EmbeddedChunk[] = []
    let reducedBatchSize = chunkSize
    for (let start = 0; start < chunks.length;) {
      const batch = chunks.slice(start, start + reducedBatchSize)
      const result = await requestEmbeddingsAdaptive(credentials, batch, signal, retry, summary, lengthRetries)
      start += batch.length
      appendEmbedded(embedded, result.embedded)
      if (result.reducedBatchSize !== null) {
        reducedBatchSize = Math.min(reducedBatchSize, result.reducedBatchSize)
      }
    }
    return { embedded, reducedBatchSize }
  }
}

function parseSemanticQuery(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SemanticInputError('Semantic search request is required')
  }
  const body = input as Record<string, unknown>
  const query = stringField(body.query, 'Query', 1000)
  let scope
  try { scope = parseSearchScope(body.scope) }
  catch { throw new SemanticInputError('Invalid search scope') }
  if (!Array.isArray(body.modules) || body.modules.length < 1 || body.modules.length > 50) {
    throw new SemanticInputError('Modules must contain between 1 and 50 names')
  }
  const requested = body.modules.map((module, index) => stringField(module, `Module ${index + 1}`, 200))
  const limit = body.limit === undefined ? 50 : Number(body.limit)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new SemanticInputError('Result limit must be between 1 and 100')
  }
  return { query, scope, requested, limit }
}

function rankSemanticQuery(
  db: MachairaDatabase, table: string, chunks: 'semantic_chunks' | 'shared_semantic_chunks',
  runId: string, vector: readonly number[], modules: readonly string[],
  scope: ReturnType<typeof parseSemanticQuery>['scope'], limit: number
): SemanticSearchHit[] {
  const nearest = db.prepare(`
    SELECT chunk_id, distance FROM ${table}
    WHERE embedding MATCH ? AND k = ? AND run_id = ? AND module = ?
    ORDER BY distance
  `)
  // For a book-level scope, filter the indexed chunks before computing the top-k.
  // Scalar distance uses the same cosine metric as the unscoped vec0 query.
  const scopedNearest = scope === 'apocrypha' ? db.prepare(`
    SELECT v.chunk_id, vec_distance_cosine(v.embedding, ?) AS distance
    FROM ${chunks} c JOIN ${table} v ON v.chunk_id = c.id
    WHERE c.run_id = ? AND c.module = ? AND c.kind = 'scripture'
      AND c.book NOT IN (${CANONICAL_BOOKS.map(() => '?').join(',')})
    ORDER BY distance, v.chunk_id LIMIT ?
  `) : null
  const ranked: Array<{ chunkId: number | bigint; distance: number }> = []
  const queryVector = Buffer.from(new Float32Array(vector).buffer)
  for (const module of modules) {
    const rows = (scopedNearest
      ? scopedNearest.all(queryVector, runId, module, ...CANONICAL_BOOKS, limit)
      : nearest.all(queryVector, limit, runId, module)) as Array<{
      chunk_id: number | bigint
      distance: number
    }>
    ranked.push(...rows.map((row) => ({ chunkId: row.chunk_id, distance: row.distance })))
  }
  ranked.sort((left, right) => left.distance - right.distance)

  const getChunk = db.prepare(`
    SELECT module, book, book_name, chapter, verse, content, kind, locator
    FROM ${chunks} WHERE id = ? AND run_id = ?
  `)
  return ranked.slice(0, limit).flatMap<SemanticSearchHit>((match) => {
    const chunk = getChunk.get(match.chunkId, runId) as {
      module: string
      book: string
      book_name: string
      chapter: number
      verse: number
      content: string
      kind: 'scripture' | 'general-book'
      locator: string | null
    } | undefined
    if (!chunk) return []
    return chunk.kind === 'general-book' ? [{
      kind: 'general-book' as const,
      module: chunk.module,
      key: chunk.locator ?? chunk.book,
      title: chunk.book_name,
      content: chunk.content,
      distance: match.distance
    }] : [{
      kind: 'scripture' as const,
      module: chunk.module,
      book: chunk.book,
      bookName: chunk.book_name,
      chapter: chunk.chapter,
      verse: chunk.verse,
      content: chunk.content,
      distance: match.distance
    }]
  })
}

type SharedSearchRun = Pick<RunRow, 'id' | 'provider_signature' | 'module_signature' | 'dimension' | 'chunk_count' | 'trigger'>

function sharedIndexedModules(db: MachairaDatabase, run: SharedSearchRun, eligible: RepoModuleInfo[]): RepoModuleInfo[] | null {
  const byName = new Map(eligible.map((module) => [module.name, module]))
  const indexed = db.prepare(`
    SELECT DISTINCT module, kind FROM shared_semantic_chunks WHERE run_id = ?
  `).all(run.id) as { module: string; kind: string }[]
  const members: RepoModuleInfo[] = []
  for (const { module, kind } of indexed) {
    const current = byName.get(module)
    if (!current || current.kind !== kind) return null
    members.push(current)
  }
  // Promotion pins only the sources that supplied reusable chunks.
  const signedModules = run.trigger === null ? members : eligible
  return run.module_signature === sharedModuleSignature(signedModules) ? members : null
}

/** Query a published deployment index. This reader never uses personal provider or index state. */
export class SharedSemanticIndexSearch {
  private readonly corpus: SharedSemanticCorpus

  constructor(
    private readonly db: MachairaDatabase,
    private readonly providers: SharedEmbeddingProviderService,
    private readonly sources: Pick<SemanticSources, 'installed'> = DEFAULT_SOURCES
  ) {
    this.corpus = new SharedSemanticCorpus(db)
  }

  private snapshot(catalog: RepoModuleInfo[]) {
    if (this.db.prepare("SELECT 1 FROM shared_semantic_index_runs WHERE status = 'building'").get()) {
      throw new SemanticStateError('The shared semantic index is building; wait until it is ready')
    }
    const credentials = this.providers.credentials()
    const active = this.db.prepare(`
      SELECT run.id, run.provider_signature, run.module_signature, run.dimension, run.chunk_count, run.trigger
      FROM shared_semantic_active_index AS pointer
      JOIN shared_semantic_index_runs AS run ON run.id = pointer.run_id
      WHERE pointer.id = 1 AND run.status = 'ready'
    `).get() as SharedSearchRun | undefined
    if (!active) throw new SemanticStateError('Build the shared semantic index in Administration first')

    const eligible = this.corpus.eligibleModules(catalog)
    const members = sharedIndexedModules(this.db, active, eligible)
    if (active.provider_signature !== providerSignature(credentials.config) || !members) {
      throw new SemanticStateError('The shared semantic index is stale; rebuild it in Administration')
    }

    const table = active.dimension === null ? null : 'shared_' + vectorTable(active.dimension)
    if ((!table && active.chunk_count !== 0) || (table &&
        !this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table))) {
      throw new SemanticStateError('The shared semantic index is incomplete; rebuild it in Administration')
    }
    return { active, credentials, members, table }
  }

  async search(_userId: string, input: unknown, signal?: AbortSignal): Promise<SemanticSearchHit[]> {
    const { query, scope, requested, limit } = parseSemanticQuery(input)
    const initial = this.snapshot(await this.sources.installed())
    if (!initial.table) return []
    const names = new Set(initial.members.filter((module) => scopeIncludesKind(scope, module.kind)).map((module) => module.name))
    const modules = [...new Set(requested)].filter((module) => names.has(module))
    if (modules.length === 0) return []

    const [vector] = await requestEmbeddings(initial.credentials, [query], signal)
    const current = this.snapshot(await this.sources.installed())
    if (current.active.id !== initial.active.id ||
        current.active.provider_signature !== initial.active.provider_signature ||
        current.active.module_signature !== initial.active.module_signature ||
        current.credentials.apiKey !== initial.credentials.apiKey || !current.table) {
      throw new SemanticStateError('The shared semantic index or its configuration changed during search; try again')
    }
    if (vector.length !== current.active.dimension) {
      throw new SemanticStateError('The provider embedding dimension changed; rebuild the index')
    }
    return rankSemanticQuery(this.db, current.table, 'shared_semantic_chunks',
      current.active.id, vector, modules, scope, limit)
  }
}

export interface SemanticIndexOptions {
  retryBackoffMs?: readonly number[]
  logError?: (error: unknown) => void
}

export class SemanticIndexService {
  private readonly jobs = new Map<string, { controller: AbortController; done: Promise<void> }>()
  private readonly starting = new Set<string>()
  private stopping = false
  private readonly sharedCorpus?: SharedSemanticCorpus
  private readonly sharedSearch?: SharedSemanticIndexSearch
  private readonly prefix: '' | 'shared_'
  private readonly ownerColumn: 'user_id' | 'deployment_id'

  constructor(
    private readonly db: MachairaDatabase,
    private readonly providers: EmbeddingProviderService | SharedEmbeddingProviderService,
    private readonly sources: SemanticSources = DEFAULT_SOURCES,
    private readonly options: SemanticIndexOptions = {}
  ) {
    if (providers instanceof SharedEmbeddingProviderService) {
      this.sharedCorpus = new SharedSemanticCorpus(db)
      this.sharedSearch = new SharedSemanticIndexSearch(db, providers, sources)
    }
    this.prefix = this.sharedCorpus ? 'shared_' : ''
    this.ownerColumn = this.sharedCorpus ? 'deployment_id' : 'user_id'
  }

  private owner(userId: string): string | number {
    return this.sharedCorpus ? 1 : userId
  }

  startInterruptedJobs(): void {
    const interrupted = this.db.prepare(`
      SELECT * FROM ${this.prefix}semantic_index_runs WHERE status = 'building'
    `).all() as RunRow[]
    for (const run of interrupted) {
      const userId = this.sharedCorpus ? '' : run.user_id
      if (this.jobs.has(userId)) continue
      this.db.prepare(`
        UPDATE ${this.prefix}semantic_index_runs SET restarted = 1, trigger = 'restart', restart_status = NULL
        WHERE id = ?
      `).run(run.id)
      this.launch(userId, run.id)
    }
  }

  async stop(): Promise<void> {
    this.stopping = true
    for (const job of this.jobs.values()) job.controller.abort()
    await Promise.all([...this.jobs.values()].map((job) => job.done))
  }

  private logError(error: unknown): void {
    try {
      const diagnostic = error instanceof EmbeddingProviderError
        ? storedFailure(error.code, error.message) : error
      if (this.options.logError) this.options.logError(diagnostic)
      else console.error('Semantic index background job:', diagnostic)
    } catch {
      // Logging must never cause a detached job to reject.
    }
  }

  corpusPreferences(userId: string): Record<string, boolean> {
    const rows = this.db.prepare(`
      SELECT module, ai_enabled FROM corpus_module_preferences WHERE user_id = ?
    `).all(userId) as Array<{ module: string; ai_enabled: number }>
    return Object.fromEntries(rows.map((row) => [row.module, row.ai_enabled === 1]))
  }

  setCorpusPreference(userId: string, input: unknown): { module: string; enabled: boolean } {
    const { module, enabled } = parseCorpusPreference(input)
    this.db.prepare(`
      INSERT INTO corpus_module_preferences
        (user_id, module, ai_enabled, license_acknowledged_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, module) DO UPDATE SET
        ai_enabled = excluded.ai_enabled,
        license_acknowledged_at = CASE
          WHEN excluded.ai_enabled = 1 THEN excluded.license_acknowledged_at
          ELSE corpus_module_preferences.license_acknowledged_at
        END,
        updated_at = excluded.updated_at
    `).run(userId, module, enabled ? 1 : 0, enabled ? Date.now() : null, Date.now())
    return { module, enabled }
  }

  async readCorpusPreferences(userId: string): Promise<Record<string, boolean>> {
    return this.sharedCorpus
      ? this.sharedCorpus.preferences(await this.sources.installed())
      : this.corpusPreferences(userId)
  }

  async writeCorpusPreference(userId: string, input: unknown): Promise<{ module: string; enabled: boolean }> {
    return this.sharedCorpus
      ? this.sharedCorpus.setPreference(input, await this.sources.installed())
      : this.setCorpusPreference(userId, input)
  }

  private async eligibleModules(userId: string): Promise<RepoModuleInfo[]> {
    const installed = await this.sources.installed()
    if (this.sharedCorpus) return this.sharedCorpus.eligibleModules(installed)
    const preferences = this.corpusPreferences(userId)
    return installed
      .filter((module) => !module.locked && (module.kind === 'scripture' || module.kind === 'general-book'))
      .filter((module) => module.aiEligibility === 'public-domain' || preferences[module.name] === true)
      .sort((left, right) => left.name.localeCompare(right.name))
  }

  private buildingRun(userId: string): RunRow | null {
    return this.db.prepare(`
      SELECT * FROM ${this.prefix}semantic_index_runs WHERE ${this.ownerColumn} = ? AND status = 'building'
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `).get(this.owner(userId)) as RunRow | undefined ?? null
  }

  private failOrphanedRun(run: RunRow): void {
    this.db.transaction(() => {
      this.cleanupVectors(run.id, run.dimension)
      this.db.prepare(`DELETE FROM ${this.prefix}semantic_chunks WHERE run_id = ?`).run(run.id)
      this.db.prepare(`
        UPDATE ${this.prefix}semantic_index_runs SET status = 'failed', chunk_count = 0, completed_at = ?, error = ?, error_code = ?, checkpoint_json = NULL,
          indexed_source_count = NULL, skipped_empty_count = 0, skipped_too_long_count = NULL, split_count = 0, truncated_count = 0
        WHERE id = ?
      `).run(Date.now(), SEMANTIC_FAILURE_MESSAGES.orphaned, 'orphaned', run.id)
    })()
  }

  private nextManualRebuildAt(userId: string, now = Date.now()): number | null {
    const starts = this.db.prepare(`
      SELECT started_at FROM ${this.prefix}semantic_manual_starts WHERE ${this.ownerColumn} = ? AND started_at > ?
      ORDER BY started_at DESC LIMIT 2
    `).all(this.owner(userId), now - MANUAL_REBUILD_WINDOW_MS) as { started_at: number }[]
    return starts.length === 2 ? starts[1].started_at + MANUAL_REBUILD_WINDOW_MS : null
  }

  private statusFromRows(userId: string, modules?: RepoModuleInfo[]): SemanticIndexStatus {
    const provider = this.providers.get(userId)
    const active = this.activeRun(userId)
    const running = this.buildingRun(userId)
    const latest = this.latestFinishedRun(userId)
    const failure = latest?.status === 'failed' ? latest : null
    const failureMessage = failure ? storedFailure(failure.error_code, failure.error).message : null
    const staleReason = active && provider
      ? active.provider_signature !== providerSignature(provider) ? 'embedding provider changed'
        : (modules && this.sharedCorpus
            ? sharedIndexedModules(this.db, active, modules) === null
            : active.module_signature !== (modules ? moduleSignature(modules) : running?.module_signature ?? active.module_signature))
          ? 'library changed' : null
      : null
    return {
      state: running ? 'building' : !provider ? 'unconfigured' : active
        ? staleReason ? 'stale' : 'ready' : failure ? 'error' : 'empty',
      chunkCount: provider ? active?.chunk_count ?? 0 : 0,
      summary: provider && active && active.indexed_source_count !== null ? {
        indexedSourceCount: active.indexed_source_count,
        skippedEmptyCount: active.skipped_empty_count,
        skippedTooLongCount: active.skipped_too_long_count,
        splitCount: active.split_count,
        truncatedCount: active.truncated_count
      } : null,
      modules: provider && active ? this.runModules(active.id) : [],
      model: provider && active ? provider.model : null,
      updatedAt: provider ? active?.completed_at ?? null : null,
      lastError: !provider && failureMessage === PROVIDER_REQUIRED ? PROVIDER_REMOVED : failureMessage,
      lastErrorAt: failure?.completed_at ?? null,
      staleReason,
      nextManualRebuildAt: this.nextManualRebuildAt(userId),
      job: running ? {
        processed: running.chunk_count,
        planned: running.planned,
        percent: running.planned ? Math.floor(running.chunk_count / running.planned * 100) : 0,
        restarted: running.restarted === 1,
        restartStatus: running.restart_status,
        retries: running.retries,
        startedAt: running.created_at
      } : null
    }
  }

  async status(userId: string): Promise<SemanticIndexStatus> {
    if (this.sharedCorpus) userId = ''
    if (this.buildingRun(userId) || !this.providers.get(userId)) return this.statusFromRows(userId)
    return this.statusFromRows(userId, await this.eligibleModules(userId))
  }

  async rebuild(userId: string): Promise<SemanticIndexStatus> {
    if (this.sharedCorpus) userId = ''
    const run = this.buildingRun(userId)
    if (this.starting.has(userId) || this.jobs.has(userId) || (run && (this.stopping || this.sharedCorpus))) {
      throw new SemanticStateError('An index rebuild is already running')
    }
    // A building row without a live job or a start in flight is orphaned.
    // Preserve interrupted runs during shutdown for restart instead.
    if (run) this.failOrphanedRun(run)
    const nextAllowedAt = this.nextManualRebuildAt(userId)
    if (nextAllowedAt !== null) throw new SemanticRebuildLimitError(nextAllowedAt)
    this.starting.add(userId)
    try {
      const credentials = this.providers.credentials(userId)
      const modules = await this.eligibleModules(userId)
      if (modules.length === 0) throw new SemanticStateError('Install a public-domain corpus or enable an installed module for AI processing first')
      if (this.stopping) throw new SemanticStateError('The server is shutting down')
      const runId = randomUUID()
      const now = Date.now()
      this.db.transaction(() => {
        // A shared building row remains owned by the startup/recovery path.
        // Serialize admission against other connections to the same database.
        if (this.sharedCorpus) {
          if (this.buildingRun(userId)) throw new SemanticStateError('An index rebuild is already running')
          const next = this.nextManualRebuildAt(userId, now)
          if (next !== null) throw new SemanticRebuildLimitError(next)
        }
        this.db.prepare(`
          INSERT INTO ${this.prefix}semantic_index_runs
            (id, ${this.ownerColumn}, provider_signature, module_signature, status, created_at, trigger)
          VALUES (?, ?, ?, ?, 'building', ?, 'manual')
        `).run(runId, this.owner(userId), providerSignature(credentials.config),
          this.sharedCorpus ? sharedModuleSignature(modules) : moduleSignature(modules), now)
        this.db.prepare(`DELETE FROM ${this.prefix}semantic_manual_starts WHERE ${this.ownerColumn} = ? AND started_at <= ?`)
          .run(this.owner(userId), now - MANUAL_REBUILD_WINDOW_MS)
        this.db.prepare(`INSERT INTO ${this.prefix}semantic_manual_starts (run_id, ${this.ownerColumn}, started_at) VALUES (?, ?, ?)`)
          .run(runId, this.owner(userId), now)
      }).immediate()
      this.launch(userId, runId, { credentials, modules })
      return this.statusFromRows(userId, modules)
    } finally {
      this.starting.delete(userId)
    }
  }

  async cancel(userId: string): Promise<SemanticIndexStatus> {
    if (this.sharedCorpus) userId = ''
    const job = this.jobs.get(userId)
    const run = this.buildingRun(userId)
    if (!run || (!job && (this.starting.has(userId) || this.stopping || this.sharedCorpus))) {
      throw new SemanticStateError('No index rebuild is running')
    }
    if (job) {
      job.controller.abort()
      await job.done
    } else {
      this.failOrphanedRun(run)
    }
    return this.status(userId)
  }

  private launch(
    userId: string,
    runId: string,
    setup?: { credentials: ReturnType<EmbeddingProviderService['credentials']>; modules: RepoModuleInfo[] }
  ): void {
    const controller = new AbortController()
    const done = Promise.resolve().then(() => this.performRebuild(userId, runId, controller.signal, setup))
      .catch((error: unknown) => this.logError(error))
      .finally(() => {
        if (this.jobs.get(userId)?.controller === controller) this.jobs.delete(userId)
      })
      .then(() => undefined)
    this.jobs.set(userId, { controller, done })
  }

  private saveBatchCheckpoint(runId: string, dimension: number | null, processed: number, planned: number,
    summary: RebuildSummary, checkpoint: RebuildCheckpoint): void {
    this.db.prepare(`
      UPDATE ${this.prefix}semantic_index_runs SET dimension = ?, chunk_count = ?, planned = ?, indexed_source_count = ?,
        skipped_empty_count = ?, skipped_too_long_count = ?, split_count = ?, truncated_count = ?, checkpoint_json = ?
      WHERE id = ?
    `).run(dimension, processed, planned, summary.indexedSourceCount, summary.skippedEmptyCount,
      summary.skippedTooLongCount, summary.splitCount, summary.truncatedCount, JSON.stringify(checkpoint), runId)
  }

  private checkpointCountsMatch(run: RunRow): boolean {
    const count = this.db.prepare(`SELECT count(*) AS n FROM ${this.prefix}semantic_chunks WHERE run_id = ?`).get(run.id) as { n: number }
    if (count.n !== run.chunk_count) return false
    if (run.dimension === null) return true
    const table = this.prefix + vectorTable(run.dimension)
    if (!this.db.prepare('SELECT 1 FROM sqlite_master WHERE name = ? AND type = ?').get(table, 'table')) return false
    const vectors = this.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE run_id = ?`).get(run.id) as { n: number }
    return vectors.n === run.chunk_count
  }

  private async performRebuild(
    userId: string,
    runId: string,
    signal: AbortSignal,
    setup?: { credentials: ReturnType<EmbeddingProviderService['credentials']>; modules: RepoModuleInfo[] }
  ): Promise<void> {
    const run = this.db.prepare(`SELECT * FROM ${this.prefix}semantic_index_runs WHERE id = ? AND ${this.ownerColumn} = ?`)
      .get(runId, this.owner(userId)) as RunRow | undefined
    if (!run) return
    let dimension = run.dimension
    let previous: RunRow | null
    try {
      signal.throwIfAborted()
      if (!setup && !this.providers.get(userId)) throw new SemanticStateError(PROVIDER_REMOVED)
      const credentials = setup?.credentials ?? this.providers.credentials(userId)
      const modules = setup?.modules ?? await this.eligibleModules(userId)
      if (modules.length === 0) throw new SemanticStateError('Install a public-domain corpus or enable an installed module for AI processing first')
      const providerSig = providerSignature(credentials.config)
      const signatureFor = this.sharedCorpus ? sharedModuleSignature : moduleSignature
      const moduleSig = signatureFor(modules)

      // Stage the exact corpus once so the denominator and embedded content agree.
      const chunks: StagedChunk[][] = []
      const summary: RebuildSummary = {
        indexedSourceCount: 0, skippedEmptyCount: 0, skippedTooLongCount: 0, splitCount: 0, truncatedCount: 0
      }
      let planned = 0
      for (const module of modules) {
        signal.throwIfAborted()
        const pending: StagedChunk[] = []
        if (module.kind === 'general-book') {
          const entries = await this.sources.generalBookEntries?.(module.name) ?? []
          signal.throwIfAborted()
          let ordinal = 0
          for (const entry of entries) {
            ordinal += 1
            stageChunk({ kind: 'general-book', module: module.name, book: entry.key, bookName: entry.title, chapter: 0, verse: ordinal, content: entry.content, locator: entry.key }, pending, summary)
          }
        } else {
          for (const book of await this.sources.books(module.name)) {
            for (let chapter = 1; chapter <= book.chapters; chapter += 1) {
              signal.throwIfAborted()
              const plain = this.sources.chapterWithSummary
                ? await this.sources.chapterWithSummary(module.name, book.code, chapter)
                : { verses: await this.sources.chapter(module.name, book.code, chapter), skippedEmptyCount: 0 }
              summary.skippedEmptyCount += plain.skippedEmptyCount
              for (const verse of plain.verses) {
                stageChunk({ ...verse, kind: 'scripture', locator: `${verse.book}.${verse.chapter}.${verse.verse}` }, pending, summary)
              }
            }
          }
        }
        planned += pending.length
        chunks.push(pending)
      }
      signal.throwIfAborted()
      if (planned === 0) throw new SemanticStateError('Installed modules contained no indexable text')
      const planSignature = stagedPlanSignature(chunks, summary)
      let restartStatus: RestartStatus | null = !setup
        ? run.provider_signature !== providerSig ? 'provider-changed'
          : run.module_signature !== moduleSig ? 'modules-changed' : 'checkpoint-invalid'
        : null
      const checkpoint = restartStatus === 'checkpoint-invalid' && readCheckpoint(run, chunks, planSignature)
      let cursor = normalizeCursor(chunks, 0, 0)
      let processed = 0
      let effectiveBatchSize = credentials.config.batchSize
      const lengthRetries = { calls: 0 }

      // A valid checkpoint and its vectors were written in the same SQLite
      // transaction. Verify the persisted counts before trusting the cursor.
      if (checkpoint && this.checkpointCountsMatch(run)) {
        restartStatus = 'resumed'
        cursor = { moduleIndex: checkpoint.moduleIndex, offset: checkpoint.offset }
        if (checkpoint.nextSource) Object.assign(chunks[cursor.moduleIndex][cursor.offset].source, checkpoint.nextSource)
        processed = run.chunk_count
        planned = run.planned
        summary.indexedSourceCount = run.indexed_source_count!
        summary.skippedEmptyCount = run.skipped_empty_count
        summary.skippedTooLongCount = run.skipped_too_long_count!
        summary.splitCount = run.split_count
        summary.truncatedCount = run.truncated_count
        effectiveBatchSize = Math.min(checkpoint.effectiveBatchSize, credentials.config.batchSize)
        lengthRetries.calls = checkpoint.lengthRetryCalls
        this.db.prepare(`UPDATE ${this.prefix}semantic_index_runs SET restart_status = ? WHERE id = ?`)
          .run(restartStatus, runId)
      } else {
        // Old, incompatible or damaged checkpoints cannot retain any staged
        // work. Keep the previous published index and the original manual cap.
        this.db.transaction(() => {
          if (!setup) {
            this.cleanupVectors(runId, dimension)
            this.db.prepare(`DELETE FROM ${this.prefix}semantic_chunks WHERE run_id = ?`).run(runId)
            dimension = null
            this.db.prepare(`UPDATE ${this.prefix}semantic_index_runs SET retries = 0, created_at = ?, restart_status = ? WHERE id = ?`)
              .run(Date.now(), restartStatus, runId)
          }
          this.db.prepare(`UPDATE ${this.prefix}semantic_index_runs SET provider_signature = ?, module_signature = ? WHERE id = ?`)
            .run(providerSig, moduleSig, runId)
          this.saveBatchCheckpoint(runId, dimension, processed, planned, summary,
            checkpointAt(chunks, cursor, planSignature, effectiveBatchSize, lengthRetries.calls))
        })()
      }
      const requiresConsent = modules
        .filter((module) => module.aiEligibility !== 'public-domain')
        .map((module) => module.name)
      const verifyRebuildInputs = () => {
        const current = this.providers.credentials(userId)
        if (providerSignature(current.config) !== providerSig || current.apiKey !== credentials.apiKey) {
          throw new SemanticStateError(SEMANTIC_FAILURE_MESSAGES.rebuild_provider_changed)
        }
        if (requiresConsent.length > 0) {
          const preferences = this.sharedCorpus
            ? this.sharedCorpus.preferences(modules)
            : this.corpusPreferences(userId)
          if (requiresConsent.some((name) => preferences[name] !== true)) {
            throw new SemanticStateError(SEMANTIC_FAILURE_MESSAGES.rebuild_corpus_changed)
          }
        }
      }
      const retry: RetryOptions = {
        backoffMs: this.options.retryBackoffMs ?? REBUILD_BACKOFF_MS,
        beforeRequest: async () => {
          if (this.sharedCorpus && sharedModuleSignature(await this.eligibleModules(userId)) !== moduleSig) {
            throw new SemanticStateError(SEMANTIC_FAILURE_MESSAGES.rebuild_corpus_changed)
          }
          verifyRebuildInputs()
        },
        onRetry: () => {
          this.db.prepare(`UPDATE ${this.prefix}semantic_index_runs SET retries = retries + 1 WHERE id = ?`).run(runId)
        }
      }
      while (cursor.moduleIndex < chunks.length) {
        signal.throwIfAborted()
        const pending = chunks[cursor.moduleIndex]
        const batch = pending.slice(cursor.offset, cursor.offset + effectiveBatchSize)
        const result = await requestEmbeddingsAdaptive(credentials, batch, signal, retry, summary, lengthRetries)
        signal.throwIfAborted()
        if (result.reducedBatchSize !== null) {
          effectiveBatchSize = Math.min(effectiveBatchSize, result.reducedBatchSize)
        }
        const embedded = result.embedded
        // A provider-side split can add chunks, and a skip can remove them.
        planned += embedded.length - batch.length
        const next = normalizeCursor(chunks, cursor.moduleIndex, cursor.offset + batch.length)
        this.db.transaction(() => {
          if (embedded.length > 0) {
            const batchDimension = embedded[0].vector.length
            if (dimension === null) dimension = batchDimension
            else if (batchDimension !== dimension) {
              throw new EmbeddingProviderError(fixedFailure('rebuild_dimension_changed'))
            }
            const table = ensureVectorTable(this.db, dimension, this.prefix)
            const insertChunk = this.db.prepare(`
              INSERT INTO ${this.prefix}semantic_chunks
                (run_id, module, book, book_name, chapter, verse, content, kind, locator, part)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `)
            const insertVector = this.db.prepare(`
              INSERT INTO ${table} (chunk_id, embedding, run_id, module) VALUES (?, ?, ?, ?)
            `)
            for (const { chunk, vector } of embedded) {
              // Parts of the same source may span batches or be split again.
              const part = chunk.source.indexedParts++
              if (part === 0) summary.indexedSourceCount += 1
              const inserted = insertChunk.run(
                runId, chunk.module, chunk.book, chunk.bookName,
                chunk.chapter, chunk.verse, chunk.content, chunk.kind, chunk.locator, part
              )
              insertVector.run(
                BigInt(inserted.lastInsertRowid), Buffer.from(new Float32Array(vector).buffer), runId, chunk.module
              )
            }
            processed += embedded.length
          }
          // Even an all-skipped batch advances the cursor and summary. A kill
          // cannot commit vectors without the matching next-batch checkpoint.
          this.saveBatchCheckpoint(runId, dimension, processed, planned, summary,
            checkpointAt(chunks, next, planSignature, effectiveBatchSize, lengthRetries.calls))
        })()
        cursor = next
      }

      const currentModules = await this.eligibleModules(userId)
      signal.throwIfAborted()
      verifyRebuildInputs()
      if (signatureFor(currentModules) !== moduleSig) {
        throw new SemanticStateError(SEMANTIC_FAILURE_MESSAGES.rebuild_corpus_changed)
      }
      if (summary.indexedSourceCount === 0) throw new SemanticStateError(NOTHING_INDEXED)
      previous = this.activeRun(userId)
      this.db.transaction(() => {
        this.db.prepare(`
          UPDATE ${this.prefix}semantic_index_runs SET status = 'ready', chunk_count = ?, completed_at = ?, error = NULL, error_code = NULL, checkpoint_json = NULL,
            indexed_source_count = ?, skipped_empty_count = ?, skipped_too_long_count = ?, split_count = ?, truncated_count = ?
          WHERE id = ?
        `).run(processed, Date.now(), summary.indexedSourceCount, summary.skippedEmptyCount,
          summary.skippedTooLongCount, summary.splitCount, summary.truncatedCount, runId)
        const pointer = this.sharedCorpus ? 'id' : 'user_id'
        const table = this.sharedCorpus ? 'shared_semantic_active_index' : 'semantic_active_indexes'
        this.db.prepare(`
          INSERT INTO ${table} (${pointer}, run_id)
          VALUES (?, ?) ON CONFLICT(${pointer}) DO UPDATE SET run_id = excluded.run_id
        `).run(this.owner(userId), runId)
      })()
    } catch (error) {
      // Shutdown leaves the durable row and committed checkpoint building.
      if (this.stopping) return
      // Keep operator diagnostics in the server log, never in the persisted/public status.
      if (!signal.aborted) this.logError(error)
      const failure = signal.aborted
        ? fixedFailure(this.activeRun(userId) ? 'cancelled_previous' : 'cancelled_empty')
        : error instanceof EmbeddingProviderError ? storedFailure(error.code, error.message)
          : error instanceof SemanticStateError ? knownFailure(error.message) : fixedFailure('rebuild_failed')
      this.db.transaction(() => {
        this.cleanupVectors(runId, dimension)
        this.db.prepare(`DELETE FROM ${this.prefix}semantic_chunks WHERE run_id = ?`).run(runId)
        this.db.prepare(`
          UPDATE ${this.prefix}semantic_index_runs SET status = 'failed', chunk_count = 0, completed_at = ?, error = ?, error_code = ?, checkpoint_json = NULL,
          indexed_source_count = NULL, skipped_empty_count = 0, skipped_too_long_count = NULL, split_count = 0, truncated_count = 0
          WHERE id = ?
        `).run(Date.now(), failure.message, failure.code, runId)
      })()
      return
    }

    // Promotion is the commit point. Neither cleanup nor a status failure can
    // roll back a published run or reach the staged-run failure handler above.
    try {
      if (previous && previous.id !== runId) this.removeRun(previous)
      await this.status(userId)
    } catch (error) {
      this.logError(error)
    }
  }

  async search(userId: string, input: unknown, signal?: AbortSignal): Promise<SemanticSearchHit[]> {
    if (this.sharedSearch) return this.sharedSearch.search(userId, input, signal)
    const { query, scope, requested, limit } = parseSemanticQuery(input)

    const installed = await this.eligibleModules(userId)
    if (this.buildingRun(userId)) throw new SemanticStateError('The semantic index is building; wait until it is ready')
    const credentials = this.providers.credentials(userId)
    const original = this.activeRun(userId)
    if (!original) throw new SemanticStateError('Build the semantic index in Settings first')
    if (
      original.provider_signature !== providerSignature(credentials.config)
      || original.module_signature !== moduleSignature(installed)
    ) throw new SemanticStateError('The semantic index is stale; rebuild it in Settings')

    if (original.dimension === null && original.chunk_count === 0) return []
    if (original.dimension === null) throw new SemanticStateError('Build the semantic index in Settings first')

    const installedNames = new Set(installed.filter((module) => scopeIncludesKind(scope, module.kind)).map((module) => module.name))
    const modules = [...new Set(requested)].filter((module) => installedNames.has(module))
    if (modules.length === 0) return []
    const [vector] = await requestEmbeddings(credentials, [query], signal)

    // A rebuild may have promoted a new run and removed the original vectors while
    // the provider was computing the query. Refresh compatibility and select the
    // active run after the last await; ranking below is synchronous.
    const currentModules = await this.eligibleModules(userId)
    const currentProvider = this.providers.get(userId)
    const active = this.activeRun(userId)
    if (!active || !currentProvider ||
      providerSignature(currentProvider) !== original.provider_signature ||
      moduleSignature(currentModules) !== original.module_signature ||
      active.provider_signature !== original.provider_signature ||
      active.module_signature !== original.module_signature
    ) throw new SemanticStateError('The semantic index or its configuration changed during search; try again')
    if (active.dimension === null && active.chunk_count === 0) return []
    if (vector.length !== active.dimension) {
      throw new SemanticStateError('The provider embedding dimension changed; rebuild the index')
    }
    const table = ensureVectorTable(this.db, active.dimension, this.prefix)
    return rankSemanticQuery(this.db, table, 'semantic_chunks', active.id, vector, modules, scope, limit)
  }

  /**
   * Find neighbors for already-indexed Scripture without contacting the embedding provider.
   * Range and chapter seeds use the mean of their stored verse vectors.
   */
  async neighbors(
    userId: string,
    seed: SemanticPassageSeed,
    limit = 4
  ): Promise<SemanticNeighborResult> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
      throw new SemanticInputError('Neighbor limit must be between 1 and 20')
    }
    const status = await this.status(userId)
    if (status.state !== 'ready') return { state: status.state, results: [] }

    const active = this.activeRun(userId)
    if (!active || active.dimension === null) return { state: status.state, results: [] }
    const table = ensureVectorTable(this.db, active.dimension, this.prefix)
    const sourceChunks = this.db.prepare(`
      SELECT id, verse FROM ${this.prefix}semantic_chunks
      WHERE run_id = ? AND module = ? AND book = ? AND chapter = ?
        AND (? IS NULL OR verse >= ?)
        AND (? IS NULL OR verse <= ?)
      ORDER BY verse
    `).all(
      active.id, seed.module, seed.book, seed.chapter,
      seed.verseStart, seed.verseStart,
      seed.verseEnd, seed.verseEnd
    ) as Array<{ id: number | bigint; verse: number }>
    if (sourceChunks.length === 0) return { state: status.state, results: [] }

    const getVector = this.db.prepare(`SELECT embedding FROM ${table} WHERE chunk_id = ? AND run_id = ?`)
    const average = new Float32Array(active.dimension)
    let vectorCount = 0
    for (const chunk of sourceChunks) {
      const row = getVector.get(chunk.id, active.id) as { embedding: Buffer } | undefined
      if (!row) continue
      // Copy out of Node's pooled Buffer so the Float32Array always starts at an aligned offset.
      const vector = new Float32Array(Uint8Array.from(row.embedding).buffer)
      if (vector.length !== active.dimension) continue
      for (let index = 0; index < vector.length; index += 1) average[index] += vector[index]
      vectorCount += 1
    }
    if (vectorCount === 0) return { state: status.state, results: [] }
    for (let index = 0; index < average.length; index += 1) average[index] /= vectorCount
    const magnitude = Math.sqrt(average.reduce((sum, value) => sum + value * value, 0))
    if (!Number.isFinite(magnitude) || magnitude <= Number.EPSILON) {
      return { state: status.state, results: [] }
    }

    const nearest = this.db.prepare(`
      SELECT chunk_id, distance FROM ${table}
      WHERE embedding MATCH ? AND k = ? AND run_id = ? AND module = ?
      ORDER BY distance
    `).all(
      Buffer.from(average.buffer),
      Math.min(512, limit + sourceChunks.length + 8),
      active.id,
      seed.module
    ) as Array<{ chunk_id: number | bigint; distance: number }>
    const sourceIds = new Set(sourceChunks.map((chunk) => String(chunk.id)))
    const getChunk = this.db.prepare(`
      SELECT module, book, book_name, chapter, verse, content, kind
      FROM ${this.prefix}semantic_chunks WHERE id = ? AND run_id = ?
    `)
    return {
      state: status.state,
      results: nearest.flatMap((match) => {
        if (sourceIds.has(String(match.chunk_id))) return []
        const chunk = getChunk.get(match.chunk_id, active.id) as {
          module: string
          book: string
          book_name: string
          chapter: number
          verse: number
          content: string
          kind: 'scripture' | 'general-book'
        } | undefined
        return chunk && chunk.kind === 'scripture' ? [{
          kind: 'scripture' as const,
          module: chunk.module,
          book: chunk.book,
          bookName: chunk.book_name,
          chapter: chunk.chapter,
          verse: chunk.verse,
          content: chunk.content,
          distance: match.distance
        }] : []
      }).slice(0, limit)
    }
  }

  /** Compare aggregate centroids using only the current account's stored Scripture vectors.
   * One pass over the installed translation bounds work by corpus size, not edge count.
   * L2 distances between means are descriptive; they are not probabilities.
   */
  async mapDistances(
    userId: string, module: string, nodes: CrossReferenceMapNode[], edges: CrossReferenceMapEdge[]
  ): Promise<CrossReferenceMapSimilarity> {
    const status = await this.status(userId)
    const empty = { state: status.state, distances: edges.map(() => null) }
    if (status.state !== 'ready' || !status.modules.includes(module)) return empty
    const active = this.activeRun(userId)
    if (!active?.dimension) return empty
    const table = ensureVectorTable(this.db, active.dimension, this.prefix)
    const byScope = new Map<string, string[]>()
    for (const node of nodes) {
      const key = `${node.book}/${node.chapter ?? ''}/${node.verse ?? ''}`
      const ids = byScope.get(key) ?? []
      // Merged canonical verses may resolve to the same stored translation verse.
      if (!ids.includes(node.id)) ids.push(node.id)
      byScope.set(key, ids)
    }
    const sums = new Map<string, { sum: Float64Array; count: number }>()
    const rows = this.db.prepare(`SELECT c.book, c.chapter, c.verse, v.embedding
      FROM ${this.prefix}semantic_chunks c JOIN ${table} v ON v.chunk_id = c.id AND v.run_id = c.run_id
      WHERE c.run_id = ? AND c.module = ? AND c.kind = 'scripture'`).iterate(active.id, module)
    for (const raw of rows) {
      const row = raw as { book: string; chapter: number; verse: number; embedding: Buffer }
      const ids = byScope.get(`${row.book}/${row.chapter}/${row.verse}`)
        ?? byScope.get(`${row.book}/${row.chapter}/`) ?? byScope.get(`${row.book}//`)
      if (!ids || row.embedding.byteLength !== active.dimension * 4) continue
      const vector = new Float32Array(Uint8Array.from(row.embedding).buffer)
      if (!vector.every(Number.isFinite)) continue
      for (const id of ids) {
        let entry = sums.get(id)
        if (!entry) { entry = { sum: new Float64Array(active.dimension), count: 0 }; sums.set(id, entry) }
        for (let i = 0; i < vector.length; i++) entry.sum[i] += vector[i]
        entry.count++
      }
    }
    return { state: status.state, distances: edges.map((edge) => {
      const a = sums.get(edge.source), b = sums.get(edge.target)
      if (!a || !b) return null
      let squared = 0
      for (let i = 0; i < a.sum.length; i++) squared += (a.sum[i] / a.count - b.sum[i] / b.count) ** 2
      const distance = Math.sqrt(squared)
      return Number.isFinite(distance) ? distance : null
    }) }
  }

  private activeRun(userId: string): RunRow | null {
    const pointer = this.sharedCorpus ? 'id' : 'user_id'
    const table = this.sharedCorpus ? 'shared_semantic_active_index' : 'semantic_active_indexes'
    return this.db.prepare(`
      SELECT r.* FROM ${table} a
      JOIN ${this.prefix}semantic_index_runs r ON r.id = a.run_id
      WHERE a.${pointer} = ? AND r.status = 'ready'
    `).get(this.owner(userId)) as RunRow | undefined ?? null
  }

  private latestFinishedRun(userId: string): RunRow | null {
    return this.db.prepare(`
      SELECT * FROM ${this.prefix}semantic_index_runs WHERE ${this.ownerColumn} = ? AND status != 'building' ORDER BY completed_at DESC, rowid DESC LIMIT 1
    `).get(this.owner(userId)) as RunRow | undefined ?? null
  }

  private runModules(runId: string): string[] {
    return (this.db.prepare(`
      SELECT DISTINCT module FROM ${this.prefix}semantic_chunks WHERE run_id = ? ORDER BY module
    `).all(runId) as Array<{ module: string }>).map((row) => row.module)
  }

  private cleanupVectors(runId: string, dimension: number | null): void {
    if (dimension === null) return
    const table = ensureVectorTable(this.db, dimension, this.prefix)
    this.db.prepare(`DELETE FROM ${table} WHERE run_id = ?`).run(runId)
  }

  private removeRun(run: RunRow): void {
    this.cleanupVectors(run.id, run.dimension)
    this.db.prepare(`DELETE FROM ${this.prefix}semantic_index_runs WHERE id = ?`).run(run.id)
  }
}
