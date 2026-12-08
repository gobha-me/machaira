// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { api, ApiError, type SemanticIndexStatus } from '../services/api'
import { useSemanticIndex } from './semanticIndex'

const base: SemanticIndexStatus = {
  state: 'empty', chunkCount: 0, modules: [], model: null, updatedAt: null, lastError: null,
  lastErrorAt: null, staleReason: null, nextManualRebuildAt: null, job: null
}
const running: SemanticIndexStatus = {
  ...base, state: 'building', job: { planned: 100, processed: 42, percent: 42, restarted: false, retries: 0, startedAt: 1 }
}
const ready: SemanticIndexStatus = { ...base, state: 'ready', chunkCount: 100, modules: ['WEB'], model: 'tiny', updatedAt: 10 }
let visibility: DocumentVisibilityState
function setVisibility(value: DocumentVisibilityState) {
  visibility = value
  document.dispatchEvent(new Event('visibilitychange'))
}
beforeEach(() => {
  setActivePinia(createPinia())
  vi.useFakeTimers()
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})
afterEach(() => {
  useSemanticIndex().reset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('durable semantic index store', () => {
  it('C1 polls about every two seconds only while visible and building; resumes after visibility changes, stops at ready and reset', async () => {
    vi.spyOn(api, 'rebuildSemanticIndex').mockResolvedValue(running)
    vi.spyOn(api, 'embeddingProvider').mockResolvedValue(null)
    const get = vi.spyOn(api, 'semanticIndexStatus').mockResolvedValue(running)
    const cancel = vi.spyOn(api, 'cancelSemanticIndexRebuild')
    const store = useSemanticIndex()
    await store.rebuild()
    await vi.advanceTimersByTimeAsync(1999)
    expect(get).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(get).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(get).toHaveBeenCalledTimes(2)
    setVisibility('hidden')
    await vi.advanceTimersByTimeAsync(10000)
    expect(get).toHaveBeenCalledTimes(2)
    setVisibility('visible')
    await vi.advanceTimersByTimeAsync(2000)
    expect(get).toHaveBeenCalledTimes(3)
    get.mockResolvedValue(ready)
    await vi.advanceTimersByTimeAsync(2000)
    expect(store.status.state).toBe('ready')
    expect(get).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(10000)
    expect(get).toHaveBeenCalledTimes(4)
    // Opening Settings or Search mid-build acquires the running job from GET.
    get.mockResolvedValue(running)
    await store.load()
    expect(get).toHaveBeenCalledTimes(5)
    await vi.advanceTimersByTimeAsync(2000)
    expect(get).toHaveBeenCalledTimes(6)
    store.reset()
    await vi.advanceTimersByTimeAsync(10000)
    expect(get).toHaveBeenCalledTimes(6)
    expect(cancel).not.toHaveBeenCalled()
  })

  it('#346 displays the published Ready summary after a rebuild poll and makes meaning search available', async () => {
    const completed: SemanticIndexStatus = {
      ...ready, chunkCount: 5,
      summary: { indexedSourceCount: 4, skippedEmptyCount: 2, skippedTooLongCount: 0, splitCount: 1, truncatedCount: 0 }
    }
    vi.spyOn(api, 'rebuildSemanticIndex').mockResolvedValue(running)
    const get = vi.spyOn(api, 'semanticIndexStatus').mockResolvedValue(completed)
    const store = useSemanticIndex()
    await store.rebuild()
    expect(store.searchable).toBe(false)
    expect(store.statusText).toBe('Building 42%')
    await vi.advanceTimersByTimeAsync(2000)
    const text = 'Ready · Indexed 4 text items; skipped 2 empty; split 1 long item into smaller pieces.'
    expect(store.status).toEqual(completed)
    expect(store.searchable).toBe(true)
    expect(store.statusText).toBe(text)
    expect(store.searchStatusText).toBe(text)
    expect(store.announcedStatus).toBe(text)
    expect(store.announcedSearchStatus).toBe(text)
    await vi.advanceTimersByTimeAsync(10000)
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('#346 announces skipped too-long inputs without disabling meaning search', async () => {
    const completed: SemanticIndexStatus = {
      ...ready, chunkCount: 1,
      summary: { indexedSourceCount: 1, skippedEmptyCount: 1, skippedTooLongCount: 2, splitCount: 0, truncatedCount: 0 }
    }
    vi.spyOn(api, 'embeddingProvider').mockResolvedValue(null)
    vi.spyOn(api, 'semanticIndexStatus').mockResolvedValue(completed)
    const store = useSemanticIndex()
    await store.load()
    const text = 'Ready · Indexed 1 text item; skipped 1 empty; skipped 2 too long.'
    expect(store.searchable).toBe(true)
    expect(store.statusText).toBe(text)
    expect(store.searchStatusText).toBe(text)
    expect(store.announcedStatus).toBe(text)
    expect(store.announcedSearchStatus).toBe(text)
  })

  it('#346 translates a legacy persisted input-length error when loading the index status', async () => {
    const lastError = 'Embedding inputs must contain between 1 and 20,000 characters'
    vi.spyOn(api, 'embeddingProvider').mockResolvedValue(null)
    vi.spyOn(api, 'semanticIndexStatus').mockResolvedValue({
      ...ready, summary: null, lastError, lastErrorAt: 20
    })
    const store = useSemanticIndex()
    await store.load()
    expect(store.status.lastError).toBe(lastError)
    expect(store.searchable).toBe(true)
    const text = 'Ready · Last rebuild failed: Some text was too long or empty for the embedding service. Try rebuilding the index.'
    expect(store.statusText).toBe(text)
    expect(store.searchStatusText).toBe(text)
    expect(store.announcedStatus).toBe(text)
    expect(store.announcedSearchStatus).toBe(text)
  })

  it('C2 shows exact text for all states and outcomes, including newer stale failures', () => {
    const store = useSemanticIndex()
    const failure = { lastError: 'Provider returned 500', lastErrorAt: 20 }
    const cancelled = { lastError: 'Cancelled. The previous index is still in use.', lastErrorAt: 20 }
    const stale: SemanticIndexStatus = { ...ready, state: 'stale', staleReason: 'library changed' }
    const examples: [SemanticIndexStatus, string][] = [
      [{ ...base, state: 'unconfigured' }, 'Not set up'],
      [base, 'Not built yet'],
      [running, 'Building 42%'],
      [ready, 'Ready'],
      [stale, 'Out of date: library changed'],
      [{ ...stale, staleReason: 'embedding provider changed' }, 'Out of date: embedding provider changed'],
      [{ ...base, state: 'error', ...failure }, 'Error: Provider returned 500'],
      [{ ...ready, ...failure }, 'Ready · Last rebuild failed: Provider returned 500'],
      [{ ...stale, ...failure }, 'Out of date: library changed · Last rebuild failed: Provider returned 500'],
      [{ ...ready, ...cancelled }, 'Ready · Cancelled. The previous index is still in use.'],
      [{ ...stale, ...cancelled }, 'Out of date: library changed · Cancelled. The previous index is still in use.'],
      [{ ...base, state: 'error', lastError: 'Cancelled. No index has been built yet.', lastErrorAt: 20 }, 'Cancelled. No index has been built yet.'],
      [{ ...running, job: { ...running.job!, restarted: true } }, 'Building 42% · Restarted after server restart'],
      [{ ...running, job: { ...running.job!, restarted: true, restartStatus: 'resumed' } }, 'Building 42% · Resumed after server restart'],
      [{ ...running, job: { ...running.job!, restarted: true, restartStatus: 'provider-changed' } }, 'Building 42% · Restarted after server restart: embedding provider changed'],
      [{ ...running, job: { ...running.job!, restarted: true, restartStatus: 'modules-changed' } }, 'Building 42% · Restarted after server restart: library changed'],
      [{ ...running, job: { ...running.job!, restarted: true, restartStatus: 'checkpoint-invalid' } }, 'Building 42% · Restarted after server restart: checkpoint unavailable or incompatible'],
      [{ ...base, state: 'unconfigured', lastError: 'Configure an embedding provider in Settings first', lastErrorAt: 20 }, 'Not set up · Rebuild stopped: the embedding provider was removed. Add one above to rebuild.'],
      [{ ...base, state: 'unconfigured', lastError: 'Rebuild stopped: the embedding provider was removed. Add one above to rebuild.', lastErrorAt: 20 }, 'Not set up · Rebuild stopped: the embedding provider was removed. Add one above to rebuild.']
    ]
    for (const [status, text] of examples) {
      store.status = status
      expect(store.statusText).toBe(text)
    }
  })

  it('C2 displays the local time of the 429 cap and clears it at expiry', async () => {
    const store = useSemanticIndex()
    const now = new Date(2026, 11, 5, 5, 14).getTime()
    vi.setSystemTime(now)
    const next = now + 3600000
    vi.spyOn(api, 'rebuildSemanticIndex').mockRejectedValue(new ApiError(429, { error: 'Manual rebuild limit reached', nextAllowedAt: next }))
    vi.spyOn(api, 'semanticIndexStatus').mockResolvedValue({ ...ready, nextManualRebuildAt: next })
    await expect(store.rebuild()).rejects.toThrow('Manual rebuild limit reached')
    expect(store.statusText).toBe('Ready · You can rebuild again at 6:14 AM')
    await vi.advanceTimersByTimeAsync(3600000)
    expect(store.statusText).toBe('Ready')
  })
})
