import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { register } from 'node:module'
import { after, before, beforeEach, describe, it, type Mock } from 'node:test'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import { SESSION_COOKIE } from '../src/auth.js'

const swordUrl = new URL('../src/sword.ts', import.meta.url).href
const mockSwordUrl = `data:text/javascript,${encodeURIComponent(`
  import { mock } from 'node:test'
  export const uninstallModule = mock.fn(async () => {})
  const unexpectedCall = () => { throw new Error('Unexpected SWORD call') }
  export const SWORD_DATA_DIR = ''
  export const compareRange = unexpectedCall
  export const ensureRepoConfig = unexpectedCall
  export const getGeneralBookEntries = unexpectedCall
  export const getModuleBooks = unexpectedCall
  export const installModule = unexpectedCall
  export const listAvailableModules = unexpectedCall
  export const listCatalog = unexpectedCall
  export const listInstalledModules = unexpectedCall
  export const listRepositories = unexpectedCall
  export const lookupStrongs = unexpectedCall
  export const mapModuleReferences = unexpectedCall
  export const readChapter = unexpectedCall
  export const readCommentaryChapter = unexpectedCall
  export const readPlainChapter = unexpectedCall
  export const refreshLocalModules = unexpectedCall
  export const refreshRepoConfig = unexpectedCall
  export const repositoryDiagnostics = unexpectedCall
  export const searchModules = unexpectedCall
`)}`

function sessionCookies(response: LightMyRequestResponse): Record<string, string> {
  const session = response.cookies.find(({ name }) => name === SESSION_COOKIE)
  assert.ok(session)
  return { [SESSION_COOKIE]: session.value }
}

describe('DELETE /api/sources/:module', () => {
  const request = { method: 'DELETE', url: '/api/sources/WEB' } as const
  const unknownModule = 'NotInstalledFixture'
  const unknownRequest = { method: 'DELETE', url: `/api/sources/${unknownModule}` } as const
  let app: FastifyInstance
  let uninstallModule: Mock<(moduleName: string) => Promise<void>>
  let adminCookies: Record<string, string>
  let memberCookies: Record<string, string>

  before(async () => {
    // Install the mock before loading app.ts, which imports SWORD through several routes.
    register(`data:text/javascript,${encodeURIComponent(`
      export async function resolve(specifier, context, nextResolve) {
        const resolved = await nextResolve(specifier, context)
        return resolved.url === ${JSON.stringify(swordUrl)}
          ? { url: ${JSON.stringify(mockSwordUrl)}, shortCircuit: true }
          : resolved
      }
    `)}`)
    const sword = await import(mockSwordUrl) as { uninstallModule: typeof uninstallModule }
    uninstallModule = sword.uninstallModule
    const { buildApp } = await import('../src/app.js')
    const { registerSources } = await import('../src/routes/sources.js')
    app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    await registerSources(app)

    const admin = await app.inject({
      method: 'POST', url: '/api/auth/bootstrap',
      payload: { username: 'Owner', password: 'fixture admin passphrase' }
    })
    assert.equal(admin.statusCode, 201)
    adminCookies = sessionCookies(admin)

    const memberCredentials = { username: 'Reader', password: 'fixture member passphrase' }
    const created = await app.inject({
      method: 'POST', url: '/api/users', cookies: adminCookies,
      payload: { ...memberCredentials, role: 'member' }
    })
    assert.equal(created.statusCode, 201)
    const member = await app.inject({ method: 'POST', url: '/api/auth/login', payload: memberCredentials })
    assert.equal(member.statusCode, 200)
    memberCookies = sessionCookies(member)
  })

  beforeEach(() => uninstallModule.mock.resetCalls())
  after(async () => { await app?.close() })

  it('rejects a member without uninstalling the module', async () => {
    const response = await app.inject({ ...request, cookies: memberCookies })
    assert.equal(response.statusCode, 403)
    assert.deepEqual(response.json(), { error: 'Administrator access required' })
    assert.equal(uninstallModule.mock.callCount(), 0)
  })

  it('lets an administrator uninstall the requested module once', async () => {
    const response = await app.inject({ ...request, cookies: adminCookies })
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.json(), { ok: true })
    assert.deepEqual(uninstallModule.mock.calls.map((call) => call.arguments), [['WEB']])
  })

  it('rejects an unauthenticated request without uninstalling the module', async () => {
    const response = await app.inject(request)
    assert.equal(response.statusCode, 401)
    assert.deepEqual(response.json(), { error: 'Authentication required' })
    assert.equal(uninstallModule.mock.callCount(), 0)
  })

  it('rejects a garbage session cookie without uninstalling the module', async () => {
    const response = await app.inject({ ...request, cookies: { [SESSION_COOKIE]: 'invalid-session-fixture' } })
    assert.equal(response.statusCode, 401)
    assert.deepEqual(response.json(), { error: 'Authentication required' })
    assert.equal(uninstallModule.mock.callCount(), 0)
  })

  const invalidModules = ['../etc', '..%2Fetc', 'WEB/path', 'WEB\\path', 'WEB name', '*', 'WEB\n', '_WEB']
  for (const moduleName of invalidModules) {
    it(`rejects an administrator uninstall of ${JSON.stringify(moduleName)} without calling SWORD`, async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/sources/${encodeURIComponent(moduleName)}`,
        cookies: adminCookies
      })
      assert.equal(response.statusCode, 400)
      assert.deepEqual(response.json(), { error: 'Invalid module' })
      assert.equal(uninstallModule.mock.callCount(), 0)
    })
  }

  it('rejects an administrator uninstall of an overlong module name without calling SWORD', async () => {
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/sources/${'x'.repeat(129)}`,
      cookies: adminCookies
    })
    assert.ok([400, 414].includes(response.statusCode), String(response.statusCode))
    assert.equal(uninstallModule.mock.callCount(), 0)
  })

  it('returns success when SWORD resolves an administrator uninstall of an unknown module', async () => {
    const response = await app.inject({ ...unknownRequest, cookies: adminCookies })
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.json(), { ok: true })
    assert.deepEqual(uninstallModule.mock.calls.map((call) => call.arguments), [[unknownModule]])
  })

  it('returns the Fastify error when SWORD rejects an administrator uninstall of an unknown module', async () => {
    const failure = new Error(`Failed to remove /fixture/sword/${unknownModule}`)
    uninstallModule.mock.mockImplementationOnce(async () => { throw failure })

    const response = await app.inject({ ...unknownRequest, cookies: adminCookies })
    assert.equal(response.statusCode, 500)
    assert.deepEqual(response.json(), {
      statusCode: 500,
      error: 'Internal Server Error',
      message: failure.message
    })
    assert.deepEqual(uninstallModule.mock.calls.map((call) => call.arguments), [[unknownModule]])
  })
})
