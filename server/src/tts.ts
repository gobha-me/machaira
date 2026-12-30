import { timingSafeEqual } from 'node:crypto'
import { normalizeSpeechText, splitSpeechText, type VerseSpeechReference } from '@machaira/scripture'
import type { MachairaDatabase } from './database.js'
import type { SecretStore } from './secrets.js'
import { isTtsCacheModule, type TtsAudio, type TtsAudioCache } from './tts-cache.js'
import { parseDeploymentProvider, type DeploymentProviderConfig } from './deployment-providers.js'
import {
  VoiceConfigError,
  parseVoiceOrder,
  voiceEndpoint,
  voiceProviderUrl,
  voiceString,
  type VoiceTier
} from './voice-providers.js'

export type TtsTier = VoiceTier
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

type TtsProviderIdentity = Pick<TtsEndpointConfig, 'provider' | 'baseUrl' | 'model'>

interface TtsPreferences {
  order?: TtsTier[]
  remoteAudioCacheSize?: number
  voice?: string | null
  localProvider?: TtsProviderIdentity
}

interface StoredTtsConfig {
  provider_order_json: string
  local_provider: TtsProviderKind | null
  local_base_url: string | null
  local_model: string | null
  local_voice: string | null
  cloud_provider: TtsProviderKind | null
  cloud_base_url: string | null
  cloud_model: string | null
  cloud_voice: string | null
  remote_audio_cache_size: number
}

interface EndpointInput {
  provider: TtsProviderKind
  baseUrl: string
  model: string
  voice: string
  apiKey?: string
  clearApiKey: boolean
}

const PROVIDERS = new Set<TtsProviderKind>(['openai-compatible', 'venice'])
const LOCAL_KEY = 'tts-local-api-key'
const CLOUD_KEY = 'tts-cloud-api-key'
export const MAX_TTS_AUDIO_BYTES = 10 * 1024 * 1024
const TTS_FORMAT = 'mp3'
const DEFAULT_REMOTE_AUDIO_CACHE_SIZE = 4
const MIN_REMOTE_AUDIO_CACHE_SIZE = 3
const MAX_REMOTE_AUDIO_CACHE_SIZE = 8
// Bound memory and wait time while allowing the client's read-ahead requests.
export const MAX_BUNDLED_TTS_QUEUE_SIZE = 8

export const TtsInputError = VoiceConfigError
export class TtsProviderChangedError extends Error {
  constructor(readonly config: TtsConfig) {
    super('The available local provider changed. Review the refreshed read-aloud options before saving again.')
  }
}
export class TtsProviderError extends Error {}
export class TtsQueueFullError extends Error {}

function waitForTranslationLookup<T>(result: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return result
  let cancel!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new TtsProviderError('TTS request was cancelled'))
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
  })
  return Promise.race([result, cancelled]).finally(() => signal.removeEventListener('abort', cancel))
}

function integerAtLeast(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min
}

function verseSpeechReference(value: unknown): VerseSpeechReference | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { module, book, chapter, verse, chunk } = value as Record<string, unknown>
  if (!isTtsCacheModule(module) || typeof book !== 'string' || !/^[A-Za-z0-9]{1,32}$/.test(book)
    || !integerAtLeast(chapter, 1) || !integerAtLeast(verse, 1) || !integerAtLeast(chunk, 0)) return
  return { module, book, chapter, verse, chunk }
}

class BundledTtsQueue {
  private active = false
  private readonly waiting: Array<() => void> = []

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw new TtsProviderError('TTS request was cancelled')
    if (!this.active) {
      this.active = true
      return this.releaseSlot()
    }
    if (this.waiting.length >= MAX_BUNDLED_TTS_QUEUE_SIZE) {
      throw new TtsQueueFullError('Bundled TTS queue is full; please try again later')
    }
    return new Promise((resolve, reject) => {
      const start = () => {
        signal?.removeEventListener('abort', cancel)
        resolve(this.releaseSlot())
      }
      const cancel = () => {
        const index = this.waiting.indexOf(start)
        if (index !== -1) this.waiting.splice(index, 1)
        signal?.removeEventListener('abort', cancel)
        reject(new TtsProviderError('TTS request was cancelled while queued'))
      }
      this.waiting.push(start)
      signal?.addEventListener('abort', cancel, { once: true })
    })
  }

  private releaseSlot(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = this.waiting.shift()
      if (next) next()
      else this.active = false
    }
  }
}

function parseEndpoint(value: unknown, tier: 'local' | 'cloud'): EndpointInput | null {
  if (value == null) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TtsInputError(`${tier === 'local' ? 'Local' : 'Cloud'} provider is invalid`)
  }
  const input = value as Record<string, unknown>
  if (typeof input.provider !== 'string' || !PROVIDERS.has(input.provider as TtsProviderKind)) {
    throw new TtsInputError('TTS provider is invalid')
  }
  const provider = input.provider as TtsProviderKind
  if (tier === 'local' && provider !== 'openai-compatible') {
    throw new TtsInputError('Local TTS must use an OpenAI-compatible endpoint')
  }
  if (input.clearApiKey !== undefined && typeof input.clearApiKey !== 'boolean') {
    throw new TtsInputError('clearApiKey must be a boolean')
  }
  const apiKey = input.apiKey === undefined
    ? undefined
    : voiceString(input.apiKey, 'API key', 4096)
  if (apiKey !== undefined && input.clearApiKey === true) {
    throw new TtsInputError('Cannot replace and clear the API key together')
  }
  return {
    provider,
    baseUrl: voiceProviderUrl(input.baseUrl),
    model: voiceString(input.model, 'TTS model', 200),
    voice: voiceString(input.voice, 'TTS voice', 200),
    apiKey,
    clearApiKey: input.clearApiKey === true
  }
}

function storedEndpoint(
  row: StoredTtsConfig,
  tier: 'local' | 'cloud',
  hasApiKey: boolean
): TtsEndpointConfig | null {
  const provider = row[`${tier}_provider`]
  const baseUrl = row[`${tier}_base_url`]
  const model = row[`${tier}_model`]
  const voice = row[`${tier}_voice`]
  if (!provider || !baseUrl || !model || !voice) return null
  return { provider, baseUrl, model, voice, hasApiKey }
}

function sameProvider(saved: TtsProviderIdentity | null | undefined, active: TtsProviderIdentity | null): boolean {
  return !!saved && !!active && saved.provider === active.provider
    && saved.baseUrl === active.baseUrl && saved.model === active.model
}

function parseRemoteAudioCacheSize(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)
    || value < MIN_REMOTE_AUDIO_CACHE_SIZE || value > MAX_REMOTE_AUDIO_CACHE_SIZE) {
    throw new TtsInputError('Remote audio cache size must be an integer from 3 to 8')
  }
  return value
}

function parseVoicePreference(value: unknown, voices: TtsConfig['voices']): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !voices?.approved.includes(value)) {
    throw new TtsInputError('Voice is not approved for this provider')
  }
  return value
}

async function limitedAudio(response: Response): Promise<Buffer> {
  if (!response.body) throw new TtsProviderError('TTS provider returned empty audio')
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_TTS_AUDIO_BYTES) throw new TtsProviderError('TTS provider returned oversized audio')
      chunks.push(Buffer.from(value))
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  if (!size) throw new TtsProviderError('TTS provider returned empty audio')
  return Buffer.concat(chunks, size)
}

export class TtsService {
  private readonly deploymentDefault?: DeploymentProviderConfig
  // One service per app/pod: all accounts share the bundled provider's CPU budget.
  private readonly bundledQueue = new BundledTtsQueue()
  constructor(
    private readonly db: MachairaDatabase,
    private readonly secrets: SecretStore,
    deploymentDefault?: DeploymentProviderConfig,
    private readonly audioCache?: {
      cache: TtsAudioCache
      readVerse: (reference: VerseSpeechReference) => Promise<string | undefined>
    }
  ) {
    this.deploymentDefault = deploymentDefault === undefined
      ? undefined : parseDeploymentProvider('tts', deploymentDefault)
  }

  private getPreferences(userId: string): TtsPreferences {
    const row = this.db.prepare(`SELECT json_extract(preferences_json, '$.ttsPreferences') AS tts
      FROM user_preferences WHERE user_id = ?`).get(userId) as { tts: string | null } | undefined
    return row?.tts ? JSON.parse(row.tts) as TtsPreferences : {}
  }

  private storePreferences(userId: string, preferences: TtsPreferences): void {
    this.db.prepare(`INSERT INTO user_preferences (user_id, preferences_json, updated_at)
      VALUES (?, json_object('ttsPreferences', json(?)), 0)
      ON CONFLICT(user_id) DO UPDATE SET preferences_json = json_set(
        user_preferences.preferences_json, '$.ttsPreferences', json_extract(excluded.preferences_json, '$.ttsPreferences')
      )`).run(userId, JSON.stringify(preferences))
  }

  private availableVoices(
    endpoint: Pick<TtsEndpointConfig, 'baseUrl' | 'model' | 'voice'> | null, preference?: string | null
  ): TtsConfig['voices'] {
    const defaults = this.deploymentDefault
    if (!defaults || !endpoint || defaults.baseUrl !== endpoint.baseUrl || defaults.model !== endpoint.model) return undefined
    const seeded = defaults.source === 'bundled' ? ['af_heart', 'af_sky'] : []
    const approved = [...new Set([endpoint.voice, ...(defaults.approvedVoices ?? seeded)])]
    return { approved, default: endpoint.voice, selected: preference && approved.includes(preference) ? preference : null }
  }

  private deploymentEndpoint(): TtsEndpointConfig | null {
    const defaults = this.deploymentDefault
    return defaults ? {
      provider: 'openai-compatible', baseUrl: defaults.baseUrl,
      model: defaults.model, voice: defaults.voice!, hasApiKey: false
    } : null
  }

  getForUser(userId: string, isAdmin: boolean): TtsConfig {
    const preferences = this.getPreferences(userId)
    const saved = this.getStoredConfig(userId) ?? this.getInheritedConfig(preferences)
    if (isAdmin) {
      const voices = this.availableVoices(saved.local, preferences.voice)
      return { ...saved, ...(voices ? { voices } : {}) }
    }
    const local = this.deploymentEndpoint()
    const enabledProviders: TtsTier[] = local ? ['browser', 'local'] : ['browser']
    const personalOrder = preferences.order
    // Earlier personal orders named only a tier. They cannot authorize a specific endpoint.
    const localMatches = sameProvider(personalOrder ? preferences.localProvider : saved.local, local)
    const preferredOrder = personalOrder ?? saved.order
    const order = preferredOrder.filter(tier => tier === 'browser' || (tier === 'local' && localMatches))
    const savedVoice = personalOrder || saved.deploymentDefault ? undefined : saved.local?.voice
    const voice = localMatches ? (preferences.voice === undefined ? savedVoice : preferences.voice) : undefined
    const voices = this.availableVoices(local, voice)
    // Use the deployment's shared key so matching views survive restarts and work across replicas.
    const localProviderVersion = local && this.secrets.versionToken('tts-provider-view-v1', [
      userId, local.provider, local.baseUrl, local.model, local.voice, ...(voices?.approved ?? [])
    ])
    return {
      order: order.length || !preferredOrder.length ? order : ['browser'],
      local: null, cloud: null,
      remoteAudioCacheSize: preferences.remoteAudioCacheSize ?? saved.remoteAudioCacheSize,
      ...(localProviderVersion ? { enabledProviders, voices, localProviderVersion } : {}),
      ...(personalOrder || (!saved.deploymentDefault && order.includes('local')) ? { personalOrder: true } : {})
    }
  }

  savePreferences(userId: string, value: unknown): TtsConfig {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new TtsInputError('TTS preferences are required')
    }
    const input = value as Record<string, unknown>
    const existing = this.getForUser(userId, false)
    const order = parseVoiceOrder(input.order)
    if (order.includes('cloud')) throw new TtsInputError('Provider is not enabled by the server')
    if (order.includes('local') || (input.voice !== undefined && input.voice !== null)) {
      const expected = existing.localProviderVersion
      const submitted = input.localProviderVersion
      if (!expected || typeof submitted !== 'string' || submitted.length !== expected.length
        || !/^[A-Za-z0-9_-]+$/.test(submitted)
        || !timingSafeEqual(Buffer.from(submitted), Buffer.from(expected))) {
        throw new TtsProviderChangedError(existing)
      }
    }
    const remoteAudioCacheSize = parseRemoteAudioCacheSize(input.remoteAudioCacheSize === undefined
      ? existing.remoteAudioCacheSize : input.remoteAudioCacheSize)
    const voice = input.voice === undefined ? existing.voices?.selected : parseVoicePreference(input.voice, existing.voices)
    const local = order.includes('local') || voice ? this.deploymentEndpoint() : null
    const localProvider = local ? { provider: local.provider, baseUrl: local.baseUrl, model: local.model } : undefined
    this.storePreferences(userId, { order, remoteAudioCacheSize, voice, localProvider })
    return this.getForUser(userId, false)
  }

  get(userId: string): TtsConfig {
    return this.getStoredConfig(userId) ?? this.getInheritedConfig(this.getPreferences(userId))
  }

  private getStoredConfig(userId: string): TtsConfig | undefined {
    const row = this.db.prepare(`
      SELECT provider_order_json,
        local_provider, local_base_url, local_model, local_voice,
        cloud_provider, cloud_base_url, cloud_model, cloud_voice,
        remote_audio_cache_size
      FROM tts_configs WHERE user_id = ?
    `).get(userId) as StoredTtsConfig | undefined
    if (!row) return undefined
    let order: TtsTier[] = ['browser']
    try {
      order = parseVoiceOrder(JSON.parse(row.provider_order_json))
    } catch {
      // A corrupt preference must not accidentally enable a remote provider.
    }
    return {
      order,
      local: storedEndpoint(row, 'local', this.secrets.has(userId, LOCAL_KEY)),
      cloud: storedEndpoint(row, 'cloud', this.secrets.has(userId, CLOUD_KEY)),
      remoteAudioCacheSize: row.remote_audio_cache_size
    }
  }

  private getInheritedConfig(preferences: TtsPreferences): TtsConfig {
    const local = this.deploymentEndpoint()
    const preferredOrder: TtsTier[] = preferences.order ?? (local ? ['local', 'browser'] : ['browser'])
    const order = preferredOrder.filter(tier => tier === 'browser' || (tier === 'local' && local !== null))
    return {
      ...(local ? { deploymentDefault: true } : {}),
      order: order.length || !preferredOrder.length ? order : ['browser'],
      local, cloud: null,
      remoteAudioCacheSize: preferences.remoteAudioCacheSize ?? DEFAULT_REMOTE_AUDIO_CACHE_SIZE
    }
  }

  save(userId: string, value: unknown): TtsConfig {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new TtsInputError('TTS configuration is required')
    }
    const input = value as Record<string, unknown>
    const order = parseVoiceOrder(input.order)
    const stored = this.getStoredConfig(userId)
    const preferences = this.getPreferences(userId)
    const existing = stored ?? this.getInheritedConfig(preferences)
    // Omitted endpoints keep their configuration and stored keys. Null removes them.
    const local: EndpointInput | null = input.local === undefined
      ? existing.local && { ...existing.local, clearApiKey: false }
      : parseEndpoint(input.local, 'local')
    const cloud: EndpointInput | null = input.cloud === undefined
      ? existing.cloud && { ...existing.cloud, clearApiKey: false }
      : parseEndpoint(input.cloud, 'cloud')
    const remoteAudioCacheSize = parseRemoteAudioCacheSize(input.remoteAudioCacheSize === undefined
      ? existing.remoteAudioCacheSize
      : input.remoteAudioCacheSize)
    const voice = input.voice === undefined ? undefined : parseVoicePreference(input.voice, this.availableVoices(local))
    if (order.includes('local') && !local) {
      throw new TtsInputError('Configure the local provider before enabling it')
    }
    if (order.includes('cloud') && !cloud) {
      throw new TtsInputError('Configure the cloud provider before enabling it')
    }
    if (!stored && input.local === undefined && input.cloud === undefined) {
      // Store personal changes without materializing the inherited endpoint in tts_configs.
      const updated = {
        ...preferences, order, remoteAudioCacheSize,
        ...(voice !== undefined ? { voice } : {})
      }
      this.storePreferences(userId, updated)
      return this.getInheritedConfig(updated)
    }
    const localIdentityUnchanged = !!local
      && local.provider === existing.local?.provider
      && local.baseUrl === existing.local.baseUrl
    const cloudIdentityUnchanged = !!cloud
      && cloud.provider === existing.cloud?.provider
      && cloud.baseUrl === existing.cloud.baseUrl
    const cloudWillHaveKey = cloud && (
      cloud.apiKey !== undefined
      || (!cloud.clearApiKey && cloudIdentityUnchanged && existing.cloud?.hasApiKey === true)
    )
    if (cloud && !cloudWillHaveKey) {
      throw new TtsInputError('An API key is required for the cloud provider')
    }

    this.db.transaction(() => {
      this.db.prepare(`
        INSERT INTO tts_configs (
          user_id, provider_order_json,
          local_provider, local_base_url, local_model, local_voice,
          cloud_provider, cloud_base_url, cloud_model, cloud_voice,
          remote_audio_cache_size, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          provider_order_json = excluded.provider_order_json,
          local_provider = excluded.local_provider,
          local_base_url = excluded.local_base_url,
          local_model = excluded.local_model,
          local_voice = excluded.local_voice,
          cloud_provider = excluded.cloud_provider,
          cloud_base_url = excluded.cloud_base_url,
          cloud_model = excluded.cloud_model,
          cloud_voice = excluded.cloud_voice,
          remote_audio_cache_size = excluded.remote_audio_cache_size,
          updated_at = excluded.updated_at
      `).run(
        userId, JSON.stringify(order),
        local?.provider ?? null, local?.baseUrl ?? null, local?.model ?? null, local?.voice ?? null,
        cloud?.provider ?? null, cloud?.baseUrl ?? null, cloud?.model ?? null, cloud?.voice ?? null,
        remoteAudioCacheSize,
        Date.now()
      )
      if (input.local !== undefined) this.updateSecret(userId, LOCAL_KEY, local, localIdentityUnchanged)
      if (input.cloud !== undefined) this.updateSecret(userId, CLOUD_KEY, cloud, cloudIdentityUnchanged)
      if (voice !== undefined) this.storePreferences(userId, { ...this.getPreferences(userId), voice })
    })()
    return this.get(userId)
  }

  private updateSecret(
    userId: string,
    name: string,
    config: EndpointInput | null,
    identityUnchanged: boolean
  ): void {
    if (!config || config.clearApiKey || !identityUnchanged) this.secrets.remove(userId, name)
    if (config?.apiKey !== undefined) this.secrets.set(userId, name, config.apiKey)
  }

  async speech(
    userId: string,
    input: unknown,
    signal?: AbortSignal,
    isAdmin = true
  ): Promise<{ audio: Buffer; contentType: string }> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new TtsInputError('Speech request is required')
    }
    const body = input as Record<string, unknown>
    if (body.provider !== 'local' && body.provider !== 'cloud') {
      throw new TtsInputError('Speech provider must be local or cloud')
    }
    const tier = body.provider
    const text = voiceString(body.text, 'Speech text', 4096)
    const config = this.getForUser(userId, isAdmin)
    if (!config.order.includes(tier)) throw new TtsInputError(`${tier} TTS is not enabled`)
    const selected = isAdmin ? config[tier] : this.deploymentEndpoint()
    if (!selected) throw new TtsInputError(`${tier} TTS is not configured`)
    const apiKey = !isAdmin || config.deploymentDefault ? null : this.secrets.get(userId, tier === 'local' ? LOCAL_KEY : CLOUD_KEY)
    if (tier === 'cloud' && !apiKey) throw new TtsInputError('The cloud TTS provider needs an API key')

    // Match the endpoint, not deploymentDefault: saving account preferences for the
    // same bundled provider must not bypass serialization. External providers keep
    // their own concurrency policy.
    const bundled = this.deploymentDefault?.source === 'bundled'
      && voiceEndpoint(selected.baseUrl, 'audio/speech') === voiceEndpoint(this.deploymentDefault.baseUrl, 'audio/speech')
    const voice = tier === 'local' ? config.voices?.selected ?? selected.voice : selected.voice
    const generate = async (providerSignal?: AbortSignal, speechText = text): Promise<TtsAudio> => {
      const release = bundled ? await this.bundledQueue.acquire(providerSignal) : undefined
      try {
        return await this.requestSpeech({ ...selected, voice }, apiKey, speechText, providerSignal)
      } finally {
        release?.()
      }
    }
    const reference = verseSpeechReference(body.verseRef)
    const audioCache = this.audioCache
    if (!audioCache || !reference || signal?.aborted) return generate(signal)
    const { module, chunk } = reference
    return audioCache.cache.withModuleAdmission(module, async current => {
      const lookup = audioCache.readVerse(reference).catch(() => undefined)
      const verse = await waitForTranslationLookup(lookup, signal)
      if (signal?.aborted) throw new TtsProviderError('TTS request was cancelled')
      const canonical = verse && splitSpeechText(verse)[chunk]
      if (!canonical || canonical !== normalizeSpeechText(text) || !current()) return generate(signal)

      const shared = tier === 'local' && apiKey === null && sameProvider(selected, this.deploymentEndpoint())
      // Only entries created with server-verified text can be reused here.
      const key = this.secrets.versionToken('tts-audio-cache-v2', [
        shared ? 'shared' : 'private', shared ? '' : userId, apiKey ?? '', tier,
        selected.provider, selected.baseUrl, selected.model, voice, TTS_FORMAT, canonical
      ])
      try {
        return await audioCache.cache.getOrCreate(key, module, signal, providerSignal => generate(providerSignal, canonical), voice)
      } catch (error) {
        if (signal?.aborted) throw new TtsProviderError('TTS request was cancelled')
        throw error
      }
    })
  }

  private async requestSpeech(
    selected: TtsEndpointConfig,
    apiKey: string | null,
    text: string,
    signal?: AbortSignal
  ): Promise<{ audio: Buffer; contentType: string }> {
    // Queue waiting does not consume the provider's synthesis timeout.
    const timeoutSignal = AbortSignal.timeout(60_000)
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal
    const headers: Record<string, string> = {
      accept: 'audio/mpeg',
      'content-type': 'application/json'
    }
    if (apiKey) headers.authorization = `Bearer ${apiKey}`
    try {
      combinedSignal.throwIfAborted()
      const response = await fetch(voiceEndpoint(selected.baseUrl, 'audio/speech'), {
        method: 'POST',
        redirect: 'error',
        signal: combinedSignal,
        headers,
        body: JSON.stringify({
          model: selected.model,
          voice: selected.voice,
          input: text,
          response_format: TTS_FORMAT,
          speed: 1
        })
      })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new TtsProviderError(`TTS provider rejected the request (HTTP ${response.status})`)
      }
      const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? ''
      if (!contentType.startsWith('audio/')) {
        await response.body?.cancel().catch(() => undefined)
        throw new TtsProviderError('TTS provider did not return audio')
      }
      const declaredLength = Number(response.headers.get('content-length') ?? 0)
      if (Number.isFinite(declaredLength) && declaredLength > MAX_TTS_AUDIO_BYTES) {
        await response.body?.cancel().catch(() => undefined)
        throw new TtsProviderError('TTS provider returned oversized audio')
      }
      const audio = await limitedAudio(response)
      return { audio, contentType }
    } catch (error) {
      if (combinedSignal.aborted) throw new TtsProviderError('TTS request timed out or was cancelled')
      if (error instanceof TtsProviderError) throw error
      throw new TtsProviderError(`Could not reach TTS provider: ${(error as Error).message}`)
    }
  }
}
