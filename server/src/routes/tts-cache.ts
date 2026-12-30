import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  isTtsCacheModule, TtsCacheConfirmationRequired, type ConfirmedCacheBytes, type TtsAudioCache, type TtsCacheUsage
} from '../tts-cache.js'

const EMPTY_USAGE: TtsCacheUsage = { totalBytes: 0, voices: [], translations: [] }

export type CacheConfirmationQuery = { confirmedCacheBytes?: string }
type CacheUsageResponse = TtsCacheUsage & { enabled: boolean; lowSpace?: boolean }

export function confirmedCacheBytes(value: unknown): ConfirmedCacheBytes | undefined | null {
  if (value === undefined || value === 'unknown') return value
  const bytes = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(bytes) ? bytes : null
}

export function cacheConfirmationResponse(
  reply: FastifyReply, error: TtsCacheConfirmationRequired, usage?: CacheUsageResponse | null
) {
  return reply.code(409).header('cache-control', 'no-store').send({
    error: error.message, code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: error.reclaimableBytes, usage
  })
}

export function registerTtsCache(app: FastifyInstance, cache: TtsAudioCache | undefined, enabled: boolean): void {
  const url = '/api/tts/cache'
  async function usageResponse(usage: TtsCacheUsage): Promise<CacheUsageResponse> {
    const space = enabled ? await cache?.checkDiskSpace().catch(() => undefined) : undefined
    return { enabled, ...usage, lowSpace: space?.lowSpace }
  }

  app.get(url, async (request, reply) => {
    if (request.authUser?.role !== 'admin') return reply.code(403).send({ error: 'Administrator access required' })
    reply.header('cache-control', 'no-store')
    const audit = { actorId: request.authUser.id, enabled }
    try {
      const usage = cache ? await cache.getUsage() : EMPTY_USAGE
      request.log.info({ ...audit, totalBytes: usage.totalBytes }, 'Speech cache size read')
      return usageResponse(usage)
    } catch {
      request.log.error(audit, 'Speech cache size read failed')
      return reply.code(500).send({ error: 'Could not read speech cache size' })
    }
  })

  async function clear(request: FastifyRequest<{ Querystring: CacheConfirmationQuery }>, reply: FastifyReply, module?: string) {
    if (request.authUser?.role !== 'admin') return reply.code(403).send({ error: 'Administrator access required' })
    reply.header('cache-control', 'no-store')
    if (module !== undefined && (!isTtsCacheModule(module) || module === '.' || module === '..')) {
      return reply.code(400).send({ error: 'Invalid translation' })
    }
    const confirmed = confirmedCacheBytes(request.query.confirmedCacheBytes)
    if (confirmed === null) return reply.code(400).send({ error: 'Invalid confirmed cache bytes' })
    let result: Awaited<ReturnType<TtsAudioCache['clear']>>
    try {
      if (!cache && typeof confirmed === 'number' && confirmed !== EMPTY_USAGE.totalBytes) {
        throw new TtsCacheConfirmationRequired(EMPTY_USAGE.totalBytes, EMPTY_USAGE)
      }
      result = cache ? await cache.clear(module, confirmed) : { cleared: true, usage: EMPTY_USAGE }
    } catch (error) {
      if (!(error instanceof TtsCacheConfirmationRequired)) throw error
      return cacheConfirmationResponse(reply, error, error.usage && await usageResponse(error.usage))
    }
    const { cleared, usage } = result
    const audit = { actorId: request.authUser.id, enabled, module, cleared, totalBytes: usage?.totalBytes }
    if (!cleared || !usage) {
      request.log.error(audit, 'Speech cache clear failed')
      return reply.code(500).send({
        error: cleared ? 'Speech cache cleared, but its size could not be read' : 'Could not clear speech cache',
        usage: usage && await usageResponse(usage)
      })
    }
    request.log.info(audit, 'Speech cache cleared')
    return usageResponse(usage)
  }

  app.delete<{ Querystring: CacheConfirmationQuery }>(url, (request, reply) => clear(request, reply))
  app.delete<{ Params: { module: string }; Querystring: CacheConfirmationQuery }>(
    url + '/:module', (request, reply) => clear(request, reply, request.params.module))
}
