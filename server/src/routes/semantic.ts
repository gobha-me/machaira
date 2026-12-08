import type { FastifyInstance, FastifyReply } from 'fastify'
import {
  EmbeddingProviderError,
  type EmbeddingProviderService,
  SemanticInputError,
  SemanticRebuildLimitError,
  type SemanticIndexService,
  SemanticStateError
} from '../semantic.js'
import { storedFailure } from '../semantic-errors.js'

function inputError(reply: FastifyReply, error: unknown): FastifyReply | null {
  if (error instanceof SemanticRebuildLimitError) return reply.code(429).send({ error: error.message, nextAllowedAt: error.nextAllowedAt })
  if (error instanceof SemanticInputError) return reply.code(400).send({ error: error.message })
  if (error instanceof SemanticStateError) return reply.code(409).send({ error: error.message })
  if (error instanceof EmbeddingProviderError) return reply.code(502).send({ error: storedFailure(error.code, error.message).message })
  return null
}

export async function registerSemantic(
  app: FastifyInstance,
  providers: EmbeddingProviderService,
  index: SemanticIndexService
): Promise<void> {
  app.get('/api/embeddings/provider', async (request) => ({
    provider: providers.get(request.authUser!.id)
  }))

  app.put<{ Body: unknown }>('/api/embeddings/provider', async (request, reply) => {
    try {
      return { provider: providers.save(request.authUser!.id, request.body) }
    } catch (error) {
      return inputError(reply, error) ?? Promise.reject(error)
    }
  })

  app.delete('/api/embeddings/provider', async (request, reply) => {
    providers.remove(request.authUser!.id)
    return reply.code(204).send()
  })

  app.get('/api/semantic-index', async (request) => ({
    index: await index.status(request.authUser!.id)
  }))

  app.get('/api/corpus/preferences', async (request) => ({
    preferences: index.corpusPreferences(request.authUser!.id)
  }))

  app.put<{ Body: unknown }>('/api/corpus/preferences', async (request, reply) => {
    try {
      return { preference: index.setCorpusPreference(request.authUser!.id, request.body) }
    } catch (error) {
      return inputError(reply, error) ?? Promise.reject(error)
    }
  })

  app.post('/api/semantic-index/rebuild', async (request, reply) => {
    try {
      return reply.code(202).send({ index: await index.rebuild(request.authUser!.id) })
    } catch (error) {
      return inputError(reply, error) ?? Promise.reject(error)
    }
  })

  app.post('/api/semantic-index/cancel', async (request, reply) => {
    try {
      return { index: await index.cancel(request.authUser!.id) }
    } catch (error) {
      return inputError(reply, error) ?? Promise.reject(error)
    }
  })

  app.post<{ Body: unknown }>('/api/semantic-search', {
    bodyLimit: 32 * 1024,
    config: {
      rateLimit: {
        max: 30,
        timeWindow: '1 minute',
        keyGenerator: (request) => request.authUser?.id ?? request.ip
      }
    }
  }, async (request, reply) => {
    try {
      return { results: await index.search(request.authUser!.id, request.body) }
    } catch (error) {
      return inputError(reply, error) ?? Promise.reject(error)
    }
  })
}
