import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { after, before, beforeEach, describe, it, type Mock } from 'node:test'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import { SESSION_COOKIE } from '../src/auth.js'
import { provisionMemberSession } from './fixtures/member-session.js'
import { storedZip } from './fixtures/stored-zip.js'

const swordUrl = new URL('../src/sword.ts', import.meta.url).href
const mockSwordUrl = `data:text/javascript,${encodeURIComponent(`
  import { mock } from 'node:test'
  export const uninstallModule = mock.fn(async () => {})
  const unexpectedCall = () => { throw new Error('Unexpected SWORD call') }
  export let SWORD_DATA_DIR = ''
  export function setSwordDataDir(path) { SWORD_DATA_DIR = path }
  export const compareRange = unexpectedCall
  export const ensureRepoConfig = unexpectedCall
  export const getGeneralBookEntries = unexpectedCall
  export const getModuleBooks = unexpectedCall
  export const installModule = unexpectedCall
  export const listAvailableModules = unexpectedCall
  export const listCatalog = () => SWORD_DATA_DIR ? [] : unexpectedCall()
  export const listInstalledModules = unexpectedCall
  export const listRepositories = unexpectedCall
  export const lookupStrongs = unexpectedCall
  export const mapModuleReferences = unexpectedCall
  export const readChapter = unexpectedCall
  export const readCommentaryChapter = unexpectedCall
  export const readPlainChapter = unexpectedCall
  export const readPlainChapterWithSummary = unexpectedCall
  export const refreshLocalModules = () => { if (!SWORD_DATA_DIR) unexpectedCall() }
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
  let address: URL
  let uninstallModule: Mock<(moduleName: string) => Promise<void>>
  let setSwordDataDir: (path: string) => void
  let swordImport: typeof import('../src/sword-import.js')
  let adminCookies: Record<string, string>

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
    const sword = await import(mockSwordUrl) as {
      uninstallModule: typeof uninstallModule
      setSwordDataDir: typeof setSwordDataDir
    }
    uninstallModule = sword.uninstallModule
    setSwordDataDir = sword.setSwordDataDir
    const { buildApp } = await import('../src/app.js')
    const { registerSources } = await import('../src/routes/sources.js')
    swordImport = await import('../src/sword-import.js')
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
    address = new URL(await app.listen({ host: '127.0.0.1', port: 0 }))
  })

  beforeEach(() => uninstallModule.mock.resetCalls())
  after(async () => { await app?.close() })

  it('rejects a member without uninstalling the module', async () => {
    const ownerCookie = `${SESSION_COOKIE}=${adminCookies[SESSION_COOKIE]}`
    const memberCookie = await provisionMemberSession(app, ownerCookie)
    const response = await app.inject({ ...request, headers: { cookie: memberCookie } })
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

  const invalidModules = ['../etc', '..%2Fetc', 'WEB/path', 'WEB\\path', 'WEB name', '*', 'WEB\n']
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

  const zipModuleNames = [
    { name: '_WEB', zipAccepts: true, uninstallStatus: 200 },
    { name: '-WEB', zipAccepts: true, uninstallStatus: 200 },
    { name: '.WEB', zipAccepts: true, uninstallStatus: 200 },
    { name: '...', zipAccepts: true, uninstallStatus: 200 },
    { name: '0', zipAccepts: true, uninstallStatus: 200 },
    { name: 'Web-0_1.en', zipAccepts: true, uninstallStatus: 200 },
    { name: 'x'.repeat(80), zipAccepts: true, uninstallStatus: 200 },
    { name: 'x'.repeat(81), zipAccepts: false, uninstallStatus: 400 },
    { name: 'WEB/path', zipAccepts: false, uninstallStatus: 400 },
    { name: 'WEB\\path', zipAccepts: false, uninstallStatus: 400 },
    { name: 'WEB name', zipAccepts: false, uninstallStatus: 400 },
    { name: '*', zipAccepts: false, uninstallStatus: 400 },
    { name: 'WE\nB', zipAccepts: false, uninstallStatus: 400 },
    { name: '', zipAccepts: false, uninstallStatus: 400 },
    { name: '.', zipAccepts: false, uninstallStatus: 400 },
    { name: '..', zipAccepts: false, uninstallStatus: 400 }
  ]
  for (const { name, zipAccepts, uninstallStatus } of zipModuleNames) {
    it(`returns ${uninstallStatus} for an administrator uninstall of ${JSON.stringify(name)} and checks ZIP import`, async () => {
      const { parseSwordModuleConfig, SwordImportError, validSwordModuleName } = swordImport
      const config = `[${name}]\nModDrv=RawText\nDataPath=./modules/texts/rawtext/fixture\n`
      assert.equal(validSwordModuleName(name), zipAccepts)
      if (zipAccepts) {
        assert.equal(parseSwordModuleConfig(config).name, name)
      } else {
        assert.throws(() => parseSwordModuleConfig(config), SwordImportError)
      }

      // Pass the raw request path because app.inject() normalizes dot segments.
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        httpRequest(address, {
          method: 'DELETE',
          path: `/api/sources/${encodeURIComponent(name)}`,
          headers: { cookie: `${SESSION_COOKIE}=${adminCookies[SESSION_COOKIE]}` }
        }, resolve).on('error', reject).end()
      })
      const body: unknown = JSON.parse(await text(response))
      const succeeds = uninstallStatus === 200
      assert.deepEqual({
        status: response.statusCode,
        body,
        calls: uninstallModule.mock.calls.map((call) => call.arguments)
      }, {
        status: uninstallStatus,
        body: succeeds ? { ok: true } : { error: 'Invalid module' },
        calls: succeeds ? [[name]] : []
      })
    })
  }

  for (const name of ['.', '..']) {
    it(`refuses ZIP import of ${JSON.stringify(name)} before copying any files`, async (t) => {
      const scratch = await mkdtemp(join(tmpdir(), 'machaira-sword-test-'))
      t.after(async () => {
        setSwordDataDir('')
        await rm(scratch, { recursive: true, force: true })
      })
      const destination = join(scratch, 'sword')
      await mkdir(destination)
      setSwordDataDir(destination)

      const zipPath = join(scratch, 'module.zip')
      await writeFile(zipPath, storedZip({
        'mods.d/fixture.conf': `[${name}]\nModDrv=RawText\nDataPath=./modules/texts/rawtext/fixture\n`,
        'modules/texts/rawtext/fixture/data': 'fixture module text'
      }))
      const { importSwordZip, SwordImportError } = swordImport
      await assert.rejects(() => importSwordZip(zipPath), (error) => (
        error instanceof SwordImportError && error.message === 'Module configuration has an invalid name'
      ))
      assert.deepEqual(await readdir(destination), [])
    })
  }

  it('rejects non-string module names in the ZIP module name validator', () => {
    for (const value of [undefined, null, 123, ['WEB']]) {
      assert.equal(swordImport.validSwordModuleName(value), false)
    }
  })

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
