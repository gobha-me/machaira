import { defineStore } from 'pinia'
import {
  api,
  ApiError,
  type EmbeddingProviderConfig,
  type EmbeddingProviderKind,
  type SemanticIndexStatus
} from '../services/api'

const EMPTY_STATUS: SemanticIndexStatus = {
  state: 'unconfigured',
  chunkCount: 0,
  modules: [],
  model: null,
  updatedAt: null,
  lastError: null,
  lastErrorAt: null,
  staleReason: null,
  nextManualRebuildAt: null,
  job: null
}

type Polling = {
  timer: ReturnType<typeof setTimeout> | null
  visibility: () => void
  inFlight: boolean
}
const polls = new WeakMap<object, Polling>()

const PROVIDER_REMOVED = 'Rebuild stopped: the embedding provider was removed. Add one above to rebuild.'

function rebuildNotice(status: SemanticIndexStatus): string | null {
  const error = status.lastError
  if (error?.startsWith('Cancelled. ') || error === PROVIDER_REMOVED) return error
  // Older durable failures used the manual-start rejection as their status message.
  if (status.state === 'unconfigured' && error === 'Configure an embedding provider in Settings first') {
    return PROVIDER_REMOVED
  }
  return null
}

function rebuildError(message: string | null): string {
  if (!message) return 'The rebuild could not finish.'
  if (/Embedding inputs must contain between 1 and 20,?000 characters/i.test(message)) {
    return 'Some text was too long or empty for the embedding service. Try rebuilding the index.'
  }
  if (message.startsWith('Embedding provider rejected')) {
    const status = Number(message.match(/\((\d{3})\)/)?.[1])
    if (status === 401 || status === 403) {
      return 'The embedding service refused access. Check its settings and credentials.'
    }
    if (status === 429) return 'The embedding service is busy. Try rebuilding later.'
    if (status >= 500 || status === 408) return 'The embedding service is temporarily unavailable. Try rebuilding later.'
    if (status === 413 || status === 400 || status === 422) {
      return 'The embedding service could not accept the text or request. Check its settings and try rebuilding.'
    }
    return 'The embedding service could not complete the request. Check its settings and try rebuilding.'
  }
  if (message.startsWith('Could not reach embedding provider:')) {
    return 'Could not connect to the embedding service. Check its settings and try rebuilding.'
  }
  return message
}

function readySummary(status: SemanticIndexStatus): string | null {
  if (status.state !== 'ready' || !status.summary) return null
  const { indexedSourceCount, skippedEmptyCount, skippedTooLongCount, splitCount, truncatedCount } = status.summary
  const count = (value: number) => value.toLocaleString()
  const parts = [`Indexed ${count(indexedSourceCount)} text ${indexedSourceCount === 1 ? 'item' : 'items'}`]
  if (skippedEmptyCount) parts.push(`skipped ${count(skippedEmptyCount)} empty`)
  if (skippedTooLongCount) parts.push(`skipped ${count(skippedTooLongCount)} too long`)
  if (splitCount) parts.push(`split ${count(splitCount)} long ${splitCount === 1 ? 'item' : 'items'} into smaller pieces`)
  if (truncatedCount) parts.push(`shortened the embedding title for ${count(truncatedCount)} ${truncatedCount === 1 ? 'item' : 'items'}`)
  return parts.join('; ') + '.'
}

function label(status: SemanticIndexStatus, announce = false): string {
  let text: string
  switch (status.state) {
    case 'unconfigured': return 'Not set up'
    case 'empty': return 'Not built yet'
    case 'building': {
      const percent = status.job?.percent ?? 0
      return `Building ${announce ? Math.floor(percent / 10) * 10 : percent}%`
    }
    case 'error': return rebuildNotice(status) ?? `Error: ${rebuildError(status.lastError)}`
    case 'ready': text = 'Ready'; break
    case 'stale': text = `Out of date: ${status.staleReason}`; break
  }
  if (status.lastError) {
    text += ` · ${rebuildNotice(status) ?? `Last rebuild failed: ${rebuildError(status.lastError)}`}`
  }
  return text
}

function capText(status: SemanticIndexStatus): string {
  if (!status.nextManualRebuildAt || status.nextManualRebuildAt <= Date.now()) return ''
  return `You can rebuild again at ${new Date(status.nextManualRebuildAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
}

function statusLine(status: SemanticIndexStatus, announce = false, search = false): string {
  const text = label(status, announce)
  const parts = [search && status.state === 'building' ? `${text}. Meaning search unlocks when it finishes.` : text]
  if (status.lastError && (status.state === 'building' || status.state === 'unconfigured')) {
    parts.push(rebuildNotice(status) ?? `Last rebuild failed: ${rebuildError(status.lastError)}`)
  }
  const summary = readySummary(status)
  if (summary) parts.push(summary)
  if (status.job?.restarted) {
    const restart = status.job.restartStatus
    if (restart === 'resumed') parts.push('Resumed after server restart')
    else {
      const reason = restart === 'provider-changed' ? 'embedding provider changed'
        : restart === 'modules-changed' ? 'library changed'
          : restart === 'checkpoint-invalid' ? 'checkpoint unavailable or incompatible' : null
      parts.push(reason ? `Restarted after server restart: ${reason}` : 'Restarted after server restart')
    }
  }
  const cap = capText(status)
  if (cap) parts.push(cap)
  return parts.join(' · ')
}

export const useSemanticIndex = defineStore('semanticIndex', {
  state: () => ({
    generation: 0,
    revision: 0,
    provider: null as EmbeddingProviderConfig | null,
    providerLoaded: false,
    status: { ...EMPTY_STATUS } as SemanticIndexStatus,
    loading: false,
    pending: false,
    error: null as string | null
  }),
  getters: {
    building: (state): boolean => state.status.state === 'building',
    searchable: (state): boolean => state.status.state === 'ready',
    statusLabel: (state): string => label(state.status),
    statusLabelHasNotice: (state): boolean =>
      ['error', 'ready', 'stale'].includes(state.status.state) && rebuildNotice(state.status) !== null,
    statusHasNotice: (state): boolean => state.status.state !== 'empty' && rebuildNotice(state.status) !== null,
    statusText: (state): string => statusLine(state.status),
    announcedStatus: (state): string => statusLine(state.status, true),
    searchStatusText: (state): string => statusLine(state.status, false, true),
    announcedSearchStatus: (state): string => statusLine(state.status, true, true)
  },
  actions: {
    applyStatus(status: SemanticIndexStatus): void {
      this.status = status
      this.syncPolling()
    },
    stopPolling(): void {
      const poll = polls.get(this)
      if (!poll) return
      if (poll.timer !== null) clearTimeout(poll.timer)
      document.removeEventListener('visibilitychange', poll.visibility)
      polls.delete(this)
    },
    syncPolling(): void {
      if (typeof document === 'undefined') return
      const active = this.building
      const cap = this.status.nextManualRebuildAt
      if (!active && (!cap || cap <= Date.now())) {
        if (cap) this.status = { ...this.status, nextManualRebuildAt: null }
        this.stopPolling()
        return
      }
      let poll = polls.get(this)
      if (!poll) {
        poll = { timer: null, inFlight: false, visibility: () => this.syncPolling() }
        polls.set(this, poll)
        document.addEventListener('visibilitychange', poll.visibility)
      }
      if (poll.timer !== null) clearTimeout(poll.timer)
      poll.timer = null
      if (document.visibilityState !== 'visible' || poll.inFlight || this.pending || this.loading) return
      const current = poll
      if (!active && cap) {
        current.timer = setTimeout(() => {
          if (polls.get(this) !== current) return
          this.status = { ...this.status, nextManualRebuildAt: null }
          this.syncPolling()
        }, Math.max(0, cap - Date.now()))
        return
      }
      current.timer = setTimeout(() => {
        void (async () => {
          current.timer = null
          if (this.loading || this.pending || document.visibilityState !== 'visible') return
          current.inFlight = true
          const generation = this.generation
          const revision = this.revision
          try {
            const status = await api.semanticIndexStatus()
            if (generation === this.generation && revision === this.revision && polls.get(this) === current) {
              this.applyStatus(status)
              this.error = null
            }
          } catch (error) {
            if (generation === this.generation && revision === this.revision && polls.get(this) === current) {
              this.error = (error as Error).message
            }
          } finally {
            current.inFlight = false
            if (polls.get(this) === current) this.syncPolling()
          }
        })()
      }, 2000)
    },
    async load(): Promise<void> {
      if (this.pending) return
      const generation = this.generation
      const revision = ++this.revision
      this.loading = true
      this.error = null
      try {
        const [provider, status] = await Promise.all([
          api.embeddingProvider(),
          api.semanticIndexStatus()
        ])
        if (generation !== this.generation || revision !== this.revision) return
        this.provider = provider
        this.providerLoaded = true
        this.applyStatus(status)
      } catch (error) {
        if (generation !== this.generation || revision !== this.revision) return
        this.error = (error as Error).message
        throw error
      } finally {
        if (generation === this.generation && revision === this.revision) {
          this.loading = false
          this.syncPolling()
        }
      }
    },
    async save(input: {
      kind: EmbeddingProviderKind
      baseUrl: string
      model: string
      batchSize?: number
      apiKey?: string
      clearApiKey?: boolean
    }): Promise<void> {
      const generation = this.generation
      const revision = ++this.revision
      this.loading = true
      this.error = null
      try {
        const provider = await api.saveEmbeddingProvider(input)
        if (generation !== this.generation || revision !== this.revision) return
        this.provider = provider
        const status = await api.semanticIndexStatus()
        if (generation !== this.generation || revision !== this.revision) return
        this.applyStatus(status)
      } catch (error) {
        if (generation !== this.generation || revision !== this.revision) return
        this.error = (error as Error).message
        throw error
      } finally {
        if (generation === this.generation && revision === this.revision) {
          this.loading = false
          this.syncPolling()
        }
      }
    },
    async remove(): Promise<void> {
      const generation = this.generation
      const revision = ++this.revision
      this.loading = true
      this.error = null
      try {
        await api.removeEmbeddingProvider()
        if (generation !== this.generation || revision !== this.revision) return
        this.provider = null
        const status = await api.semanticIndexStatus()
        if (generation !== this.generation || revision !== this.revision) return
        this.applyStatus(status)
      } catch (error) {
        if (generation !== this.generation || revision !== this.revision) return
        this.error = (error as Error).message
        throw error
      } finally {
        if (generation === this.generation && revision === this.revision) {
          this.loading = false
          this.syncPolling()
        }
      }
    },
    async rebuild(): Promise<void> {
      if (this.building || this.pending) return
      await this.changeJob('rebuild')
    },
    async cancel(): Promise<void> {
      if (!this.building || this.pending) return
      await this.changeJob('cancel')
    },
    async changeJob(action: 'rebuild' | 'cancel'): Promise<void> {
      const generation = this.generation
      const revision = ++this.revision
      this.pending = true
      this.loading = false
      this.syncPolling()
      this.error = null
      try {
        const status = action === 'rebuild' ? await api.rebuildSemanticIndex() : await api.cancelSemanticIndexRebuild()
        if (generation !== this.generation || revision !== this.revision) return
        this.applyStatus(status)
      } catch (error) {
        if (generation !== this.generation || revision !== this.revision) return
        if (error instanceof ApiError && error.status === 429 && error.body.nextAllowedAt) {
          this.applyStatus({ ...this.status, nextManualRebuildAt: error.body.nextAllowedAt })
        }
        this.error = (error as Error).message
        const status = await api.semanticIndexStatus().catch(() => null)
        if (generation !== this.generation || revision !== this.revision) return
        if (status) this.applyStatus(status)
        throw error
      } finally {
        if (generation === this.generation) {
          this.pending = false
          this.syncPolling()
        }
      }
    },
    reset(): void {
      this.generation += 1
      this.revision += 1
      this.stopPolling()
      this.provider = null
      this.providerLoaded = false
      this.status = { ...EMPTY_STATUS }
      this.loading = false
      this.pending = false
      this.error = null
    }
  }
})
