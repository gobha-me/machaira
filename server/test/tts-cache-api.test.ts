import assert from 'node:assert/strict'
import fs, { lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import cookie from '@fastify/cookie'
import Fastify from 'fastify'
import { AuthService, SESSION_COOKIE } from '../src/auth.ts'
import { openDatabase } from '../src/database.ts'
import { registerTtsCache } from '../src/routes/tts-cache.ts'
import { TtsAudioCache, type TtsCacheUsage } from '../src/tts-cache.ts'
import { createTtsCacheMaintenance } from '../src/tts-cache-startup.ts'

const url = '/api/tts/cache'
const key = (letter: string) => letter.repeat(43)
const generate = async () => ({ audio: Buffer.from('fixture audio'), contentType: 'audio/mpeg' })
const emptyUsage = { totalBytes: 0, translations: [], voices: [] }

async function directory(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'machaira-tts-cache-api-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function fixture(t: TestContext, cache: TtsAudioCache | undefined, enabled: boolean) {
  const db = openDatabase(':memory:')
  const auth = new AuthService(db)
  const admin = await auth.bootstrap('Owner', 'fixture admin password')
  db.prepare(`INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
    VALUES ('reader', 'Reader', 'reader', 'unused', 'member', 1)`).run()
  const headers = (id: string) => ({ cookie: `${SESSION_COOKIE}=${auth.createSession(id)}` })
  const owner = headers(admin.id)
  const member = headers('reader')
  const events: Record<string, unknown>[] = []
  const app = Fastify({
    logger: { stream: { write: (line: string) => events.push(JSON.parse(line) as Record<string, unknown>) } }
  })
  t.after(async () => {
    await app.close()
    db.close()
  })
  await app.register(cookie)
  app.decorateRequest('authUser', null)
  app.addHook('onRequest', async (request, reply) => {
    request.authUser = auth.authenticate(request.cookies[SESSION_COOKIE])
    if (!request.authUser) return reply.code(401).send()
  })
  registerTtsCache(app, cache, enabled)
  return { app, owner, member, events, actorId: admin.id }
}

test('admin cache API measures shared audio and clears one translation across voices', async (t) => {
  const root = await directory(t)
  const cache = new TtsAudioCache(root, 1024)
  await cache.getOrCreate(key('A'), 'WEB', undefined, generate, 'alto')
  await cache.getOrCreate(key('A'), 'KJV', undefined, generate, 'alto')
  await cache.getOrCreate(key('B'), 'WEB', undefined, generate, 'soprano')
  const [shared, solo] = await Promise.all(['A', 'B'].map(async name => (await lstat(join(root, key(name)))).size))
  const { app, owner, member, events, actorId } = await fixture(t, cache, true)

  for (const [method, path] of [['GET', url], ['DELETE', url + '/WEB'], ['DELETE', url]] as const) {
    assert.equal((await app.inject({ method, url: path })).statusCode, 401)
    assert.equal((await app.inject({ method, url: path, headers: member })).statusCode, 403)
  }
  assert.ok(events.every(event => !('actorId' in event)))
  assert.equal((await app.inject({ method: 'DELETE', url: url + '/%20', headers: owner })).statusCode, 400)

  const get = () => app.inject({ method: 'GET', url, headers: owner })
  const initial = await get()
  const alto = { voice: 'alto', bytes: shared }
  const soprano = { voice: 'soprano', bytes: solo }
  assert.equal(initial.statusCode, 200)
  assert.equal(initial.headers['cache-control'], 'no-store')
  assert.deepEqual(initial.json(), {
    enabled: true, totalBytes: shared + solo, voices: [alto, soprano], translations: [
      { module: 'KJV', bytes: shared, reclaimableBytes: 0, voices: [alto] },
      { module: 'WEB', bytes: shared + solo, reclaimableBytes: solo, voices: [alto, soprano] }
    ]
  })

  const clear = () => app.inject({ method: 'DELETE', url: url + '/WEB', headers: owner })
  const staleClear = await app.inject({ method: 'DELETE', url: url + '/WEB?confirmedCacheBytes=0', headers: owner })
  assert.equal(staleClear.statusCode, 409)
  assert.deepEqual(staleClear.json(), {
    error: 'Confirm speech cache removal', code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: solo,
    usage: initial.json()
  })
  assert.deepEqual((await get()).json(), initial.json())
  const rename = t.mock.method(fs, 'rename', async () => { throw new Error('fixture private filesystem details') })
  syncBuiltinESMExports()
  try {
    const failed = await clear()
    assert.equal(failed.statusCode, 500)
    assert.deepEqual(failed.json(), { error: 'Could not clear speech cache', usage: (await get()).json() })
    assert.doesNotMatch(failed.body + JSON.stringify(events), /fixture private filesystem details/)
  } finally {
    rename.mock.restore()
    syncBuiltinESMExports()
  }

  const cleared = await app.inject({ method: 'DELETE', url: url + `/WEB?confirmedCacheBytes=${solo}`, headers: owner })
  assert.equal(cleared.statusCode, 200)
  const bytes = (await lstat(join(root, key('A')))).size
  const voices = [{ voice: 'alto', bytes }]
  assert.deepEqual(cleared.json(), { enabled: true, totalBytes: bytes, voices, translations: [
    { module: 'KJV', bytes, reclaimableBytes: bytes, voices }
  ] })
  assert.deepEqual(await readdir(root), [key('A')])
  assert.equal((await clear()).statusCode, 200)
  assert.ok(events.some(event => event.actorId === actorId && event.totalBytes === shared + solo
    && event.msg === 'Speech cache size read'))
  assert.ok(events.some(event => event.actorId === actorId && event.totalBytes === bytes
    && event.module === 'WEB' && event.msg === 'Speech cache cleared'))
})

test('admin cache usage and clear report low space without filesystem details and survive probe failure', async (t) => {
  const root = await directory(t)
  const cache = new TtsAudioCache(root, 1024, { maxTotalBytes: 1024 })
  await cache.getOrCreate(key('A'), 'WEB', undefined, generate, 'alto')
  const { app, owner, member } = await fixture(t, cache, true)
  const bytes = (await lstat(join(root, key('A')))).size
  const voices = [{ voice: 'alto', bytes }]
  const usage = { enabled: true, totalBytes: bytes, voices, translations: [{ module: 'WEB', bytes, reclaimableBytes: bytes, voices }] }
  let availableBlocks = 1
  const statfs = t.mock.method(fs, 'statfs', async () => ({
    type: 0, bsize: 512, blocks: 1024, bfree: 8, bavail: availableBlocks, files: 0, ffree: 0
  }))
  syncBuiltinESMExports()
  try {
    const denied = await app.inject({ method: 'GET', url, headers: member })
    assert.equal(denied.statusCode, 403)
    assert.equal(statfs.mock.callCount(), 0)

    const get = () => app.inject({ method: 'GET', url, headers: owner })
    const low = await get()
    assert.equal(low.statusCode, 200)
    assert.deepEqual(low.json(), { ...usage, lowSpace: true })

    availableBlocks = 2
    assert.deepEqual((await get()).json(), { ...usage, lowSpace: false })

    statfs.mock.mockImplementationOnce(async () => { throw new Error('fixture probe failure') })
    const unchecked = await get()
    assert.equal(unchecked.statusCode, 200)
    assert.deepEqual(unchecked.json(), usage)

    availableBlocks = 1
    const cleared = await app.inject({ method: 'DELETE', url, headers: owner })
    assert.equal(cleared.statusCode, 200)
    assert.deepEqual(cleared.json(), { enabled: true, ...emptyUsage, lowSpace: true })
  } finally {
    statfs.mock.restore()
    syncBuiltinESMExports()
  }
})

test('translation clear rejects a decrease to zero and accepts an exact zero for shared audio', async (t) => {
  const root = await directory(t)
  const cache = new TtsAudioCache(root, 1024)
  const { app, owner } = await fixture(t, cache, true)
  const get = async () => (await app.inject({ method: 'GET', url, headers: owner })).json<TtsCacheUsage>()
  const clear = (bytes: number) => app.inject({
    method: 'DELETE', url: `${url}/WEB?confirmedCacheBytes=${bytes}`, headers: owner
  })
  await cache.getOrCreate(key('A'), 'WEB', undefined, generate)
  const confirmed = (await get()).translations[0].reclaimableBytes
  assert.ok(confirmed > 0)
  await cache.getOrCreate(key('A'), 'KJV', undefined, generate)
  const current = await get()
  const stale = await clear(confirmed)
  assert.equal(stale.statusCode, 409)
  assert.deepEqual(stale.json(), {
    error: 'Confirm speech cache removal', code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: 0, usage: current
  })
  assert.deepEqual(await get(), current)

  const cleared = await clear(0)
  assert.equal(cleared.statusCode, 200)
  assert.deepEqual(cleared.json<TtsCacheUsage>().translations.map(row => row.module), ['KJV'])
  assert.deepEqual(await readdir(root), [key('A')])
})

test('clear all requires the exact total after cache growth, a partial clear, and an empty readback', async (t) => {
  const root = await directory(t)
  const cache = new TtsAudioCache(root, 1024)
  const { app, owner } = await fixture(t, cache, true)
  const get = async () => (await app.inject({ method: 'GET', url, headers: owner })).json<TtsCacheUsage>()
  const clear = (bytes: number, module?: string) => app.inject({
    method: 'DELETE', url: `${url}${module ? `/${module}` : ''}?confirmedCacheBytes=${bytes}`, headers: owner
  })
  await cache.getOrCreate(key('A'), 'WEB', undefined, generate)
  const initial = await get()
  await cache.getOrCreate(key('B'), 'KJV', undefined, generate)
  const grown = await get()

  const conflict = async (confirmed: number, current: TtsCacheUsage) => {
    const response = await clear(confirmed)
    assert.equal(response.statusCode, 409)
    assert.deepEqual(response.json(), {
      error: 'Confirm speech cache removal', code: 'TTS_CACHE_CONFIRMATION_REQUIRED',
      reclaimableBytes: current.totalBytes, usage: current
    })
    assert.deepEqual(await get(), current)
  }
  await conflict(initial.totalBytes, grown)
  assert.equal((await clear(grown.totalBytes - initial.totalBytes, 'KJV')).statusCode, 200)
  await conflict(grown.totalBytes, initial)
  const cleared = await clear(initial.totalBytes)
  assert.equal(cleared.statusCode, 200)
  const empty = { enabled: true, ...emptyUsage }
  assert.deepEqual(cleared.json(), empty)
  await conflict(initial.totalBytes, empty)
  assert.equal((await clear(0)).statusCode, 200)
})

test('without a configured cache, clear confirms only zero or the compatibility values', async (t) => {
  const { app, owner } = await fixture(t, undefined, false)
  for (const path of [url, `${url}/WEB`]) {
    const clear = (query: string) => app.inject({ method: 'DELETE', url: path + query, headers: owner })
    const stale = await clear('?confirmedCacheBytes=1')
    assert.equal(stale.statusCode, 409)
    assert.equal(stale.json().reclaimableBytes, 0)
    assert.deepEqual(stale.json().usage, { enabled: false, ...emptyUsage })
    for (const query of ['', '?confirmedCacheBytes=unknown', '?confirmedCacheBytes=0']) {
      assert.equal((await clear(query)).statusCode, 200)
    }
  }
})

test('admin clear all can reclaim disabled cache files and leaves unrelated paths alone', async (t) => {
  const root = await directory(t)
  const database = join(root, 'machaira.sqlite')
  const cachePath = join(root, 'tts-audio-cache')
  const maintenance = createTtsCacheMaintenance(database)
  const { app, owner } = await fixture(t, maintenance, false)
  const get = () => app.inject({ method: 'GET', url, headers: owner })
  const clear = () => app.inject({ method: 'DELETE', url, headers: owner })

  assert.deepEqual((await get()).json(), { enabled: false, ...emptyUsage })
  assert.deepEqual((await clear()).json(), { enabled: false, ...emptyUsage })
  assert.deepEqual(await readdir(root), [])
  await mkdir(cachePath)
  const cache = new TtsAudioCache(cachePath, 1024)
  await cache.getOrCreate(key('A'), 'WEB', undefined, generate, 'alto')
  const stage = '.01234567-0123-4123-8123-0123456789ab'
  await writeFile(join(cachePath, stage), 'stale staging file')
  await writeFile(join(cachePath, key('B')), 'bad record')
  await writeFile(join(cachePath, 'unrelated'), 'retain')
  await symlink('unrelated', join(cachePath, key('C')))
  await mkdir(join(cachePath, key('D')))

  const bytes = (await lstat(join(cachePath, key('A')))).size
  assert.deepEqual((await get()).json(), {
    enabled: false, totalBytes: bytes + 10, voices: [{ voice: 'alto', bytes }, { voice: null, bytes: 10 }],
    translations: [{ module: 'WEB', bytes, reclaimableBytes: bytes, voices: [{ voice: 'alto', bytes }] }]
  })
  assert.ok((await lstat(join(cachePath, stage))).isFile())
  const unlink = fs.unlink
  const failRemoval = t.mock.method(fs, 'unlink', async (path: string) => {
    if (path === join(cachePath, key('B'))) throw new Error('fixture unlink failure')
    await unlink(path)
  })
  syncBuiltinESMExports()
  try {
    const partial = await clear()
    assert.equal(partial.statusCode, 500)
    assert.deepEqual(partial.json(), {
      error: 'Could not clear speech cache',
      usage: { enabled: false, totalBytes: 10, voices: [{ voice: null, bytes: 10 }], translations: [] }
    })
  } finally {
    failRemoval.mock.restore()
    syncBuiltinESMExports()
  }
  const cleared = await app.inject({ method: 'DELETE', url: url + '?confirmedCacheBytes=unknown', headers: owner })
  assert.equal(cleared.statusCode, 200)
  assert.deepEqual(cleared.json(), { enabled: false, ...emptyUsage })
  assert.deepEqual((await readdir(cachePath)).sort(), [key('C'), key('D'), 'unrelated'])

  await rm(cachePath, { recursive: true })
  await writeFile(join(root, key('A')), 'retain target')
  await symlink(root, cachePath)
  const unknown = await app.inject({ method: 'DELETE', url: url + '?confirmedCacheBytes=0', headers: owner })
  assert.equal(unknown.statusCode, 409)
  assert.deepEqual(unknown.json(), {
    error: 'Confirm speech cache removal', code: 'TTS_CACHE_CONFIRMATION_REQUIRED', reclaimableBytes: null, usage: null
  })
  const failed = await clear()
  assert.equal(failed.statusCode, 500)
  assert.deepEqual(failed.json(), { error: 'Could not clear speech cache', usage: null })
  assert.equal((await get()).statusCode, 500)
  assert.ok((await lstat(join(root, key('A')))).isFile())
})
