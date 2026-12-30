// Typed client for the local SWORD backend (proxied at /api in dev).

import type { StudyCitation, ChapterVerseMapping, CrossReferenceMapScope, CrossReferenceMapPayload, CrossReferenceMapSimilarity, ReadingCursor, UserPreferences, ScriptureTarget, VerseSpeechReference } from '@machaira/scripture'
export type { ScriptureTarget } from '@machaira/scripture'
export type SearchScope = 'all' | 'scripture' | 'apocrypha' | 'ancient-writings'

export interface TranslationReferences {
  visibleAccounts: number
  memberPins: number
  adminPinned: boolean
  total: number
}

export interface TranslationAccess {
  visible: boolean
  references?: TranslationReferences
}

export interface ModuleInfo {
  id: string
  name: string
  type: string
  description: string
  language: string
  abbreviation?: string
  distributionLicense?: string
  repository?: string
  version?: string
  versification?: string
  size?: number
  about?: string
  hasStrongs: boolean
  hasGreekStrongsKeys: boolean
  hasHebrewStrongsKeys: boolean
  hasFootnotes: boolean
  hasHeadings: boolean
  hasRedLetterWords: boolean
  hasCrossReferences: boolean
  locked: boolean
  installed: boolean
  /** Personal visibility for installed scripture; absent on legacy catalogs. */
  visible?: boolean
  references?: TranslationReferences
  kind: 'scripture' | 'general-book' | 'lexicon' | 'commentary'
  collection: 'bible' | 'deuterocanon' | 'ancient-writings' | 'reference'
  tradition?: string
  coverage: string[]
  coverageSource: 'live' | 'audit' | 'unknown'
  format: 'bundled' | 'standalone' | 'reference'
  coverageSummary: string
  aiEligibility: 'public-domain' | 'review-required'
  /** Opaque identity for the installed source shown in the consent prompt. */
  corpusSourceIdentity?: string
}

export interface RepositoryDiagnostic {
  name: string
  status: 'healthy' | 'failed' | 'cached' | 'unknown'
  moduleCount: number
  message?: string
}

export interface CatalogPayload {
  modules: ModuleInfo[]
  diagnostics: {
    refreshedAt: number
    usedCachedCatalog: boolean
    repositories: RepositoryDiagnostic[]
  }
}

export interface BookEntry {
  code: string
  name: string
  section: 'ot' | 'nt' | 'apocrypha'
  chapters: number
}

export interface VerseNote {
  label: string
  text: string
}

export type VerseSegment =
  | { kind: 'text'; text: string }
  | { kind: 'note'; label: string; text: string }
  | { kind: 'word'; text: string; strongs: string[] }

export interface ExternalCrossReference {
  sourceVerse: number
  module: string
  target: ScriptureTarget
  label: string
  votes: number
}
export interface CrossReferenceAttribution {
  name: string
  url: string
  license: string
  licenseUrl: string
  changes: string
}

export interface ChapterVerse {
  n: number
  text: string
  notes: VerseNote[]
  segments: VerseSegment[]
  crossReferences: string[]
  crossReferenceTargets?: ScriptureTarget[]
  externalCrossReferences?: ExternalCrossReference[]
}

export interface ChapterPayload {
  module: string
  book: string
  bookName: string
  chapter: number
  verses: ChapterVerse[]
  crossReferenceAttribution?: CrossReferenceAttribution
}

export interface ComparePassage {
  book: string
  chapter: number
  verseStart: number
  verseEnd: number
}

export interface CompareRow {
  module: string
  hasStrongs: boolean
  license: string
  status?: 'same' | 'mapped' | 'partial' | 'unavailable'
  // This translation's own references, present only when its numbering differs.
  passages?: ComparePassage[]
  verses: { n: number; chapter?: number; text: string | null }[]
}

export interface StrongsPayload {
  key: string
  transcription: string
  phonetic: string
  definition: string
  references: unknown[]
}

export interface CommentaryEntry {
  n: number
  text: string
  notes: VerseNote[]
  segments: VerseSegment[]
}

export interface CommentaryPayload {
  module: string
  book: string
  bookName: string
  chapter: number
  locked: boolean
  entries: CommentaryEntry[]
}

export interface ScriptureSearchHit {
  kind: 'scripture'
  module: string
  book: string
  bookName: string
  chapter: number
  verse: number
  content: string
}

export interface GeneralBookSearchHit {
  kind: 'general-book'
  module: string
  key: string
  title: string
  content: string
}

export type SearchHit = ScriptureSearchHit | GeneralBookSearchHit

export type SemanticSearchHit = SearchHit & { distance: number }

export interface GeneralBookEntry {
  key: string
  title: string
  content: string
  depth: number
}

export interface ConnectionSeed extends ScriptureTarget {
  module: string
}

export interface ConnectionNode extends ConnectionSeed {
  id: string
  bookName: string
  label: string
  content: string
  seed: boolean
}

export interface ConnectionEdge {
  source: string
  target: string
  kind: 'cross-reference' | 'thematic'
  distance?: number
}

export interface ConnectionsPayload {
  nodes: ConnectionNode[]
  edges: ConnectionEdge[]
  semanticState: SemanticIndexStatus['state'] | 'unavailable'
  warnings: string[]
  crossReferenceAttribution?: CrossReferenceAttribution
}

export interface Note {
  id: string
  title: string
  body: string
  tags: string[]
  refs: string[]
  createdAt: number
  updatedAt: number
}

export interface Highlight {
  key: string
  color: string
}

export interface PersonalDataImportResult {
  notesImported: number
  notesSkipped: number
  highlightsImported: number
  highlightsSkipped: number
}

export type UserRole = 'admin' | 'member'

export interface AuthUser {
  id: string
  username: string
  role: UserRole
  mustChangePassword: boolean
  setupCompleted: boolean
}

export interface ManagedUser extends Pick<AuthUser, 'id' | 'username' | 'role'> {
  disabled: boolean
  createdAt: number
}

export type AuthStatus =
  | { state: 'bootstrap' }
  | { state: 'anonymous' }
  | { state: 'authenticated'; user: AuthUser }

export type AiProviderKind = 'openai-compatible' | 'anthropic' | 'local'

export interface AiProviderConfig {
  kind: AiProviderKind
  baseUrl: string
  model: string
  hasApiKey: boolean
}

export type EmbeddingProviderKind = 'openai-compatible' | 'local'

export interface EmbeddingProviderConfig {
  deploymentDefault?: boolean
  kind: EmbeddingProviderKind
  baseUrl: string
  model: string
  batchSize: number
  hasApiKey: boolean
}

export type DeploymentProviderCapability = 'embeddings' | 'stt' | 'tts'
export type DeploymentProviderSource = 'bundled' | 'external'
export type DeploymentProviderReadinessState = 'ready' | 'starting' | 'unavailable' | 'unchecked'

export interface DeploymentProviderDescriptor {
  source: DeploymentProviderSource
  engine: string
  baseUrl: string
  model: string
  batchSize?: number
  voice?: string
  readiness: {
    state: DeploymentProviderReadinessState
    checkedAt: number | null
    message?: string
  }
}

export type DeploymentProviderMap = Partial<Record<DeploymentProviderCapability, DeploymentProviderDescriptor>>

export type TtsTier = 'browser' | 'local' | 'cloud'
export type TtsProviderKind = 'openai-compatible' | 'venice'

export interface TtsEndpointConfig {
  provider: TtsProviderKind
  baseUrl: string
  model: string
  voice: string
  hasApiKey: boolean
}

export interface TtsConfig {
  deploymentDefault?: boolean
  order: TtsTier[]
  local: TtsEndpointConfig | null
  cloud: TtsEndpointConfig | null
  remoteAudioCacheSize: number
  enabledProviders?: TtsTier[]
  localProviderVersion?: string
  personalOrder?: boolean
  voices?: { approved: string[]; default: string; selected: string | null }
}

interface TtsCacheVoiceUsage {
  voice: string | null
  bytes: number
}

export interface TtsCacheUsage {
  enabled: boolean
  lowSpace?: boolean
  totalBytes: number
  voices: TtsCacheVoiceUsage[]
  translations: { module: string; bytes: number; reclaimableBytes: number; voices: TtsCacheVoiceUsage[] }[]
}

export interface TtsEndpointInput {
  provider: TtsProviderKind
  baseUrl: string
  model: string
  voice: string
  apiKey?: string
  clearApiKey?: boolean
}

export interface TtsSettingsInput {
  order: TtsTier[]
  remoteAudioCacheSize: number
  voice?: string | null
  localProviderVersion?: string
  local?: TtsEndpointInput | null
  cloud?: TtsEndpointInput | null
}

export type SttTier = 'browser' | 'local' | 'cloud'
export type SttProviderKind = 'openai-compatible' | 'venice'

export interface SttEndpointConfig {
  provider: SttProviderKind
  baseUrl: string
  model: string
  hasApiKey: boolean
}

export interface SttConfig {
  deploymentDefault?: boolean
  order: SttTier[]
  local: SttEndpointConfig | null
  cloud: SttEndpointConfig | null
  enabledProviders?: SttTier[]
}

export interface SttEndpointInput {
  provider: SttProviderKind
  baseUrl: string
  model: string
  apiKey?: string
  clearApiKey?: boolean
}

export interface SttConnectionResult {
  ok: true
  modelAvailable: boolean | null
  message: string
}

export type DiscoveryTarget =
  | 'chat'
  | 'embedding'
  | 'tts-local'
  | 'tts-cloud'
  | 'stt-local'
  | 'stt-cloud'

export type DiscoveryProvider = 'openai-compatible' | 'anthropic' | 'local' | 'venice'
export type ModelCapability = 'chat' | 'embedding' | 'stt' | 'tts'

export interface DiscoveredModel {
  id: string
  name: string
  owner?: string
  compatibility: 'confirmed' | 'unknown'
  capabilities: ModelCapability[]
  description?: string
  contextTokens?: number
  maxOutputTokens?: number
  privacy?: string
  pricing?: { inputUsd?: number; outputUsd?: number }
  deprecatedAt?: string
  sizeBytes?: number
  parameterSize?: string
  quantization?: string
}

export interface DiscoveredVoice {
  id: string
  name: string
}

export interface ProviderDiscoveryResult {
  supported: true
  source: 'openai-compatible' | 'anthropic' | 'ollama' | 'venice'
  cached: boolean
  fetchedAt: number
  truncated: boolean
  models: DiscoveredModel[]
  voices: DiscoveredVoice[]
}

export interface ProviderDiscoveryInput {
  target: DiscoveryTarget
  provider: DiscoveryProvider
  baseUrl: string
  apiKey?: string
  model?: string
  refresh?: boolean
}

export interface SemanticIndexStatus {
  state: 'unconfigured' | 'empty' | 'building' | 'ready' | 'stale' | 'error'
  chunkCount: number
  summary?: {
    indexedSourceCount: number
    skippedEmptyCount: number
    skippedTooLongCount?: number | null
    splitCount: number
    truncatedCount: number
  } | null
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
    restartStatus?: 'resumed' | 'provider-changed' | 'modules-changed' | 'checkpoint-invalid' | null
    retries: number
    startedAt: number
  } | null
}

export type ChatMessageStatus = 'streaming' | 'completed' | 'interrupted' | 'failed'

export interface ChatMessage {
  citations?: StudyCitation[]
  id: string
  role: 'user' | 'assistant'
  content: string
  status: ChatMessageStatus
  replyToMessageId: string | null
  passage: { reference: string; module: string } | null
  error: string | null
  createdAt: number
  updatedAt: number
}

export interface ChatConversationSummary {
  id: string
  title: string
  createdAt: number
  updatedAt: number
}

export interface ChatConversation extends ChatConversationSummary {
  messages: ChatMessage[]
}

export interface ConversationMessageInput {
  content: string
  passage: { reference: string; module: string; content: string }
  preferences: { alwaysCite: boolean; drawApocrypha: boolean }
}

export interface ConversationStreamHandlers {
  accepted: (value: {
    conversation: ChatConversationSummary
    userMessage: ChatMessage | null
    assistantMessage: ChatMessage
  }) => void
  delta: (messageId: string, text: string) => void
  done: (message: ChatMessage) => void
  error: (message: ChatMessage, error: string) => void
}

let unauthorizedHandler: (() => void) | null = null
let passwordChangeRequiredHandler: (() => Promise<void>) | null = null
let accountGeneration = 0

export function invalidateAccountRequests(): void {
  accountGeneration += 1
}

export function onUnauthorized(handler: () => void): void {
  unauthorizedHandler = handler
}

export function onPasswordChangeRequired(handler: () => Promise<void>): void {
  passwordChangeRequiredHandler = handler
}

async function request(url: string, init?: RequestInit, notifyAuth = true): Promise<Response> {
  const generation = accountGeneration
  const res = await fetch(url, { credentials: 'same-origin', ...init })
  if (!notifyAuth || generation !== accountGeneration) return res
  if (res.status === 401) unauthorizedHandler?.()
  if (res.status === 403 && passwordChangeRequiredHandler) {
    const body = (await res.clone().json().catch(() => null)) as ApiErrorBody | null
    if (body?.error === 'Password change required' && generation === accountGeneration) {
      await passwordChangeRequiredHandler()
    }
  }
  return res
}

async function requestJson<T>(url: string, init?: RequestInit, notifyAuth = true): Promise<T> {
  const res = await request(url, init, notifyAuth)
  if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))) as ApiErrorBody)
  return res.json() as Promise<T>
}

async function requestVoid(url: string, init?: RequestInit): Promise<void> {
  const res = await request(url, init)
  if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))) as ApiErrorBody)
}

function json(method: string, body?: unknown): RequestInit {
  if (body === undefined) return { method }
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }
}

export async function consumeSseEvents(
  response: Response,
  handler: (event: string, data: Record<string, unknown>) => void
): Promise<void> {
  if (!response.body) throw new Error('Server returned no response stream')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      if (buffer.length > 1_000_000) throw new Error('Response stream event is too large')
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop() ?? ''
      for (const frame of frames) {
        const lines = frame.split(/\r?\n/)
        const event = lines.find((line) => line.startsWith('event:'))?.slice(6).trim()
        const raw = lines.filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart()).join('\n')
        if (!raw) continue
        const data = JSON.parse(raw) as Record<string, unknown>
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid response stream event')
        if (event) handler(event, data)
        if (event === 'error') throw new Error(
          typeof data.message === 'string' ? data.message : 'Server stream failed'
        )
        if (event === 'done') return
      }
      if (done) break
    }
    throw new Error('Response stream ended before completion')
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export async function consumeSse(
  response: Response,
  handlers: { delta: (text: string) => void; done?: () => void }
): Promise<void> {
  return consumeSseEvents(response, (event, data) => {
    if (event === 'delta' && typeof data.text === 'string') handlers.delta(data.text)
    else if (event === 'done') handlers.done?.()
  })
}

async function consumeConversationStream(
  response: Response,
  handlers: ConversationStreamHandlers
): Promise<void> {
  return consumeSseEvents(response, (event, data) => {
    if (event === 'accepted') {
      handlers.accepted(data as unknown as Parameters<ConversationStreamHandlers['accepted']>[0])
    } else if (event === 'delta' && typeof data.messageId === 'string' && typeof data.text === 'string') {
      handlers.delta(data.messageId, data.text)
    } else if (event === 'done') {
      const message = data.assistantMessage as ChatMessage | undefined
      if (!message || typeof message.id !== 'string' || message.status !== 'completed') {
        throw new Error('Invalid conversation completion event')
      }
      handlers.done(data.assistantMessage as ChatMessage)
    } else if (event === 'error' && data.assistantMessage) {
      handlers.error(
        data.assistantMessage as ChatMessage,
        typeof data.message === 'string' ? data.message : 'Response failed'
      )
    }
  })
}

async function getJson<T>(url: string): Promise<T> {
  return requestJson<T>(url)
}

export interface ApiErrorBody {
  error?: string
  message?: string
  code?: string
  nextAllowedAt?: number
  config?: TtsConfig
  usage?: TtsCacheUsage | null
  reclaimableBytes?: number | null
}

type ConfirmedCacheBytes = number | 'unknown'

export class ApiError extends Error {
  status: number
  body: ApiErrorBody
  constructor(status: number, body: ApiErrorBody) {
    super(body.message ?? body.error ?? `HTTP ${status}`)
    this.status = status
    this.body = body
  }

  get cacheConfirmation(): ConfirmedCacheBytes | undefined {
    if (this.status !== 409 || this.body.code !== 'TTS_CACHE_CONFIRMATION_REQUIRED') return
    const bytes = this.body.reclaimableBytes
    if (bytes === null) return 'unknown'
    if (typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 0) return bytes
  }
}

function cacheConfirmationQuery(bytes?: ConfirmedCacheBytes): string {
  return bytes === undefined ? '' : `?confirmedCacheBytes=${bytes}`
}

const preferencesUrl = '/api/me/preferences?readerTypography=1'

export const api = {
  readingCursor(): Promise<ReadingCursor | null> {
    return getJson<ReadingCursor | null>('/api/me/reading-cursor')
  },
  saveReadingCursor(value: ReadingCursor): Promise<ReadingCursor> {
    return requestJson<ReadingCursor>('/api/me/reading-cursor', json('PUT', value))
  },
  preferences(): Promise<UserPreferences | null> {
    return getJson<UserPreferences | null>(preferencesUrl)
  },
  savePreferences(value: UserPreferences): Promise<UserPreferences> {
    return requestJson<UserPreferences>(preferencesUrl, json('PUT', value))
  },

  async repositories(): Promise<string[]> {
    return (await getJson<{ repositories: string[] }>('/api/repositories')).repositories
  },

  async sources(type: 'BIBLE' | 'GENBOOK' | 'DICT' | 'COMMENTARY' = 'BIBLE'): Promise<ModuleInfo[]> {
    return (await getJson<{ modules: ModuleInfo[] }>(`/api/sources?type=${type}`)).modules
  },

  async catalog(refresh = false): Promise<CatalogPayload> {
    return refresh
      ? requestJson<CatalogPayload>('/api/catalog/refresh', { method: 'POST' })
      : getJson<CatalogPayload>('/api/catalog')
  },

  async installed(): Promise<ModuleInfo[]> {
    return (await getJson<{ modules: ModuleInfo[] }>('/api/sources/installed')).modules
  },

  async setTranslationVisibility(module: string, visible: boolean): Promise<TranslationAccess> {
    return requestJson<TranslationAccess>(`/api/sources/${encodeURIComponent(module)}/visibility`, json('PUT', { visible }))
  },

  async setTranslationPin(module: string, pinned: boolean): Promise<TranslationAccess> {
    return requestJson<TranslationAccess>(`/api/sources/${encodeURIComponent(module)}/pin`, json('PUT', { pinned }))
  },

  uninstall(module: string, confirmedBytes?: ConfirmedCacheBytes): Promise<void> {
    return requestVoid(`/api/sources/${encodeURIComponent(module)}${cacheConfirmationQuery(confirmedBytes)}`, { method: 'DELETE' })
  },

  /** Install a module, streaming progress via SSE. Resolves when done. */
  async install(repository: string, module: string, onProgress: (pct: number) => void): Promise<void> {
    const response = await request('/api/sources/install', json('POST', { repository, module }))
    if (!response.ok) throw new ApiError(response.status, {})
    await consumeSseEvents(response, (event, data) => {
      if (event === 'progress' && typeof data.pct === 'number') onProgress(data.pct)
      else if (event === 'done') onProgress(100)
    })
  },

  async importSword(file: File): Promise<string[]> {
    const body = new FormData()
    body.append('module', file)
    return (await requestJson<{ modules: string[] }>('/api/sources/import', { method: 'POST', body })).modules
  },

  async generalBookEntries(module: string): Promise<GeneralBookEntry[]> {
    return (await getJson<{ entries: GeneralBookEntry[] }>(`/api/general-books/${encodeURIComponent(module)}/entries`)).entries
  },

  async corpusPreferences(): Promise<Record<string, boolean>> {
    return (await getJson<{ preferences: Record<string, boolean> }>('/api/corpus/preferences')).preferences
  },

  async setCorpusPreference(module: string, enabled: boolean, sourceIdentity?: string): Promise<void> {
    await requestJson('/api/corpus/preferences', json('PUT', {
      module, enabled, licenseAcknowledged: enabled, sourceIdentity: enabled ? sourceIdentity : undefined
    }))
  },

  async books(module: string): Promise<BookEntry[]> {
    return (await getJson<{ books: BookEntry[] }>(`/api/modules/${encodeURIComponent(module)}/books`))
      .books
  },

  async chapter(module: string, book: string, chapter: number): Promise<ChapterPayload> {
    return getJson<ChapterPayload>(
      `/api/read/${encodeURIComponent(module)}/${encodeURIComponent(book)}/${chapter}`
    )
  },

  async verseMappings(module: string, book: string, chapter: number, modules: string[]): Promise<ChapterVerseMapping[]> {
    return (await requestJson<{ mappings: ChapterVerseMapping[] }>('/api/verse-mappings', json('POST', { module, book, chapter, modules }))).mappings
  },

  // The first module is the source translation: book/chapter/lo..hi are in its numbering, and
  // the server maps them into each other translation's versification.
  async compare(book: string, chapter: number, lo: number, hi: number, modules: string[]) {
    const verse = lo === hi ? `${lo}` : `${lo}-${hi}`
    return getJson<{ translations: CompareRow[]; bookName: string }>(
      `/api/compare/${encodeURIComponent(book)}/${chapter}/${verse}?modules=${modules.join(',')}`
    )
  },

  async strongs(key: string): Promise<StrongsPayload> {
    return getJson<StrongsPayload>(`/api/strongs/${encodeURIComponent(key)}`)
  },

  async commentary(module: string, book: string, chapter: number): Promise<CommentaryPayload> {
    return getJson<CommentaryPayload>(
      `/api/commentary/${encodeURIComponent(module)}/${encodeURIComponent(book)}/${chapter}`
    )
  },

  async search(q: string, modules: string[], scope: SearchScope = 'all'): Promise<SearchHit[]> {
    const res = await getJson<{ results: SearchHit[] }>(
      `/api/search?q=${encodeURIComponent(q)}&modules=${encodeURIComponent(modules.join(','))}&scope=${scope}`
    )
    return res.results
  },

  async semanticSearch(query: string, modules: string[], limit = 50, scope: SearchScope = 'all'): Promise<SemanticSearchHit[]> {
    return (await requestJson<{ results: SemanticSearchHit[] }>(
      '/api/semantic-search',
      json('POST', { query, modules, limit, scope })
    )).results
  },

  crossReferenceMap(scope: CrossReferenceMapScope, signal?: AbortSignal): Promise<CrossReferenceMapPayload> {
    return requestJson('/api/cross-reference-map', { ...json('POST', scope), signal })
  },
  mapSimilarity(module: string, scope: CrossReferenceMapScope, signal?: AbortSignal): Promise<CrossReferenceMapSimilarity> {
    return requestJson('/api/cross-reference-map/similarity', { ...json('POST', { module, scope }), signal })
  },
  resolveMapReference(module: string, reference: string): Promise<{ target: ScriptureTarget | null }> {
    return requestJson('/api/cross-reference-map/resolve', json('POST', { module, reference }))
  },

  async connections(seeds: ConnectionSeed[]): Promise<ConnectionsPayload> {
    return requestJson<ConnectionsPayload>('/api/connections', json('POST', { seeds }))
  },

  async embeddingProvider(): Promise<EmbeddingProviderConfig | null> {
    return (await getJson<{ provider: EmbeddingProviderConfig | null }>('/api/embeddings/provider')).provider
  },

  async deploymentProviders(): Promise<DeploymentProviderMap> {
    return (await getJson<{ providers: DeploymentProviderMap }>('/api/providers/deployment')).providers
  },

  async saveEmbeddingProvider(input: {
    kind: EmbeddingProviderKind
    baseUrl: string
    model: string
    batchSize?: number
    apiKey?: string
    clearApiKey?: boolean
  }): Promise<EmbeddingProviderConfig> {
    return (await requestJson<{ provider: EmbeddingProviderConfig }>(
      '/api/embeddings/provider', json('PUT', input)
    )).provider
  },

  async removeEmbeddingProvider(): Promise<void> {
    return requestVoid('/api/embeddings/provider', { method: 'DELETE' })
  },

  async semanticIndexStatus(): Promise<SemanticIndexStatus> {
    return (await getJson<{ index: SemanticIndexStatus }>('/api/semantic-index')).index
  },

  async rebuildSemanticIndex(): Promise<SemanticIndexStatus> {
    return (await requestJson<{ index: SemanticIndexStatus }>('/api/semantic-index/rebuild', { method: 'POST' })).index
  },

  async cancelSemanticIndexRebuild(): Promise<SemanticIndexStatus> {
    return (await requestJson<{ index: SemanticIndexStatus }>('/api/semantic-index/cancel', { method: 'POST' })).index
  },

  async notes(): Promise<Note[]> {
    return (await getJson<{ notes: Note[] }>('/api/notes')).notes
  },

  async createNote(seed: Partial<Pick<Note, 'title' | 'body' | 'tags' | 'refs'>> = {}): Promise<Note> {
    return (await requestJson<{ note: Note }>('/api/notes', json('POST', seed))).note
  },

  async updateNote(id: string, patch: Partial<Pick<Note, 'title' | 'body' | 'tags' | 'refs'>>, keepalive = false): Promise<Note> {
    return (await requestJson<{ note: Note }>(
      `/api/notes/${encodeURIComponent(id)}`,
      { ...json('PATCH', patch), keepalive }
    )).note
  },

  async deleteNote(id: string): Promise<void> {
    return requestVoid(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  async highlights(): Promise<Highlight[]> {
    return (await getJson<{ highlights: Highlight[] }>('/api/highlights')).highlights
  },

  async setHighlight(key: string, color: string): Promise<void> {
    return requestVoid('/api/highlights', json('PUT', { key, color }))
  },

  async deleteHighlight(key: string): Promise<void> {
    return requestVoid(`/api/highlights/${encodeURIComponent(key)}`, { method: 'DELETE' })
  },

  async updateHighlights(set: Highlight[], remove: string[]): Promise<void> {
    return requestVoid('/api/highlights/batch', json('POST', { set, remove }))
  },

  async importPersonalData(notes: Note[], highlights: Highlight[]): Promise<PersonalDataImportResult> {
    return requestJson<PersonalDataImportResult>(
      '/api/personal-data/import',
      json('POST', { notes, highlights })
    )
  },

  async aiProvider(): Promise<{ available: boolean; provider?: AiProviderConfig | null }> {
    return getJson('/api/ai/provider')
  },

  async saveAiProvider(input: {
    kind: AiProviderKind
    baseUrl: string
    model: string
    apiKey?: string
    clearApiKey?: boolean
  }): Promise<AiProviderConfig> {
    return (await requestJson<{ provider: AiProviderConfig }>(
      '/api/ai/provider',
      json('PUT', input)
    )).provider
  },

  async removeAiProvider(): Promise<void> {
    return requestVoid('/api/ai/provider', { method: 'DELETE' })
  },

  async ttsConfig(): Promise<TtsConfig> {
    return (await getJson<{ config: TtsConfig }>('/api/tts/config')).config
  },

  async saveTtsConfig(input: TtsSettingsInput): Promise<TtsConfig> {
    return (await requestJson<{ config: TtsConfig }>(
      '/api/tts/config', json('PUT', input)
    )).config
  },

  ttsCacheUsage(signal?: AbortSignal): Promise<TtsCacheUsage> {
    return requestJson<TtsCacheUsage>('/api/tts/cache', { signal })
  },

  clearTtsCache(module?: string, signal?: AbortSignal, confirmedBytes?: ConfirmedCacheBytes): Promise<TtsCacheUsage> {
    const path = module === undefined ? '/api/tts/cache' : `/api/tts/cache/${encodeURIComponent(module)}`
    return requestJson<TtsCacheUsage>(path + cacheConfirmationQuery(confirmedBytes), { method: 'DELETE', signal })
  },

  async ttsSpeech(
    provider: 'local' | 'cloud', text: string, signal?: AbortSignal, module?: string, verseRef?: VerseSpeechReference
  ): Promise<Blob> {
    const response = await request('/api/tts/speech', { ...json('POST', { provider, text, module, verseRef }), signal })
    if (!response.ok) {
      throw new ApiError(
        response.status,
        (await response.json().catch(() => ({}))) as ApiErrorBody
      )
    }
    return response.blob()
  },

  async sttConfig(): Promise<SttConfig> {
    return (await getJson<{ config: SttConfig }>('/api/stt/config')).config
  },

  async saveSttConfig(input: {
    order: SttTier[]
    local: SttEndpointInput | null
    cloud: SttEndpointInput | null
  }): Promise<SttConfig> {
    return (await requestJson<{ config: SttConfig }>(
      '/api/stt/config', json('PUT', input)
    )).config
  },

  async checkStt(
    tier: 'local' | 'cloud',
    endpoint?: SttEndpointInput,
    signal?: AbortSignal
  ): Promise<SttConnectionResult> {
    return requestJson<SttConnectionResult>(
      '/api/stt/check',
      { ...json('POST', { tier, ...(endpoint ? { endpoint } : {}) }), signal }
    )
  },

  async discoverProvider(input: ProviderDiscoveryInput, signal?: AbortSignal): Promise<ProviderDiscoveryResult> {
    return requestJson<ProviderDiscoveryResult>(
      '/api/providers/discover', { ...json('POST', input), signal }
    )
  },

  async sttTranscription(
    provider: 'local' | 'cloud',
    audio: Blob,
    durationMs: number,
    signal?: AbortSignal
  ): Promise<string> {
    const form = new FormData()
    form.set('provider', provider)
    form.set('durationMs', String(durationMs))
    form.set('file', audio, `recording.${audio.type.includes('mp4') ? 'mp4' : audio.type.includes('ogg') ? 'ogg' : 'webm'}`)
    return (await requestJson<{ text: string }>(
      '/api/stt/transcriptions', { method: 'POST', body: form, signal }
    )).text
  },

  async chatConversations(): Promise<ChatConversationSummary[]> {
    return (await getJson<{ conversations: ChatConversationSummary[] }>('/api/ai/conversations'))
      .conversations
  },

  async createChatConversation(signal?: AbortSignal): Promise<ChatConversation> {
    return (await requestJson<{ conversation: ChatConversation }>(
      '/api/ai/conversations', { ...json('POST'), signal }
    )).conversation
  },

  async chatConversation(id: string): Promise<ChatConversation> {
    return (await getJson<{ conversation: ChatConversation }>(
      `/api/ai/conversations/${encodeURIComponent(id)}`
    )).conversation
  },

  async renameChatConversation(id: string, title: string): Promise<ChatConversationSummary> {
    return (await requestJson<{ conversation: ChatConversationSummary }>(
      `/api/ai/conversations/${encodeURIComponent(id)}`,
      json('PATCH', { title })
    )).conversation
  },

  async deleteChatConversation(id: string): Promise<void> {
    return requestVoid(`/api/ai/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' })
  },

  async streamConversationMessage(
    conversationId: string,
    input: ConversationMessageInput,
    handlers: ConversationStreamHandlers,
    signal?: AbortSignal
  ): Promise<void> {
    const res = await request(
      `/api/ai/conversations/${encodeURIComponent(conversationId)}/messages`,
      { ...json('POST', input), signal }
    )
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))) as ApiErrorBody)
    await consumeConversationStream(res, handlers)
  },

  async retryConversationMessage(
    conversationId: string,
    messageId: string,
    preferences: ConversationMessageInput['preferences'],
    handlers: ConversationStreamHandlers,
    signal?: AbortSignal
  ): Promise<void> {
    const res = await request(
      `/api/ai/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/retry`,
      { ...json('POST', { preferences }), signal }
    )
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))) as ApiErrorBody)
    await consumeConversationStream(res, handlers)
  },

  async authStatus(): Promise<AuthStatus> {
    return requestJson<AuthStatus>('/api/auth/status', { cache: 'no-store' }, false)
  },

  async bootstrap(username: string, password: string): Promise<AuthUser> {
    return (await requestJson<{ user: AuthUser }>(
      '/api/auth/bootstrap',
      json('POST', { username, password }),
      false
    )).user
  },

  async login(username: string, password: string): Promise<AuthUser> {
    return (await requestJson<{ user: AuthUser }>(
      '/api/auth/login',
      json('POST', { username, password }),
      false
    )).user
  },

  async logout(): Promise<void> {
    return requestVoid('/api/auth/logout', json('POST'))
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    return requestVoid('/api/auth/password', json('POST', { currentPassword, newPassword }))
  },

  async completeSetup(): Promise<void> {
    return requestVoid('/api/auth/setup-complete', json('POST'))
  },

  async users(): Promise<ManagedUser[]> {
    return (await getJson<{ users: ManagedUser[] }>('/api/users')).users
  },

  async createUser(username: string, password: string, role: UserRole): Promise<ManagedUser> {
    return (await requestJson<{ user: ManagedUser }>(
      '/api/users',
      json('POST', { username, password, role })
    )).user
  },

  async setUserDisabled(id: string, disabled: boolean): Promise<void> {
    return requestVoid(`/api/users/${encodeURIComponent(id)}`, json('PATCH', { disabled }))
  },

  async resetUserPassword(id: string, password: string): Promise<void> {
    return requestVoid(`/api/users/${encodeURIComponent(id)}/password`, json('POST', { password }))
  }
}
