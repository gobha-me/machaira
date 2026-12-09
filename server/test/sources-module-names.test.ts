import assert from 'node:assert/strict'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { register } from 'node:module'
import { text } from 'node:stream/consumers'
import { after, before, beforeEach, describe, it, type Mock } from 'node:test'
import Fastify, { type FastifyInstance } from 'fastify'
import { openDatabase } from '../src/database.ts'
import { TranslationVisibilityService } from '../src/translation-visibility.ts'

// Isolate the route validation and record calls without opening a SWORD home
// or contacting a module repository. No native install is performed.
const swordUrl = new URL('../src/sword.ts', import.meta.url).href
const mockSwordUrl = `data:text/javascript,${encodeURIComponent(`
  import { mock } from 'node:test'
  const unexpected = () => { throw new Error('Unexpected SWORD call') }
  export const ensureRepoConfig = mock.fn(async () => {})
  export const installModule = mock.fn(async () => {})
  export const getGeneralBookEntries = mock.fn(async () => [])
  export const listRepositories = unexpected
  export const listAvailableModules = unexpected
  export const listInstalledModules = unexpected
  export const uninstallModule = unexpected
  export const listCatalog = unexpected
  export const refreshRepoConfig = unexpected
  export const repositoryDiagnostics = unexpected
  export const refreshLocalModules = unexpected
  export const SWORD_DATA_DIR = ''
`)}`

describe('SWORD module name validation (issue #311)', () => {
  let app: FastifyInstance
  let address: URL
  let ensureRepoConfig: Mock<() => Promise<void>>
  let installModule: Mock<(repository: string, name: string, progress: (value: number) => void) => Promise<void>>
  let getGeneralBookEntries: Mock<(name: string, limit: number) => Promise<unknown[]>>

  before(async () => {
    register(`data:text/javascript,${encodeURIComponent(`
      export async function resolve(specifier, context, nextResolve) {
        const resolved = await nextResolve(specifier, context)
        return resolved.url === ${JSON.stringify(swordUrl)}
          ? { url: ${JSON.stringify(mockSwordUrl)}, shortCircuit: true }
          : resolved
      }
    `)}`)
    const sword = await import(mockSwordUrl) as {
      ensureRepoConfig: typeof ensureRepoConfig
      installModule: typeof installModule
      getGeneralBookEntries: typeof getGeneralBookEntries
    }
    ;({ ensureRepoConfig, installModule, getGeneralBookEntries } = sword)
    const { registerSources } = await import('../src/routes/sources.js')
    app = Fastify({ logger: false })
    // Route-isolated validation tests supply the same account metadata and
    // visibility service as buildApp, without opening a native SWORD home.
    const db = openDatabase(':memory:')
    db.prepare(`INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
      VALUES ('fixture', 'Fixture', 'fixture', 'hash', 'member', 1)`).run()
    app.decorate('translationVisibility', new TranslationVisibilityService(db))
    app.decorateRequest('authUser', null)
    app.addHook('onRequest', async request => {
      request.authUser = { id: 'fixture', username: 'Fixture', role: 'member', mustChangePassword: false, setupCompleted: true }
    })
    app.addHook('onClose', async () => { db.close() })
    await registerSources(app)
    address = new URL(await app.listen({ host: '127.0.0.1', port: 0 }))
  })

  after(async () => { await app?.close() })
  beforeEach(() => {
    ensureRepoConfig.mock.resetCalls()
    installModule.mock.resetCalls()
    getGeneralBookEntries.mock.resetCalls()
  })

  function install(module: string, repository = 'TestRepository') {
    return app.inject({ method: 'POST', url: '/api/sources/install', payload: { repository, module } })
  }

  async function entries(module: string) {
    // Use Node's HTTP client for literal route parameters, since inject
    // normalizes reserved path segments before route dispatch.
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      httpRequest(address, {
        path: `/api/general-books/${encodeURIComponent(module)}/entries?limit=17`
      }, resolve).on('error', reject).end()
    })
    return { status: response.statusCode, body: JSON.parse(await text(response)) as unknown }
  }

  function assertNoSwordCalls() {
    assert.equal(ensureRepoConfig.mock.callCount(), 0)
    assert.equal(installModule.mock.callCount(), 0)
    assert.equal(getGeneralBookEntries.mock.callCount(), 0)
  }

  for (const name of ['.', '..', 'A'.repeat(81), 'two words', 'A/B', 'A\\B', '*', 'A\u0001B', 'é']) {
    it(`rejects invalid JSON module name ${JSON.stringify(name)} before install`, async () => {
      const response = await install(name)
      assert.deepEqual({ status: response.statusCode, body: response.json() }, {
        status: 400, body: { error: 'Invalid module' }
      })
      assertNoSwordCalls()
    })

    it(`rejects invalid entries module name ${JSON.stringify(name)} before reading`, async () => {
      assert.deepEqual(await entries(name), { status: 400, body: { error: 'Invalid module' } })
      assertNoSwordCalls()
    })
  }

  for (const name of ['WEB', '_WEB', '-WEB', '.WEB', '...', 'A'.repeat(80)]) {
    it(`allows supported module name ${JSON.stringify(name)} on install and entries`, async () => {
      const response = await install(`  ${name}  `, ' TestRepository ')
      assert.equal(response.statusCode, 200)
      assert.equal(response.body, `event: done\ndata: ${JSON.stringify({ module: name })}\n\n`)
      assert.equal(ensureRepoConfig.mock.callCount(), 1)
      assert.deepEqual(installModule.mock.calls.map(call => call.arguments.slice(0, 2)), [['TestRepository', name]])
      assert.deepEqual(await entries(name), { status: 200, body: { entries: [] } })
      assert.deepEqual(getGeneralBookEntries.mock.calls.map(call => call.arguments), [[name, 17]])
    })
  }

  it('retains the required-field message for whitespace-only module or repository', async () => {
    for (const response of [await install('  \t '), await install('WEB', '  ')]) {
      assert.deepEqual({ status: response.statusCode, body: response.json() }, {
        status: 400, body: { error: 'repository and module are required' }
      })
    }
    assertNoSwordCalls()
  })
})
