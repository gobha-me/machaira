import { validateHeaderValue } from 'node:http'
import { localProviderEndpoint } from '@machaira/scripture'
import type { MachairaDatabase } from './database.js'
import type { SecretStore } from './secrets.js'
import { STUDY_PARTNER_KEY } from './study-partner-provider.js'
import { ProviderCallError, providerRejectionMessage, errorDiagnostic } from './provider-errors.js'

export type AiProviderKind = 'openai-compatible' | 'anthropic' | 'local'
export type ChatRole = 'user' | 'assistant'

export interface AiProviderConfig {
  kind: AiProviderKind
  baseUrl: string
  model: string
  hasApiKey: boolean
}

export interface ChatInput {
  passage: { reference: string; module: string; content: string }
  messages: { role: ChatRole; content: string }[]
  preferences: { alwaysCite: boolean; drawApocrypha: boolean }
}

interface StoredProviderConfig {
  kind: AiProviderKind
  base_url: string
  model: string
}

const DEFAULT_URLS: Record<AiProviderKind, string> = {
  'openai-compatible': 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  local: 'http://127.0.0.1:11434/v1'
}
const PROVIDER_KINDS = new Set<AiProviderKind>(['openai-compatible', 'anthropic', 'local'])

export class AiInputError extends Error {}
export class AiProviderError extends ProviderCallError {}

function stringField(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string' || !value.trim()) throw new AiInputError(`${name} is required`)
  const result = value.trim()
  if (result.length > max) throw new AiInputError(`${name} is too long`)
  return result
}

function providerUrl(value: unknown, kind: AiProviderKind): string {
  const raw = value == null || value === '' ? DEFAULT_URLS[kind] : stringField(value, 'Base URL', 2048)
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new AiInputError('Base URL must be a valid HTTP or HTTPS URL')
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new AiInputError('Base URL must use HTTP or HTTPS')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new AiInputError('Base URL cannot include credentials, a query, or a fragment')
  }
  url.pathname = url.pathname.replace(/\/+$/, '')
  return url.toString().replace(/\/$/, '')
}

function endpoint(baseUrl: string, suffix: string): string {
  const url = new URL(baseUrl)
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${suffix.replace(/^\/+/, '')}`
  return url.toString()
}

export class AiProviderService {
  constructor(
    private readonly db: MachairaDatabase,
    private readonly secrets: SecretStore
  ) {}

  get(): AiProviderConfig | null {
    const row = this.db.prepare(`
      SELECT kind, base_url, model,
        EXISTS(SELECT 1 FROM deployment_secrets WHERE name = ?) AS has_api_key
      FROM study_partner_provider WHERE id = 1 AND kind IS NOT NULL
    `).get(STUDY_PARTNER_KEY) as (StoredProviderConfig & { has_api_key: number }) | undefined
    if (!row) return null
    return { kind: row.kind, baseUrl: row.base_url, model: row.model, hasApiKey: row.has_api_key === 1 }
  }

  save(input: unknown): AiProviderConfig {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new AiInputError('Provider configuration is required')
    }
    const body = input as Record<string, unknown>
    if (typeof body.kind !== 'string' || !PROVIDER_KINDS.has(body.kind as AiProviderKind)) {
      throw new AiInputError('Provider kind is invalid')
    }
    const kind = body.kind as AiProviderKind
    const baseUrl = providerUrl(body.baseUrl, kind)
    const model = stringField(body.model, 'Model', 200)
    const apiKey = body.apiKey === undefined ? undefined : stringField(body.apiKey, 'API key', 4096)
    if (apiKey !== undefined) {
      try {
        validateHeaderValue('Authorization', apiKey)
      } catch {
        throw new AiInputError('API key contains characters that are invalid in an HTTP header')
      }
    }
    if (body.clearApiKey !== undefined && typeof body.clearApiKey !== 'boolean') {
      throw new AiInputError('clearApiKey must be a boolean')
    }
    if (apiKey !== undefined && body.clearApiKey === true) {
      throw new AiInputError('Cannot replace and clear the API key together')
    }

    return this.db.transaction(() => {
      const existing = this.get()
      const identityChanged = existing !== null
        && (existing.kind !== kind
          || (kind === 'local'
            ? localProviderEndpoint(existing.baseUrl) !== localProviderEndpoint(baseUrl)
            : existing.baseUrl !== baseUrl))
      const keepKey = !identityChanged && body.clearApiKey !== true && existing?.hasApiKey === true
      if (kind !== 'local' && apiKey === undefined && !keepKey) {
        throw new AiInputError('An API key is required for this provider')
      }

      this.db.prepare(`
        INSERT INTO study_partner_provider (id, kind, base_url, model)
        VALUES (1, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          kind = excluded.kind,
          base_url = excluded.base_url,
          model = excluded.model
      `).run(kind, baseUrl, model)
      if (apiKey !== undefined) this.secrets.setDeployment(STUDY_PARTNER_KEY, apiKey)
      else if (!keepKey) this.secrets.removeDeployment(STUDY_PARTNER_KEY)
      return this.get()!
    }).immediate()
  }

  remove(): void {
    this.db.transaction(() => {
      // Preserve the singleton row as the migration receipt.
      this.db.prepare(`
        UPDATE study_partner_provider SET kind = NULL, base_url = NULL, model = NULL WHERE id = 1
      `).run()
      this.secrets.removeDeployment(STUDY_PARTNER_KEY)
    }).immediate()
  }

  credentials(): { config: AiProviderConfig; apiKey: string | null } {
    return this.db.transaction(() => {
      const config = this.get()
      if (!config) throw new AiInputError('Study Partner is unavailable until an administrator configures it')
      const apiKey = this.secrets.getDeployment(STUDY_PARTNER_KEY)
      if (config.kind !== 'local' && !apiKey) throw new AiInputError('The configured provider needs an API key')
      return { config, apiKey }
    })()
  }
}

function systemPrompt(input: ChatInput): string {
  // ChatInput supplies one passage plus conversation history. Chapters fetched
  // by the client for link verification never enter the provider request.
  const instructions = [
    'You are Sword, a careful Bible study partner.',
    'Answer the user about the supplied passage. Distinguish the passage text from interpretation, avoid inventing quotations, and acknowledge uncertainty.',
    'Cite every verse you quote, paraphrase, or rely on, including the current passage.',
    'After each claim, write each source separately as plain Book Chapter:Verse. Use the specific verse numbers, never URLs or Markdown links.',
    'Check that every verse used has a citation before answering. If you use no verse, include no citation. Never invent a reference.',
    ...(input.preferences.alwaysCite ? ['Repeat the citation wherever a claim relies on the same verse.'] : []),
    input.preferences.drawApocrypha
      ? 'You may draw on apocryphal or deuterocanonical sources, but label them clearly.'
      : 'Do not draw on apocryphal or deuterocanonical sources unless the user explicitly asks.',
    '',
    'Sources:',
    `[S1] Current passage: ${input.passage.reference}`,
    `Translation/module: ${input.passage.module}`,
    input.passage.content
  ]
  return instructions.join('\n')
}

async function limitedError(response: Response): Promise<string> {
  if (!response.body) return response.statusText || `HTTP ${response.status}`
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  try {
    while (text.length < 2000) {
      const { done, value } = await reader.read()
      text += decoder.decode(value, { stream: !done })
      if (done) break
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  return text.slice(0, 2000).trim() || response.statusText || `HTTP ${response.status}`
}

async function* sseData(response: Response): AsyncGenerator<string> {
  if (!response.body) throw new AiProviderError('Provider returned an empty stream')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      if (buffer.length > 1_000_000) throw new AiProviderError('Provider sent an oversized stream event')
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop() ?? ''
      for (const frame of frames) {
        const data = frame.split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (data) yield data
      }
      if (done) break
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

function openAiText(payload: unknown): string {
  const delta = (payload as { choices?: { delta?: { content?: unknown } }[] })?.choices?.[0]?.delta?.content
  if (typeof delta === 'string') return delta
  if (Array.isArray(delta)) {
    return delta.map((part) => {
      if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') return part.text
      return ''
    }).join('')
  }
  return ''
}

export async function* streamProviderChat(
  credentials: { config: AiProviderConfig; apiKey: string | null },
  input: ChatInput,
  signal: AbortSignal
): AsyncGenerator<string> {
  const { config, apiKey } = credentials
  const timeoutSignal = AbortSignal.timeout(120_000)
  const combinedSignal = AbortSignal.any([signal, timeoutSignal])
  const prompt = systemPrompt(input)

  let response: Response
  try {
    if (config.kind === 'anthropic') {
      response = await fetch(endpoint(config.baseUrl, 'messages'), {
        method: 'POST',
        redirect: 'error',
        signal: combinedSignal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey!,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: config.model,
          max_tokens: 2048,
          stream: true,
          system: prompt,
          messages: input.messages
        })
      })
    } else {
      const headers: Record<string, string> = { 'content-type': 'application/json' }
      if (apiKey) headers.authorization = `Bearer ${apiKey}`
      response = await fetch(endpoint(config.baseUrl, 'chat/completions'), {
        method: 'POST',
        redirect: 'error',
        signal: combinedSignal,
        headers,
        body: JSON.stringify({
          model: config.model,
          stream: true,
          messages: [{ role: 'system', content: prompt }, ...input.messages]
        })
      })
    }
  } catch (error) {
    if (combinedSignal.aborted) throw new AiProviderError('Provider request timed out or was cancelled')
    throw new AiProviderError('Could not reach provider: check the provider settings and try again.', undefined, errorDiagnostic(error))
  }

  if (!response.ok) {
    let diagnostic: string
    try { diagnostic = await limitedError(response) }
    catch (error) {
      if (combinedSignal.aborted) throw new AiProviderError('Provider request timed out or was cancelled')
      diagnostic = errorDiagnostic(error)
    }
    throw new AiProviderError(providerRejectionMessage('chat', response.status), response.status, diagnostic)
  }
  if (!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
    await response.body?.cancel().catch(() => undefined)
    throw new AiProviderError('Provider did not return an event stream')
  }

  let emitted = false
  try {
    for await (const data of sseData(response)) {
      combinedSignal.throwIfAborted()
      if (data === '[DONE]' && config.kind !== 'anthropic') {
        if (!emitted) throw new AiProviderError('Provider returned no response text')
        return
      }
      let payload: unknown
      try {
        payload = JSON.parse(data)
      } catch {
        throw new AiProviderError('Provider sent a malformed stream event')
      }
      if (!payload || typeof payload !== 'object') throw new AiProviderError('Provider sent a malformed stream event')
      if (config.kind === 'anthropic') {
        const event = payload as { type?: string; delta?: { type?: string; text?: string }; error?: { message?: string } }
        if (event.type === 'error') throw new AiProviderError(
          `The chat provider returned a stream error. Check the provider settings and try again. (HTTP ${response.status})`,
          response.status, data
        )
        if (event.type === 'message_stop') {
          if (!emitted) throw new AiProviderError('Provider returned no response text')
          return
        }
        if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
          if (typeof event.delta.text !== 'string') {
            throw new AiProviderError('Provider sent a malformed stream event')
          }
          if (event.delta.text) {
            emitted = true
            yield event.delta.text
            combinedSignal.throwIfAborted()
          }
        }
      } else {
        const providerError = (payload as { error?: { message?: string } })?.error
        if (providerError) throw new AiProviderError(
          `The chat provider returned a stream error. Check the provider settings and try again. (HTTP ${response.status})`,
          response.status, data
        )
        const text = openAiText(payload)
        if (text) {
          emitted = true
          yield text
          combinedSignal.throwIfAborted()
        }
        const finish = (payload as { choices?: { finish_reason?: unknown }[] }).choices?.[0]?.finish_reason
        if (typeof finish === 'string' && finish) {
          if (!emitted) throw new AiProviderError('Provider returned no response text')
          return
        }
      }
    }
    combinedSignal.throwIfAborted()
    throw new AiProviderError('Provider stream ended before completion')
  } catch (error) {
    if (error instanceof AiProviderError) throw error
    if (combinedSignal.aborted) throw new AiProviderError('Provider request timed out or was cancelled')
    throw new AiProviderError('Provider stream failed: try again.', response.status, errorDiagnostic(error))
  }
}
