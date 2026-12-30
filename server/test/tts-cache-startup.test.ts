import assert from 'node:assert/strict'
import fs, { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { parseEnv } from 'node:util'
import NodeSwordInterface from 'node-sword-interface'
import { buildApp, type AppOptions } from '../src/app.ts'
import { createTtsAudioCache, parseTtsCacheConfig } from '../src/tts-cache-startup.ts'

const MIB = 1024 * 1024

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'machaira-tts-cache-startup-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return { directory, databasePath: join(directory, 'machaira.sqlite'), cachePath: join(directory, 'tts-audio-cache') }
}

test('native TTS disk cache config defaults on with a 512 MiB cap and accepts explicit overrides', async () => {
  const defaults = { enabled: true, maxBytes: 512 * MIB }
  assert.deepEqual(parseTtsCacheConfig({}), defaults)
  const example = await readFile(new URL('../../.env.example', import.meta.url), 'utf8')
  assert.deepEqual(parseTtsCacheConfig(parseEnv(example)), defaults)
  assert.deepEqual(parseTtsCacheConfig({ MACHAIRA_TTS_CACHE_ENABLED: 'false' }), { ...defaults, enabled: false })
  assert.deepEqual(parseTtsCacheConfig({ MACHAIRA_TTS_CACHE_MAX_MIB: '1' }), { enabled: true, maxBytes: MIB })
  assert.equal(parseTtsCacheConfig({ MACHAIRA_TTS_CACHE_MAX_MIB: '8589934591' }).maxBytes, 8589934591 * MIB)
})

test('native TTS disk cache config rejects malformed switches and unsafe caps', () => {
  for (const value of ['', '0', 'off', 'TRUE']) {
    assert.throws(() => parseTtsCacheConfig({ MACHAIRA_TTS_CACHE_ENABLED: value }), /MACHAIRA_TTS_CACHE_ENABLED/)
  }
  for (const value of ['', '0', '-1', '1.5', '1e3', '0x200', ' 512 ', '8589934592']) {
    assert.throws(() => parseTtsCacheConfig({ MACHAIRA_TTS_CACHE_MAX_MIB: value }), /MACHAIRA_TTS_CACHE_MAX_MIB/)
  }
})

test('app startup creates and reuses the disk cache, applies a new cap, and honors explicit opt-out', async (t) => {
  const { directory } = await fixture(t)
  const databasePath = join(directory, 'state', 'machaira.sqlite')
  const cachePath = join(directory, 'state', 'tts-audio-cache')
  const lookup = t.mock.method(NodeSwordInterface.prototype, 'getLocalModule', (name: string) =>
    ({ name, type: 'Biblical Texts' }))
  t.mock.method(NodeSwordInterface.prototype, 'getBookList', () => ['Gen'])
  t.mock.method(NodeSwordInterface.prototype, 'getBookChapterCount', () => 1)
  t.mock.method(NodeSwordInterface.prototype, 'getChapterText', (moduleCode: string) => [
    { moduleCode, bibleBookShortTitle: 'Gen', chapter: 1, verseNr: 1, content: 'Synthetic verse' }
  ])
  let requests = 0
  t.mock.method(globalThis, 'fetch', async () => new Response(`fixture audio ${++requests}`, {
    headers: { 'content-type': 'audio/mpeg' }
  }))
  const open = (ttsCache?: AppOptions['ttsCache']) => buildApp({
    databasePath, secretKey: Buffer.alloc(32, 5), logger: false, registerFeatureRoutes: false, ttsCache,
    deploymentProviders: { tts: {
      source: 'external', engine: 'kokoro', baseUrl: 'http://tts.invalid/v1', model: 'kokoro', voice: 'af_heart'
    } }
  })
  const speech = (app: Awaited<ReturnType<typeof open>>, cookie: string) => app.inject({
    method: 'POST', url: '/api/tts/speech', headers: { cookie },
    payload: {
      provider: 'local', text: 'Synthetic verse',
      verseRef: { module: 'Fixture', book: 'Gen', chapter: 1, verse: 1, chunk: 0 }
    }
  })

  let cookie: string
  let entries: string[]
  const first = await open()
  try {
    assert.ok((await lstat(cachePath)).isDirectory())
    const bootstrap = await first.inject({ method: 'POST', url: '/api/auth/bootstrap', payload: {
      username: 'Owner', password: 'correct horse battery staple'
    } })
    assert.equal(bootstrap.statusCode, 201)
    cookie = String(bootstrap.headers['set-cookie']).split(';', 1)[0]
    const response = await speech(first, cookie)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body, 'fixture audio 1')
    entries = await readdir(cachePath)
    assert.equal(entries.length, 1)
    assert.equal((await readdir(directory)).includes('tts-audio-cache'), false)
  } finally {
    await first.close()
  }

  const oldEntry = join(cachePath, 'A'.repeat(43))
  await writeFile(oldEntry, '', { flag: 'wx' })
  await truncate(oldEntry, 2 * MIB)
  await utimes(oldEntry, 1, 1)
  const capped = await open(parseTtsCacheConfig({ MACHAIRA_TTS_CACHE_MAX_MIB: '1' }))
  try {
    const response = await speech(capped, cookie)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body, 'fixture audio 1')
    assert.equal(requests, 1)
    assert.deepEqual(await readdir(cachePath), entries)
  } finally {
    await capped.close()
  }

  const stale = '.01234567-0123-4123-8123-0123456789ab'
  const stagingDirectory = '.01234567-0123-4123-8123-0123456789ac'
  const stagingLink = '.01234567-0123-4123-8123-0123456789ad'
  const unknown = '.01234567-0123-0123-8123-0123456789ab'
  await writeFile(join(cachePath, stale), 'stale staging file')
  await mkdir(join(cachePath, stagingDirectory))
  await writeFile(join(cachePath, unknown), 'unrecognized file')
  await symlink(unknown, join(cachePath, stagingLink))
  const retained = [unknown, stagingDirectory, stagingLink]
  const off = await open(parseTtsCacheConfig({ MACHAIRA_TTS_CACHE_ENABLED: 'false' }))
  try {
    assert.deepEqual((await readdir(cachePath)).sort(), [...entries, ...retained].sort())
    const response = await speech(off, cookie)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body, 'fixture audio 2')
    assert.equal(lookup.mock.callCount(), 2)
    assert.deepEqual((await readdir(cachePath)).sort(), [...entries, ...retained].sort())

    const url = '/api/tts/cache'
    const headers = { cookie }
    const usage = await off.inject({ method: 'GET', url, headers })
    const bytes = (await lstat(join(cachePath, entries[0]))).size
    const voices = [{ voice: 'af_heart', bytes }]
    assert.equal(usage.statusCode, 200)
    assert.deepEqual(usage.json(), {
      enabled: false, totalBytes: bytes, voices, translations: [{ module: 'Fixture', bytes, reclaimableBytes: bytes, voices }]
    })
    const clear = await off.inject({ method: 'DELETE', url, headers })
    assert.equal(clear.statusCode, 200)
    assert.deepEqual(clear.json(), { enabled: false, totalBytes: 0, voices: [], translations: [] })
    assert.deepEqual((await readdir(cachePath)).sort(), retained.sort())
  } finally {
    await off.close()
  }
})

test('cache startup leaves missing disabled caches and linked cache paths alone', async (t) => {
  const { directory, databasePath, cachePath } = await fixture(t)
  const log = { warn: t.mock.fn() }
  const off = parseTtsCacheConfig({ MACHAIRA_TTS_CACHE_ENABLED: 'false' })
  assert.equal(await createTtsAudioCache(databasePath, log, off), undefined)
  assert.equal(await createTtsAudioCache(':memory:', log), undefined)
  assert.deepEqual(await readdir(directory), [])
  assert.equal(log.warn.mock.callCount(), 0)

  await symlink(directory, cachePath, 'dir')
  const stage = join(directory, '.01234567-0123-4123-8123-0123456789ab')
  await writeFile(stage, 'retain file outside the cache')
  assert.equal(await createTtsAudioCache(databasePath, log), undefined)
  assert.equal(await createTtsAudioCache(databasePath, log, off), undefined)
  assert.ok((await lstat(cachePath)).isSymbolicLink())
  assert.equal(await readFile(stage, 'utf8'), 'retain file outside the cache')
  assert.equal(log.warn.mock.calls[0].arguments[1], 'TTS disk cache unavailable')
  const app = await buildApp({ databasePath, secretKey: Buffer.alloc(32, 5), logger: false, registerFeatureRoutes: false })
  try {
    assert.equal((await app.inject('/api/health')).statusCode, 200)
  } finally {
    await app.close()
  }
})

test('low space and capacity probe failures warn while keeping the bounded cache usable', async (t) => {
  const { databasePath, cachePath } = await fixture(t)
  const log = { warn: t.mock.fn() }
  const config = parseTtsCacheConfig({ MACHAIRA_TTS_CACHE_MAX_MIB: '1' })
  const probe = t.mock.method(fs, 'statfs', async () => ({
    type: 0, bsize: 4096, blocks: 2048, bfree: 512, bavail: 1, files: 0, ffree: 0
  }))
  syncBuiltinESMExports()
  try {
    const cache = await createTtsAudioCache(databasePath, log, config)
    assert.ok(cache)
    assert.deepEqual(probe.mock.calls[0].arguments, [cachePath])
    assert.deepEqual(log.warn.mock.calls[0].arguments, [
      { directory: cachePath, maxBytes: MIB, availableBytes: 4096 },
      'TTS disk cache cap exceeds available volume space'
    ])

    probe.mock.mockImplementation(async () => { throw new Error('Fixture probe failure') })
    const reopened = await createTtsAudioCache(databasePath, log, config)
    assert.ok(reopened)
    assert.equal(log.warn.mock.calls[1].arguments[1], 'Could not check available space for the TTS disk cache')
    const generate = t.mock.fn(async () => ({ audio: Buffer.from('fixture audio'), contentType: 'audio/mpeg' }))
    const key = 'B'.repeat(43)
    await cache.getOrCreate(key, 'Fixture', undefined, generate)
    await reopened.getOrCreate(key, 'Fixture', undefined, generate)
    assert.equal(generate.mock.callCount(), 1)
    assert.deepEqual(await readdir(cachePath), [key])
  } finally {
    probe.mock.restore()
    syncBuiltinESMExports()
  }
})

test('disabled speech playback still purges an uninstalled translation from the earlier cache', async (t) => {
  const { databasePath, cachePath } = await fixture(t)
  const translation = { name: 'Fixture', type: 'Biblical Texts' }
  let installed = true
  t.mock.method(NodeSwordInterface.prototype, 'getLocalModule', (name: string) => (
    installed && name === translation.name ? translation : undefined
  ))
  t.mock.method(NodeSwordInterface.prototype, 'getAllLocalModules', (kind: string) => (
    installed && kind === 'BIBLE' ? [translation] : []
  ))
  t.mock.method(NodeSwordInterface.prototype, 'uninstallModule', async () => { installed = false })
  t.mock.method(NodeSwordInterface.prototype, 'refreshLocalModules', () => {})
  const log = { warn: t.mock.fn() }
  const cache = await createTtsAudioCache(databasePath, log)
  assert.ok(cache)
  const generate = async () => ({ audio: Buffer.from('fixture audio'), contentType: 'audio/mpeg' })
  await cache.getOrCreate('A'.repeat(43), 'Fixture', undefined, generate)
  await cache.getOrCreate('B'.repeat(43), 'Another', undefined, generate)
  assert.equal((await readdir(cachePath)).length, 2)

  const disabled = await buildApp({
    databasePath, secretKey: Buffer.alloc(32, 5), logger: false,
    ttsCache: parseTtsCacheConfig({ MACHAIRA_TTS_CACHE_ENABLED: 'false' })
  })
  try {
    const bootstrap = await disabled.inject({ method: 'POST', url: '/api/auth/bootstrap', payload: {
      username: 'Owner', password: 'fixture password'
    } })
    assert.equal(bootstrap.statusCode, 201)
    const cookie = String(bootstrap.headers['set-cookie']).split(';', 1)[0]
    const removal = await disabled.inject({ method: 'DELETE', url: '/api/sources/Fixture', headers: { cookie } })
    assert.equal(removal.statusCode, 200, removal.body)
    assert.equal(installed, false)
    assert.deepEqual(await readdir(cachePath), ['B'.repeat(43)])
  } finally {
    await disabled.close()
  }
})
