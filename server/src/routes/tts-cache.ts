import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { isTtsCacheModule, type TtsAudioCache, type TtsCacheUsage } from '../tts-cache.js'

const EMPTY_USAGE: TtsCacheUsage = { totalBytes: 0, voices: [], translations: [] }

export function registerTtsCache(app: FastifyInstance, cache: TtsAudioCache | undefined, enabled: boolean): void {
  const url = '/api/tts/cache'
  async function usageResponse(usage: TtsCacheUsage) {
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

  async function clear(request: FastifyRequest, reply: FastifyReply, module?: string) {
    if (request.authUser?.role !== 'admin') return reply.code(403).send({ error: 'Administrator access required' })
    reply.header('cache-control', 'no-store')
    if (module !== undefined && (!isTtsCacheModule(module) || module === '.' || module === '..')) {
      return reply.code(400).send({ error: 'Invalid translation' })
    }
    const { cleared, usage } = cache ? await cache.clear(module) : { cleared: true, usage: EMPTY_USAGE }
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

  app.delete(url, (request, reply) => clear(request, reply))
  app.delete<{ Params: { module: string } }>(url + '/:module', (request, reply) => clear(request, reply, request.params.module))
}
