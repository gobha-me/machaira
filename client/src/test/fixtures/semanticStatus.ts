import type { SemanticIndexStatus } from '../../services/api'

const empty: SemanticIndexStatus = {
  state: 'error', chunkCount: 0, modules: [], model: null, updatedAt: null,
  lastError: null, lastErrorAt: null, staleReason: null, nextManualRebuildAt: null, job: null
}
const ready: SemanticIndexStatus = { ...empty, state: 'ready', chunkCount: 100, modules: ['WEB'], model: 'tiny', updatedAt: 10 }
const removed: SemanticIndexStatus = { ...empty, state: 'unconfigured', lastErrorAt: 20 }
const previousCancel = { lastError: 'Cancelled. The previous index is still in use.', lastErrorAt: 20 }

export const semanticStatusCases: {
  name: string
  status: SemanticIndexStatus
  text: string
  badge: string
  accented: boolean
  badgeAccented: boolean
}[] = [
  {
    name: 'no-index cancellation',
    status: { ...empty, lastError: 'Cancelled. No index has been built yet.', lastErrorAt: 20 },
    text: 'Cancelled. No index has been built yet.',
    badge: 'Cancelled. No index has been built yet.',
    accented: true, badgeAccented: true
  },
  {
    name: 'previous ready index cancellation',
    status: { ...ready, ...previousCancel },
    text: 'Ready · Cancelled. The previous index is still in use.',
    badge: 'Ready · Cancelled. The previous index is still in use.',
    accented: true, badgeAccented: true
  },
  {
    name: 'previous stale index cancellation',
    status: { ...ready, state: 'stale', staleReason: 'library changed', ...previousCancel },
    text: 'Out of date: library changed · Cancelled. The previous index is still in use.',
    badge: 'Out of date: library changed · Cancelled. The previous index is still in use.',
    accented: true, badgeAccented: true
  },
  {
    name: 'removed provider',
    status: { ...removed, lastError: 'Rebuild stopped: the embedding provider was removed. Add one above to rebuild.' },
    text: 'Not set up · Rebuild stopped: the embedding provider was removed. Add one above to rebuild.',
    badge: 'Not set up',
    accented: true, badgeAccented: false
  },
  {
    name: 'legacy removed-provider failure',
    status: { ...removed, lastError: 'Configure an embedding provider in Settings first' },
    text: 'Not set up · Rebuild stopped: the embedding provider was removed. Add one above to rebuild.',
    badge: 'Not set up',
    accented: true, badgeAccented: false
  },
  {
    name: 'never configured',
    status: { ...empty, state: 'unconfigured' },
    text: 'Not set up',
    badge: 'Not set up',
    accented: false, badgeAccented: false
  },
  {
    name: 'ready after skipping empty and splitting long text',
    status: {
      ...ready, chunkCount: 5,
      summary: { indexedSourceCount: 4, skippedEmptyCount: 2, skippedTooLongCount: 0, splitCount: 1, truncatedCount: 0 }
    },
    text: 'Ready · Indexed 4 text items; skipped 2 empty; split 1 long item into smaller pieces.',
    badge: 'Ready',
    accented: false, badgeAccented: false
  },
  {
    name: 'ready after skipping provider-rejected text',
    status: {
      ...ready, chunkCount: 5,
      summary: { indexedSourceCount: 4, skippedEmptyCount: 2, skippedTooLongCount: 3, splitCount: 1, truncatedCount: 0 }
    },
    text: 'Ready · Indexed 4 text items; skipped 2 empty; skipped 3 too long; split 1 long item into smaller pieces.',
    badge: 'Ready',
    accented: false, badgeAccented: false
  },
  {
    name: 'ready after shortening an embedding title',
    status: {
      ...ready, chunkCount: 1,
      summary: { indexedSourceCount: 1, skippedEmptyCount: 0, skippedTooLongCount: 0, splitCount: 0, truncatedCount: 1 }
    },
    text: 'Ready · Indexed 1 text item; shortened the embedding title for 1 item.',
    badge: 'Ready',
    accented: false, badgeAccented: false
  },
  {
    name: 'legacy persisted input-length failure with no index',
    status: { ...empty, lastError: 'Embedding inputs must contain between 1 and 20,000 characters', lastErrorAt: 20 },
    text: 'Error: Some text was too long or empty for the embedding service. Try rebuilding the index.',
    badge: 'Error: Some text was too long or empty for the embedding service. Try rebuilding the index.',
    accented: false, badgeAccented: false
  },
  {
    name: 'legacy persisted input-length failure with a previous ready index',
    status: { ...ready, summary: null, lastError: 'Embedding inputs must contain between 1 and 20,000 characters', lastErrorAt: 20 },
    text: 'Ready · Last rebuild failed: Some text was too long or empty for the embedding service. Try rebuilding the index.',
    badge: 'Ready · Last rebuild failed: Some text was too long or empty for the embedding service. Try rebuilding the index.',
    accented: false, badgeAccented: false
  },
  {
    name: 'provider rejection wrapping the input-length error',
    status: { ...empty, lastError: 'Embedding provider rejected the request (400): Embedding inputs must contain between 1 and 20,000 characters', lastErrorAt: 20 },
    text: 'Error: Some text was too long or empty for the embedding service. Try rebuilding the index.',
    badge: 'Error: Some text was too long or empty for the embedding service. Try rebuilding the index.',
    accented: false, badgeAccented: false
  },
  {
    name: 'real no-index failure',
    status: { ...empty, lastError: 'Provider returned 500', lastErrorAt: 20 },
    text: 'Error: Provider returned 500',
    badge: 'Error: Provider returned 500',
    accented: false, badgeAccented: false
  },
  {
    name: 'real previous-index failure',
    status: { ...ready, lastError: 'Provider returned 500', lastErrorAt: 20 },
    text: 'Ready · Last rebuild failed: Provider returned 500',
    badge: 'Ready · Last rebuild failed: Provider returned 500',
    accented: false, badgeAccented: false
  }
]
