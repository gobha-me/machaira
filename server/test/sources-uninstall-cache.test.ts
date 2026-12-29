import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test, type Mock, type TestContext } from 'node:test'
import Fastify from 'fastify'
import { TtsAudioCache } from '../src/tts-cache.js'

const swordUrl = new URL('../src/sword.ts', import.meta.url).href
const mockSwordUrl = `data:text/javascript,${encodeURIComponent(`
  import { mock } from 'node:test'
  const unexpected = () => { throw new Error('Unexpected SWORD call') }
  export const uninstallModule = mock.fn(unexpected)
  export const ensureRepoConfig = unexpected
  export const refreshRepoConfig = unexpected
  export const listRepositories = unexpected
  export const listAvailableModules = unexpected
  export const listInstalledModules = unexpected
  export const installModule = unexpected
  export const listCatalog = unexpected
  export const repositoryDiagnostics = unexpected
  export const getGeneralBookEntries = unexpected
  export const refreshLocalModules = unexpected
  export const SWORD_DATA_DIR = ''
`)}`
let uninstallModule: Mock<(
  module: string, invalidate?: () => void, cleanup?: () => Promise<void>
) => Promise<boolean>>
let registerSources: typeof import('../src/routes/sources.js').registerSources

before(async () => {
  register(`data:text/javascript,${encodeURIComponent(`
    export async function resolve(specifier, context, nextResolve) {
      const resolved = await nextResolve(specifier, context)
      return resolved.url === ${JSON.stringify(swordUrl)}
        ? { url: ${JSON.stringify(mockSwordUrl)}, shortCircuit: true }
        : resolved
    }
  `)}`)
  ;({ uninstallModule } = await import(mockSwordUrl) as { uninstallModule: typeof uninstallModule })
  ;({ registerSources } = await import('../src/routes/sources.js'))
})

const key = (letter: string) => letter.repeat(43)

async function fixture(t: TestContext, fail = false, cleanupFailsFirst = false) {
  const directory = await mkdtemp(join(tmpdir(), 'machaira-uninstall-cache-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const cache = new TtsAudioCache(directory, 1024)
  const calls: string[] = []
  const removed = new Set<string>()
  uninstallModule.mock.mockImplementation(async (module, invalidate, cleanup) => {
    if (module === 'MissingFixture' || removed.has(module)) {
      await cleanup?.()
      return false
    }
    invalidate?.()
    if (fail) throw new Error('Fixture uninstall failure')
    removed.add(module)
    calls.push(`removed ${module}`)
    await cleanup?.()
    return true
  })

  const app = Fastify()
  t.after(() => app.close())
  app.decorateRequest('authUser', null)
  app.addHook('onRequest', async (request) => {
    request.authUser = {
      id: 'fixture', username: 'Fixture', mustChangePassword: false, setupCompleted: true,
      role: request.headers['x-test-role'] === 'admin' ? 'admin' : 'member'
    }
  })
  await registerSources(app, {
    catalogForConsent: (modules) => modules,
    invalidateModuleSource: (module) => { calls.push(`invalidate ${module}`) }
  }, {
    removeModule: (module) => {
      calls.push(`clean up ${module}`)
      if (cleanupFailsFirst) {
        cleanupFailsFirst = false
        return Promise.reject(new Error('Fixture cleanup failure'))
      }
      return cache.removeModule(module)
    }
  })
  const put = (letter: string, module?: string) => cache.getOrCreate(key(letter), module, undefined, async () => ({
    audio: Buffer.from(`fixture audio ${letter}`), contentType: 'audio/mpeg'
  }))
  const drop = (module: string, role = 'admin') => app.inject({
    method: 'DELETE', url: `/api/sources/${module}`, headers: { 'x-test-role': role }
  })
  const record = (letter: string) => readFile(join(directory, key(letter)))
  return { cache, directory, calls, put, drop, record }
}

test('a successful admin uninstall removes only the requested cache links', async (t) => {
  const { cache, directory, calls, put, drop, record } = await fixture(t)
  const buffered = await put('A', 'WEB')
  await put('B', 'WEB')
  await put('B')
  const shared = await put('C', 'WEB')
  await put('C', 'KJV')
  await put('C')
  await put('D', 'KJV')
  await put('E')
  const unrelated = await record('D')
  const unlinkedLegacy = await record('E')

  const response = await drop('WEB')
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), { ok: true })
  assert.deepEqual(calls, ['invalidate WEB', 'removed WEB', 'clean up WEB'])
  assert.deepEqual((await readdir(directory)).sort(), ['C', 'D', 'E'].map(key))
  assert.equal(buffered.audio.toString(), 'fixture audio A')
  assert.deepEqual(await record('D'), unrelated)
  assert.deepEqual(await record('E'), unlinkedLegacy)

  const retained = await record('C')
  const metadataEnd = 36 + retained.readUInt32BE(32)
  assert.deepEqual(JSON.parse(retained.toString('utf8', 36, metadataEnd)), {
    contentType: 'audio/mpeg', modules: ['KJV'], associationsIncomplete: true
  })
  assert.deepEqual(await cache.getOrCreate(key('C'), 'KJV', undefined, async () => {
    assert.fail('expected the installed translation to reuse the audio')
  }), shared)
})

test('only an admin can clean stale links and a failed uninstall preserves installed links', async (t) => {
  const { calls, put, drop, record } = await fixture(t, true)
  await put('A', 'WEB')
  await put('B', 'MissingFixture')
  const installed = await record('A')
  assert.equal((await drop('WEB', 'member')).statusCode, 403)
  assert.deepEqual(calls, [])
  assert.equal((await drop('MissingFixture')).statusCode, 404)
  assert.deepEqual(calls, ['clean up MissingFixture'])
  const failed = await drop('WEB')
  assert.equal(failed.statusCode, 500)
  assert.deepEqual(failed.json(), { error: 'Could not remove module' })
  assert.deepEqual(calls, ['clean up MissingFixture', 'invalidate WEB'])
  assert.deepEqual(await record('A'), installed)
  await assert.rejects(record('B'), { code: 'ENOENT' })
})


test('retries cache cleanup after a translation was removed before storage recovered', async (t) => {
  const { cache, calls, put, drop, record } = await fixture(t, false, true)
  const generationBeforeRemoval = cache.moduleGeneration('WEB')
  await put('A', 'WEB')
  await put('A', 'KJV')
  await put('B', 'WEB')
  const shared = await record('A')
  const sole = await record('B')

  const first = await drop('WEB')
  assert.equal(first.statusCode, 500)
  assert.deepEqual(await record('A'), shared)
  assert.deepEqual(await record('B'), sole)

  assert.equal((await drop('WEB')).statusCode, 404)
  assert.deepEqual(calls, ['invalidate WEB', 'removed WEB', 'clean up WEB', 'clean up WEB'])
  await assert.rejects(record('B'), { code: 'ENOENT' })
  await cache.getOrCreate(key('B'), 'WEB', undefined, async () => ({
    audio: Buffer.from('stale audio'), contentType: 'audio/mpeg'
  }), generationBeforeRemoval)
  await assert.rejects(record('B'), { code: 'ENOENT' })
  const retained = await record('A')
  const metadataEnd = 36 + retained.readUInt32BE(32)
  assert.deepEqual(JSON.parse(retained.toString('utf8', 36, metadataEnd)).modules, ['KJV'])
})
