import assert from 'node:assert/strict'
import fs, { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { register, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test, type Mock, type TestContext } from 'node:test'
import Fastify from 'fastify'
import { registerTtsCache } from '../src/routes/tts-cache.js'
import { TtsAudioCache, type TtsCacheUsage } from '../src/tts-cache.js'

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
  ...args: Parameters<typeof import('../src/sword.js').uninstallModule>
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

async function fixture(t: TestContext, { fail = false, cleanupFailsFirst = false, hasCache = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'machaira-uninstall-cache-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const cache = new TtsAudioCache(directory, 1024)
  const calls: string[] = []
  const removed = new Set<string>()
  uninstallModule.mock.mockImplementation(async (module, invalidate, cleanup, guard) => {
    const remove = async (afterAbsent = cleanup) => {
      if (module === 'MissingFixture' || removed.has(module)) {
        await afterAbsent?.()
        return false
      }
      invalidate?.()
      if (fail) throw new Error('Fixture uninstall failure')
      removed.add(module)
      calls.push(`removed ${module}`)
      await afterAbsent?.()
      return true
    }
    return guard ? guard(remove) : remove()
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
  async function cleanup(module: string, remove: () => Promise<void>) {
    calls.push(`clean up ${module}`)
    if (cleanupFailsFirst) {
      cleanupFailsFirst = false
      throw new Error('Fixture cleanup failure')
    }
    await remove()
  }
  await registerSources(app, {
    catalogForConsent: (modules) => modules,
    invalidateModuleSource: (module) => { calls.push(`invalidate ${module}`) }
  }, hasCache ? {
    withConfirmedModuleRemoval: (module, bytes, remove) =>
      cache.withConfirmedModuleRemoval(module, bytes, removeEntries => remove(() => cleanup(module, removeEntries))),
    removeModule: (module) => cleanup(module, () => cache.removeModule(module))
  } : undefined)
  registerTtsCache(app, cache, true)
  const put = (letter: string, module?: string) => cache.getOrCreate(key(letter), module, undefined, async () => ({
    audio: Buffer.from(`fixture audio ${letter}`), contentType: 'audio/mpeg'
  }))
  const drop = (module: string, role = 'admin', confirmedBytes?: number | 'unknown') => app.inject({
    method: 'DELETE', url: `/api/sources/${module}${confirmedBytes === undefined ? '' : `?confirmedCacheBytes=${confirmedBytes}`}`,
    headers: { 'x-test-role': role }
  })
  const usage = () => app.inject({ method: 'GET', url: '/api/tts/cache', headers: { 'x-test-role': 'admin' } })
  const record = (letter: string) => readFile(join(directory, key(letter)))
  return { cache, directory, calls, put, drop, usage, record }
}

test('admin usage reports the bytes of the files a mixed shared and exclusive uninstall removes', async (t) => {
  const { cache, directory, calls, put, drop, usage, record } = await fixture(t)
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
  const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(record))
  const snapshot = await usage()
  assert.equal(snapshot.statusCode, 200)
  const web = snapshot.json<TtsCacheUsage>().translations.find(row => row.module === 'WEB')
  assert.equal(web?.bytes, a.length + b.length + c.length)
  assert.equal(web?.reclaimableBytes, a.length + b.length)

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
  const { calls, put, drop, record } = await fixture(t, { fail: true })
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

test('rechecks zero-byte uninstall against normal cache writes and lets pending playback finish', async (t) => {
  const { cache, calls, put, drop, usage, record } = await fixture(t)
  await put('A', 'KJV')
  await put('A', 'EmptyFixture')
  assert.equal((await drop('EmptyFixture', 'admin', 0)).statusCode, 200)
  await record('A')

  const snapshot = (await usage()).json<TtsCacheUsage>()
  assert.equal(snapshot.translations.some(row => row.module === 'WEB'), false)
  const updated = await put('B', 'WEB')
  const bytes = (await record('B')).length
  const denied = await drop('WEB', 'admin', 0)
  assert.equal(denied.statusCode, 409)
  assert.deepEqual(denied.json(), {
    error: 'Confirm speech cache removal', code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: bytes
  })
  assert.equal(calls.includes('invalidate WEB'), false)
  assert.equal((await record('B')).length, bytes)

  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  let began!: () => void
  const started = new Promise<void>(resolve => { began = resolve })
  const playing = cache.getOrCreate(key('C'), 'WEB', undefined, async () => {
    began()
    await pending
    return updated
  })
  await started
  try {
    assert.equal((await drop('WEB', 'admin', bytes)).statusCode, 200)
  } finally {
    finish()
  }
  assert.deepEqual(await playing, updated)
  for (const letter of ['B', 'C']) await assert.rejects(record(letter), { code: 'ENOENT' })
})

test('a newly shared entry reduces the exact uninstall confirmation, including to zero', async (t) => {
  const { calls, put, drop, usage, record } = await fixture(t)
  await put('A', 'WEB')
  await put('B', 'WEB')
  const reclaimable = async () => (await usage()).json<TtsCacheUsage>().translations
    .find(row => row.module === 'WEB')?.reclaimableBytes
  let confirmed = await reclaimable()
  assert.equal(confirmed, (await record('A')).length + (await record('B')).length)
  for (const [letter, bytes] of [['A', (await record('B')).length], ['B', 0]] as const) {
    await put(letter, 'KJV')
    const shared = await record(letter)
    const response = await drop('WEB', 'admin', confirmed)
    assert.equal(response.statusCode, 409)
    assert.deepEqual(response.json(), {
      error: 'Confirm speech cache removal', code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: bytes
    })
    assert.deepEqual(calls, [])
    assert.deepEqual(await record(letter), shared)
    assert.equal(await reclaimable(), bytes)
    confirmed = bytes
  }

  assert.equal((await drop('WEB', 'admin', confirmed)).statusCode, 200)
  assert.deepEqual(calls, ['invalidate WEB', 'removed WEB', 'clean up WEB'])
  const readback = (await usage()).json<TtsCacheUsage>()
  assert.deepEqual(readback.translations.map(row => row.module), ['KJV'])
  assert.equal(readback.totalBytes, (await record('A')).length + (await record('B')).length)
})

test('unmeasurable uninstall usage requires another confirmation and permits explicit unknown', async (t) => {
  const { calls, put, drop, record } = await fixture(t)
  await put('A', 'WEB')
  const scan = t.mock.method(fs, 'readdir', async () => { throw new Error('Fixture usage read failed') })
  syncBuiltinESMExports()
  try {
    const response = await drop('WEB', 'admin', (await record('A')).length)
    assert.equal(response.statusCode, 409)
    assert.deepEqual(response.json(), {
      error: 'Confirm speech cache removal', code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: null
    })
    assert.deepEqual(calls, [])
  } finally {
    scan.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal((await drop('WEB', 'admin', 'unknown')).statusCode, 200)
  await assert.rejects(record('A'), { code: 'ENOENT' })
})

test('without a configured cache an uninstall still requires an exact numeric confirmation of zero', async (t) => {
  const { calls, drop } = await fixture(t, { hasCache: false })
  const response = await drop('WEB', 'admin', 1)
  assert.equal(response.statusCode, 409)
  assert.equal(response.json().reclaimableBytes, 0)
  assert.deepEqual(calls, [])
  assert.equal((await drop('WEB', 'admin', 0)).statusCode, 200)
})

test('retries cache cleanup after a translation was removed before storage recovered', async (t) => {
  const { cache, calls, put, drop, record } = await fixture(t, { cleanupFailsFirst: true })
  await put('A', 'WEB')
  await put('A', 'KJV')
  await put('B', 'WEB')
  const shared = await record('A')
  const sole = await record('B')

  await cache.withModuleAdmission('WEB', async current => {
    const first = await drop('WEB', 'admin', sole.length)
    assert.equal(first.statusCode, 500)
    assert.deepEqual(first.json(), { error: 'Module is not installed. Speech cache cleanup failed.' })
    assert.deepEqual(await record('A'), shared)
    assert.deepEqual(await record('B'), sole)

    assert.equal((await drop('WEB')).statusCode, 404)
    assert.equal(current(), false)
  })
  assert.deepEqual(calls, ['invalidate WEB', 'removed WEB', 'clean up WEB', 'clean up WEB'])
  await assert.rejects(record('B'), { code: 'ENOENT' })
  const retained = await record('A')
  const metadataEnd = 36 + retained.readUInt32BE(32)
  assert.deepEqual(JSON.parse(retained.toString('utf8', 36, metadataEnd)).modules, ['KJV'])
})
