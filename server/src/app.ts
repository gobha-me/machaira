import { dirname, join } from 'node:path'
import { CrossReferenceMapService } from './cross-reference-map.js'
import { registerCrossReferenceMap } from './routes/cross-reference-map.js'
import { CrossReferenceService } from './cross-references.js'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import cookie from '@fastify/cookie'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import staticFiles from '@fastify/static'
import multipart from '@fastify/multipart'
import { registerSecurity } from './security.js'
import { AuthService, SESSION_COOKIE } from './auth.js'
import { openDatabase } from './database.js'
import { registerAuth } from './routes/auth.js'
import { registerSources } from './routes/sources.js'
import { TranslationVisibilityService } from './translation-visibility.js'
import { registerReaderState } from './routes/reader-state.js'
import { registerRead } from './routes/read.js'
import { registerStudy } from './routes/study.js'
import { registerCommentary } from './routes/commentary.js'
import { SecretStore } from './secrets.js'
import { migrateStudyPartnerProvider } from './study-partner-provider.js'
import { migrateSharedEmbeddingProvider, needsSharedEmbeddingCatalog, pendingLegacyEmbeddingRunId } from './shared-embedding-provider.js'
import { checkLegacyEmbeddingSources } from './shared-embedding-source-check.js'
import { sharedModuleSignature } from './semantic-index-signatures.js'
import { SharedSemanticCorpus } from './semantic-corpus.js'
import * as sword from './sword.js'
import { PersonalDataService } from './personal-data.js'
import { registerPersonalData } from './routes/personal-data.js'
import { AiProviderService } from './ai.js'
import { ChatConversationService } from './chat.js'
import { registerAi } from './routes/ai.js'
import { SharedEmbeddingProviderService, SemanticIndexService } from './semantic.js'
import { registerSemantic } from './routes/semantic.js'
import { ConnectionsService } from './connections.js'
import { registerConnections } from './routes/connections.js'
import { TtsService } from './tts.js'
import type { TtsAudioCache } from './tts-cache.js'
import { createTtsAudioCache, createTtsCacheCleanup, createTtsCacheMaintenance, type TtsCacheConfig } from './tts-cache-startup.js'
import { registerTts } from './routes/tts.js'
import { registerTtsCache } from './routes/tts-cache.js'
import { SttService } from './stt.js'
import { registerStt } from './routes/stt.js'
import { ProviderDiscoveryService } from './provider-discovery.js'
import { registerProviderDiscovery } from './routes/provider-discovery.js'
import {
  DeploymentProviderService,
  parseDeploymentProviders,
  type DeploymentProviderConfigMap
} from './deployment-providers.js'
import { registerDeploymentProviders } from './routes/deployment-providers.js'

export interface AppOptions {
  databasePath: string
  secretKey: Buffer
  origin?: string
  production?: boolean
  hsts?: boolean
  logger?: boolean
  registerFeatureRoutes?: boolean
  clientPath?: string
  deploymentProviders?: DeploymentProviderConfigMap
  ttsCache?: TtsCacheConfig
  ttsAudioCache?: TtsAudioCache
}

const PUBLIC_API_PATHS = new Set([
  '/api/health',
  '/api/auth/status',
  '/api/auth/bootstrap',
  '/api/auth/login'
])

const PASSWORD_CHANGE_API_PATHS = new Set([
  '/api/auth/status',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/password',
  '/api/health'
])

function apiPath(request: FastifyRequest): string | null {
  const routePath = request.routeOptions.url
  if (routePath?.startsWith('/api/')) return routePath

  const path = request.url.split('?', 1)[0].replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*/i, '')
  const prefixEnd = path.indexOf('/', 1) + 1
  try {
    if (decodeURI(path.slice(0, prefixEnd)) !== '/api/') return null
  } catch {
    return null
  }

  // Keep encoded separators and dot segments intact. A malformed suffix still requires auth.
  const suffix = path.slice(prefixEnd)
  try {
    return '/api/' + decodeURI(suffix)
  } catch {
    return '/api/' + suffix
  }
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const defaults = parseDeploymentProviders(JSON.stringify(options.deploymentProviders ?? {}))
  const app = Fastify({ logger: options.logger ?? true })
  const db = openDatabase(options.databasePath)
  const auth = new AuthService(db)
  app.decorate('translationVisibility', new TranslationVisibilityService(db))
  const personalData = new PersonalDataService(db)

  const secrets = new SecretStore(db, options.secretKey)
  let ttsAudioCache: TtsAudioCache | undefined
  try {
    migrateStudyPartnerProvider(db, secrets)
    if (needsSharedEmbeddingCatalog(db)) {
      const modules = await sword.listInstalledModules()
      const provider = defaults.embeddings
      const runId = pendingLegacyEmbeddingRunId(db)
      const proof = runId === undefined ? undefined : await checkLegacyEmbeddingSources(db, runId, modules)
      const currentModules = proof ? await sword.listInstalledModules() : modules
      const catalogStable = sharedModuleSignature(modules) === sharedModuleSignature(currentModules)
      const verifiedRunId = proof?.verified && catalogStable ? runId : undefined
      const unverifiedConsentModules = !proof ? undefined
        : !proof.verified && proof.indexedModules.size === 0 ? 'all'
          : catalogStable ? proof.unverifiedModules : proof.indexedModules
      migrateSharedEmbeddingProvider(db, secrets, {
        modules: currentModules, verifiedRunId, unverifiedConsentModules,
        defaultProvider: provider && { kind: 'local', baseUrl: provider.baseUrl, model: provider.model }
      })
    } else {
      migrateSharedEmbeddingProvider(db, secrets)
    }
    ttsAudioCache = options.ttsCache?.enabled !== false && options.ttsAudioCache
      ? options.ttsAudioCache
      : await createTtsAudioCache(options.databasePath, app.log, options.ttsCache)
  } catch (error) {
    db.close()
    throw error
  }
  const ai = new AiProviderService(db, secrets)
  const chats = new ChatConversationService(db)
  const embeddingProviders = new SharedEmbeddingProviderService(db, secrets, defaults.embeddings)
  const semanticIndex = new SemanticIndexService(db, embeddingProviders, undefined, { logError: (error) => app.log.error(error) })
  const crossReferences = (options.registerFeatureRoutes ?? true)
    ? new CrossReferenceService(options.databasePath === ':memory:' ? ':memory:' : join(dirname(options.databasePath), 'cross-references.sqlite'))
    : undefined
  const connections = new ConnectionsService(semanticIndex, undefined, crossReferences)
  const tts = new TtsService(db, secrets, defaults.tts, ttsAudioCache && {
    cache: ttsAudioCache, isInstalledBible: sword.isInstalledBible
  })
  const stt = new SttService(db, secrets, defaults.stt)
  const providerDiscovery = new ProviderDiscoveryService(db, secrets)
  const deploymentProviders = new DeploymentProviderService(defaults)

  semanticIndex.startInterruptedJobs()
  app.addHook('onClose', async () => {
    await semanticIndex.stop()
    crossReferences?.db.close()
    db.close()
  })
  await registerSecurity(app, options.hsts ?? options.production ?? false)
  await app.register(cookie)
  await app.register(rateLimit, { global: false })
  await app.register(multipart, {
    limits: { fields: 2, files: 1, parts: 3, fileSize: 8 * 1024 * 1024, fieldSize: 200 }
  })
  // CORS can answer preflight before later hooks, so check temporary sessions first.
  app.decorateRequest('authUser', null)
  app.addHook('onRequest', async (request, reply) => {
    const path = apiPath(request)
    if (path === null) return
    const user = auth.authenticate(request.cookies[SESSION_COOKIE])
    if (user?.mustChangePassword && !PASSWORD_CHANGE_API_PATHS.has(path)) {
      return reply.code(403).send({ error: 'Password change required' })
    }
    request.authUser = user
  })

  await app.register(cors, {
    origin: options.origin ? [options.origin] : false,
    credentials: true
  })
  app.addHook('onRequest', async (request, reply) => {
    if (request.authUser || request.method === 'OPTIONS') return
    const path = apiPath(request)
    if (path === null) return
    if (!PUBLIC_API_PATHS.has(path)) {
      return reply.code(401).send({ error: 'Authentication required' })
    }
  })

  app.get('/api/health', async () => ({ ok: true }))
  await registerAuth(app, auth, options.production ?? false)
  await registerPersonalData(app, personalData)
  await registerReaderState(app, db)
  await registerAi(app, ai, chats)
  await registerSemantic(app, embeddingProviders, semanticIndex)
  await registerConnections(app, connections)
  await registerTts(app, tts)
  const savedAudioCache = ttsAudioCache ?? options.ttsAudioCache
  registerTtsCache(app, savedAudioCache ?? createTtsCacheMaintenance(options.databasePath), ttsAudioCache !== undefined)
  await registerStt(app, stt)
  await registerProviderDiscovery(app, providerDiscovery)
  await registerDeploymentProviders(app, deploymentProviders)

  if (options.registerFeatureRoutes ?? true) {
    await registerCrossReferenceMap(app, new CrossReferenceMapService(crossReferences!), semanticIndex)
    const ttsCacheCleanup = savedAudioCache ?? createTtsCacheCleanup(options.databasePath)
    await registerSources(app, new SharedSemanticCorpus(db), ttsCacheCleanup)
    await registerRead(app, crossReferences!)
    await registerStudy(app)
    await registerCommentary(app)
  }

  if (options.clientPath) {
    await app.register(staticFiles, {
      root: options.clientPath,
      prefix: '/'
    })
    // Browsers request /favicon.ico by default; answer it with the SVG icon
    // Vite copies from client/public instead of a 404.
    app.get('/favicon.ico', (_request, reply) => reply.sendFile('favicon.svg'))
  }

  return app
}
