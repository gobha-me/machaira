import type { FastifyInstance, FastifyReply } from 'fastify'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pipeline } from 'node:stream/promises'
import {
  ensureRepoConfig,
  refreshRepoConfig,
  listRepositories,
  listAvailableModules,
  listInstalledModules,
  installModule,
  uninstallModule,
  listCatalog,
  repositoryDiagnostics,
  getGeneralBookEntries,
  type ModuleType,
  type RepoModuleInfo
} from '../sword.js'
import { importSwordZip, SwordImportError, validSwordModuleName } from '../sword-import.js'
import type { SharedSemanticCorpus } from '../semantic-corpus.js'
import { TtsCacheConfirmationRequired, type TtsAudioCache } from '../tts-cache.js'
import { cacheConfirmationResponse, confirmedCacheBytes, type CacheConfirmationQuery } from './tts-cache.js'

const VALID_TYPES: ModuleType[] = ['BIBLE', 'GENBOOK', 'DICT', 'COMMENTARY']

export async function registerSources(
  app: FastifyInstance,
  corpus?: Pick<SharedSemanticCorpus, 'catalogForConsent' | 'invalidateModuleSource'>,
  audioCache?: Pick<TtsAudioCache, 'removeModule' | 'withConfirmedModuleRemoval'>
): Promise<void> {
  const consentCatalog = (modules: RepoModuleInfo[]) => corpus?.catalogForConsent(modules) ?? modules
  app.get('/api/repositories', async () => {
    await ensureRepoConfig()
    return { repositories: await listRepositories() }
  })

  app.post('/api/repositories/refresh', async () => {
    const refresh = await refreshRepoConfig()
    return { repositories: await listRepositories(), refresh }
  })

  app.get('/api/catalog', async (req) => {
    await ensureRepoConfig()
    return { modules: app.translationVisibility.describe(consentCatalog(await listCatalog()), req.authUser!), diagnostics: await repositoryDiagnostics() }
  })

  app.post('/api/catalog/refresh', async (req) => {
    const diagnostics = await refreshRepoConfig()
    return { modules: app.translationVisibility.describe(consentCatalog(await listCatalog()), req.authUser!), diagnostics }
  })

  app.get<{ Querystring: { type?: unknown } }>('/api/sources', async (req, reply) => {
    const requestedType = req.query.type
    if (requestedType !== undefined && typeof requestedType !== 'string') {
      return reply.code(400).send({ error: 'type must be a single string' })
    }
    await ensureRepoConfig()
    const type = (requestedType?.toUpperCase() as ModuleType) ?? 'BIBLE'
    if (!VALID_TYPES.includes(type)) {
      return { modules: [], error: `invalid type; expected one of ${VALID_TYPES.join(', ')}` }
    }
    return { modules: await listAvailableModules(type) }
  })

  app.get('/api/sources/installed', async (req) => {
    return { modules: app.translationVisibility.describe(consentCatalog(await listInstalledModules()), req.authUser!) }
  })

  const installedScripture = async (name: string) =>
    (await listInstalledModules()).find(module => module.name === name && module.kind === 'scripture')

  app.put<{ Params: { module: string }; Body: { visible?: unknown } }>('/api/sources/:module/visibility', async (req, reply) => {
    const name = req.params.module
    if (!validSwordModuleName(name) || name === '.' || name === '..' || typeof req.body?.visible !== 'boolean') {
      return reply.code(400).send({ error: 'Module and visible boolean are required' })
    }
    const module = await installedScripture(name)
    if (!module) return reply.code(404).send({ error: 'Translation is not installed' })
    app.translationVisibility.setVisible(req.authUser!.id, name, req.body.visible)
    const [personal] = app.translationVisibility.describe([module], req.authUser!)
    return { visible: personal.visible, references: personal.references }
  })

  app.put<{ Params: { module: string }; Body: { pinned?: unknown } }>('/api/sources/:module/pin', async (req, reply) => {
    if (req.authUser?.role !== 'admin') return reply.code(403).send({ error: 'Administrator access required' })
    const name = req.params.module
    if (!validSwordModuleName(name) || name === '.' || name === '..' || typeof req.body?.pinned !== 'boolean') {
      return reply.code(400).send({ error: 'Module and pinned boolean are required' })
    }
    const module = await installedScripture(name)
    if (!module) return reply.code(404).send({ error: 'Translation is not installed' })
    app.translationVisibility.setPinned(name, req.body.pinned)
    const [personal] = app.translationVisibility.describe([module], req.authUser)
    return { visible: personal.visible, references: personal.references }
  })

  app.delete<{ Params: { module: string }; Querystring: CacheConfirmationQuery }>('/api/sources/:module', async (req, reply) => {
    if (req.authUser?.role !== 'admin') return reply.code(403).send({ error: 'Administrator access required' })
    const moduleName = req.params.module
    // The URL path reserves the current and parent directory segments.
    if (!validSwordModuleName(moduleName) || moduleName === '.' || moduleName === '..') {
      return reply.code(400).send({ error: 'Invalid module' })
    }
    const confirmed = confirmedCacheBytes(req.query.confirmedCacheBytes)
    if (confirmed === null) return reply.code(400).send({ error: 'Invalid confirmed cache bytes' })
    if (!audioCache && typeof confirmed === 'number' && confirmed !== 0) {
      return cacheConfirmationResponse(reply, new TtsCacheConfirmationRequired(0, null))
    }
    let cleanupFailed = false
    const cleanup = (remove: () => Promise<void>) => async () => {
      try {
        await remove()
      } catch (error) {
        cleanupFailed = true
        req.log.error({ err: error }, 'Speech cache cleanup failed')
      }
    }
    try {
      const invalidate = corpus && (() => corpus.invalidateModuleSource(moduleName))
      let removed: boolean
      if (audioCache && typeof confirmed === 'number') {
        removed = await uninstallModule(moduleName, invalidate, undefined,
          remove => audioCache.withConfirmedModuleRemoval(moduleName, confirmed, removeEntries => remove(cleanup(removeEntries))))
      } else if (audioCache) {
        removed = await uninstallModule(moduleName, invalidate, cleanup(() => audioCache.removeModule(moduleName)))
      } else {
        removed = invalidate ? await uninstallModule(moduleName, invalidate) : await uninstallModule(moduleName)
      }
      if (cleanupFailed) {
        return reply.code(500).send({ error: 'Module is not installed. Speech cache cleanup failed.' })
      }
      if (!removed) return reply.code(404).send({ error: 'Module is not installed' })
      return { ok: true }
    } catch (error) {
      if (error instanceof TtsCacheConfirmationRequired) return cacheConfirmationResponse(reply, error)
      req.log.error({ err: error }, 'Module uninstall failed')
      return reply.code(500).send({ error: 'Could not remove module' })
    }
  })

  const streamInstall = async (repository: string, moduleName: string, reply: FastifyReply) => {
    await ensureRepoConfig()
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    })
    const send = (event: string, data: unknown) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }

    try {
      let last = -1
      const update = (pct: number) => {
        if (pct !== last) {
          last = pct
          send('progress', { module: moduleName, pct })
        }
      }
      if (corpus) await installModule(repository, moduleName, update, () => corpus.invalidateModuleSource(moduleName))
      else await installModule(repository, moduleName, update)
      // An explicit install also makes a previously hidden translation visible
      // to the requesting account. It does not change other accounts.
      app.translationVisibility.setVisible(reply.request.authUser!.id, moduleName, true)
      send('done', { module: moduleName })
    } catch (err) {
      send('error', { module: moduleName, message: (err as Error).message })
    } finally {
      reply.raw.end()
    }
  }

  // Repository is part of the identity: duplicate module names never install
  // from an arbitrary first match.
  app.post<{ Body: { repository?: string; module?: string } }>('/api/sources/install', async (req, reply) => {
    const repository = typeof req.body?.repository === 'string' ? req.body.repository.trim() : ''
    const moduleName = typeof req.body?.module === 'string' ? req.body.module.trim() : ''
    if (!repository || !moduleName) return reply.code(400).send({ error: 'repository and module are required' })
    if (!validSwordModuleName(moduleName)) return reply.code(400).send({ error: 'Invalid module' })
    return streamInstall(repository, moduleName, reply)
  })

  app.get<{ Params: { module: string }; Querystring: { limit?: string } }>('/api/general-books/:module/entries', async (req, reply) => {
    if (!validSwordModuleName(req.params.module)) return reply.code(400).send({ error: 'Invalid module' })
    const limit = req.query.limit === undefined ? 100000 : Number(req.query.limit)
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100000) return reply.code(400).send({ error: 'limit must be between 1 and 100000' })
    return { entries: await getGeneralBookEntries(req.params.module, limit) }
  })

  app.post('/api/sources/import', async (req, reply) => {
    if (req.authUser?.role !== 'admin') return reply.code(403).send({ error: 'Administrator access required' })
    if (!req.isMultipart()) return reply.code(400).send({ error: 'A multipart SWORD ZIP is required' })
    const part = await req.file()
    if (!part || !/\.zip$/i.test(part.filename)) return reply.code(400).send({ error: 'Choose a .zip SWORD module archive' })
    const scratch = await mkdtemp(join(tmpdir(), 'machaira-upload-'))
    const zipPath = join(scratch, 'module.zip')
    try {
      await pipeline(part.file, createWriteStream(zipPath, { flags: 'wx' }))
      if (part.file.truncated) return reply.code(413).send({ error: 'SWORD ZIP exceeds the 8 MiB upload limit' })
      return await importSwordZip(zipPath)
    } catch (error) {
      if (error instanceof app.multipartErrors.RequestFileTooLargeError) {
        return reply.code(413).send({ error: 'SWORD ZIP exceeds the 8 MiB upload limit' })
      }
      if (error instanceof SwordImportError) return reply.code(400).send({ error: error.message })
      throw error
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })
}
