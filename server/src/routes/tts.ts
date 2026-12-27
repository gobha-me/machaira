import type { FastifyInstance, FastifyReply } from 'fastify'
import { TtsInputError, TtsProviderChangedError, TtsProviderError, TtsQueueFullError, type TtsService } from '../tts.js'

function knownError(reply: FastifyReply, error: unknown): FastifyReply | null {
  if (error instanceof TtsInputError) return reply.code(400).send({ error: error.message })
  if (error instanceof TtsQueueFullError) return reply.code(429).send({ error: error.message })
  if (error instanceof TtsProviderError) return reply.code(502).send({ error: error.message })
  return null
}

export async function registerTts(app: FastifyInstance, tts: TtsService): Promise<void> {
  const personalFields = new Set(['order', 'remoteAudioCacheSize', 'voice', 'localProviderVersion'])
  app.get('/api/tts/config', async (request) => ({
    config: tts.getForUser(request.authUser!.id, request.authUser?.role === 'admin')
  }))

  app.put<{ Body: unknown }>('/api/tts/config', async (request, reply) => {
    const user = request.authUser!
    const body = request.body
    if (user.role !== 'admin' && body && typeof body === 'object' && !Array.isArray(body)
      && Object.keys(body).some(key => !personalFields.has(key))) {
      return reply.code(403).send({ error: 'Administrator access required' })
    }
    try {
      if (user.role !== 'admin') return { config: tts.savePreferences(user.id, body) }
      tts.save(user.id, body)
      return { config: tts.getForUser(user.id, true) }
    } catch (error) {
      if (error instanceof TtsProviderChangedError) {
        return reply.code(409).send({ error: error.message, code: 'TTS_PROVIDER_CHANGED', config: error.config })
      }
      const response = knownError(reply, error)
      if (response) return response
      throw error
    }
  })

  app.post<{ Body: unknown }>('/api/tts/speech', {
    bodyLimit: 16 * 1024,
    config: {
      rateLimit: {
        max: 120,
        timeWindow: '1 minute',
        keyGenerator: (request) => request.authUser?.id ?? request.ip
      }
    }
  }, async (request, reply) => {
    const abort = new AbortController()
    const onAborted = () => abort.abort()
    const onClose = () => {
      if (!reply.raw.writableEnded) abort.abort()
    }
    request.raw.once('aborted', onAborted)
    // The request body is already read; a later disconnect closes the response.
    reply.raw.once('close', onClose)
    try {
      const result = await tts.speech(request.authUser!.id, request.body, abort.signal, request.authUser?.role === 'admin')
      return reply
        .header('cache-control', 'no-store')
        .type(result.contentType)
        .send(result.audio)
    } catch (error) {
      const response = knownError(reply, error)
      if (response) return response
      throw error
    } finally {
      request.raw.removeListener('aborted', onAborted)
      reply.raw.removeListener('close', onClose)
    }
  })
}
