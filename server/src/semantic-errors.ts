// Only these application-controlled messages are allowed in persisted run
// diagnostics. Upstream text is never a public or durable diagnostic.
export const SEMANTIC_FAILURE_MESSAGES = {
  provider_required: 'Configure an embedding provider in Settings first',
  provider_removed: 'Rebuild stopped: the embedding provider was removed. Add one above to rebuild.',
  provider_key_required: 'The configured embedding provider needs an API key',
  corpus_required: 'Install a public-domain corpus or enable an installed module for AI processing first',
  no_indexable_text: 'Installed modules contained no indexable text',
  nothing_indexed: 'Nothing could be indexed. Your previous index is still in use.',
  cancelled_previous: 'Cancelled. The previous index is still in use.',
  cancelled_empty: 'Cancelled. No index has been built yet.',
  orphaned: 'Index rebuild stopped unexpectedly',
  rebuild_failed: 'Index rebuild failed. Try again.',
  rebuild_provider_changed: 'Rebuild stopped because the embedding provider changed. Start a new rebuild.',
  rebuild_corpus_changed: 'Rebuild stopped because the corpus permissions changed. Start a new rebuild.',
  request_cancelled: 'Embedding request was cancelled',
  request_timeout: 'Embedding request timed out',
  provider_network: 'Could not reach embedding provider. Check the connection and try again.',
  response_oversized: 'Provider returned an oversized response',
  response_invalid_json: 'Embedding provider returned invalid JSON',
  response_vector_count: 'Embedding provider returned the wrong number of vectors',
  response_invalid_vector: 'Embedding provider returned an invalid vector',
  response_non_numeric: 'Embedding provider returned a non-numeric vector',
  response_vector_indexes: 'Embedding provider returned invalid vector indexes',
  response_dimensions: 'Embedding provider returned inconsistent vector dimensions',
  response_unsupported_dimension: 'Provider returned an unsupported embedding dimension',
  batch_dimension_changed: 'Embedding dimension changed within a retried batch',
  rebuild_dimension_changed: 'Embedding dimension changed during rebuild'
} as const

export type SemanticFailureKind = keyof typeof SEMANTIC_FAILURE_MESSAGES
export interface SemanticFailure { code: string; message: string }

export function fixedFailure(code: SemanticFailureKind): SemanticFailure {
  return { code, message: SEMANTIC_FAILURE_MESSAGES[code] }
}

export function providerHttpFailure(status: number): SemanticFailure {
  const message = status === 401 || status === 403
    ? 'Embedding provider rejected the credentials. Check the provider settings and try again.'
    : status === 429
      ? 'Embedding provider is rate limited. Try again later.'
      : status >= 500
        ? 'Embedding provider is unavailable. Try again later.'
        : 'Embedding provider rejected the request. Check the provider settings and try again.'
  return { code: `provider_http_${status}`, message }
}

export function knownFailure(message: string | null): SemanticFailure {
  const code = (Object.keys(SEMANTIC_FAILURE_MESSAGES) as SemanticFailureKind[])
    .find(key => SEMANTIC_FAILURE_MESSAGES[key] === message)
  return fixedFailure(code ?? 'rebuild_failed')
}

// Decode only application-controlled codes. Legacy diagnostics can contain
// arbitrary provider text: use an exact known message or the old fixed HTTP
// prefix to recover the numeric status, never the trailing response.
export function storedFailure(code: string | null, message: string | null): SemanticFailure {
  if (code && Object.hasOwn(SEMANTIC_FAILURE_MESSAGES, code)) return fixedFailure(code as SemanticFailureKind)
  const httpCode = /^provider_http_([1-5]\d\d)$/.exec(code ?? '')
  if (httpCode) return providerHttpFailure(Number(httpCode[1]))
  const legacyHttp = /^Embedding provider rejected the request \(([1-5]\d\d)\):/.exec(message ?? '')
  if (legacyHttp) return providerHttpFailure(Number(legacyHttp[1]))
  if (message?.startsWith('Could not reach embedding provider:')) return fixedFailure('provider_network')
  if (message?.startsWith('Provider returned an unsupported embedding dimension (')) return fixedFailure('response_unsupported_dimension')
  return knownFailure(message)
}

export class SemanticInputError extends Error {}
