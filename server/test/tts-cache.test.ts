import assert from 'node:assert/strict'
import fs, { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { openDatabase } from '../src/database.ts'
import { SecretStore } from '../src/secrets.ts'
import { MAX_TTS_AUDIO_BYTES, TtsService } from '../src/tts.ts'
import { TtsAudioCache } from '../src/tts-cache.ts'

const bundled = {
  source: 'bundled' as const, engine: 'kokoro',
  baseUrl: 'http://127.0.0.1:8880/v1', model: 'kokoro', voice: 'af_heart'
}
const input = { provider: 'local', text: 'Synthetic verse', module: 'WEB' }
const audioResponse = (text: string) => new Response(text, { headers: { 'content-type': 'audio/mpeg' } })

async function readCacheEntry(directory: string) {
  const entries = await readdir(directory)
  assert.equal(entries.length, 1)
  assert.match(entries[0], /^[A-Za-z0-9_-]{43}$/)
  const file = await readFile(join(directory, entries[0]))
  const metadataEnd = 36 + file.readUInt32BE(32)
  const metadata = JSON.parse(file.toString('utf8', 36, metadataEnd)) as {
    contentType: string; modules: string[]; associationsIncomplete: boolean
  }
  return { file, metadata }
}

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'machaira-tts-cache-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  for (const id of ['first', 'second']) {
    db.prepare('INSERT INTO users (id, username, username_normalized, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, 1)')
      .run(id, id, id, 'unused', 'member')
  }
  const secrets = new SecretStore(db, Buffer.alloc(32, 5))
  const service = (root = directory) => new TtsService(db, secrets, bundled, new TtsAudioCache(root, MAX_TTS_AUDIO_BYTES))
  return { directory, service }
}

test('reuses persisted audio across services and records additional modules without another synthesis', async (t) => {
  const { directory, service } = await fixture(t)
  const provider = t.mock.method(globalThis, 'fetch', async () => audioResponse('first audio'))

  const initial = await service().speech('first', input, undefined, false)
  const replay = await service().speech('second', { ...input, module: 'KJV' }, undefined, false)
  const again = await service().speech('first', input, undefined, false)

  assert.deepEqual(replay, initial)
  assert.deepEqual(again, initial)
  assert.equal(provider.mock.callCount(), 1)
  const { file, metadata } = await readCacheEntry(directory)
  assert.deepEqual(metadata, {
    contentType: 'audio/mpeg', modules: ['KJV', 'WEB'], associationsIncomplete: false
  })
  assert.equal(file.includes(Buffer.from(input.text)), false)
})

test('partitions the effective voice and a private provider from the shared deployment', async (t) => {
  const { service } = await fixture(t)
  const tts = service()
  let generation = 0
  const provider = t.mock.method(globalThis, 'fetch', async () => audioResponse('audio ' + ++generation))

  const shared = await tts.speech('first', input, undefined, false)
  tts.savePreferences('first', {
    order: ['local'], voice: 'af_sky',
    localProviderVersion: tts.getForUser('first', false).localProviderVersion
  })
  const anotherVoice = await tts.speech('first', input, undefined, false)
  assert.notDeepEqual(anotherVoice, shared)
  assert.deepEqual(await tts.speech('second', input, undefined, false), shared)

  tts.save('first', {
    order: ['local'],
    local: { provider: 'openai-compatible', ...bundled, apiKey: 'synthetic private credential' }
  })
  const privateAudio = await tts.speech('first', input)
  assert.notDeepEqual(privateAudio, anotherVoice)
  assert.deepEqual(await tts.speech('first', input, undefined, false), anotherVoice)
  assert.equal(provider.mock.callCount(), 3)

  const privateProvider = { ...bundled, provider: 'openai-compatible' }
  tts.save('first', { order: ['local'], local: { ...privateProvider, apiKey: 'replacement key' } })
  const afterRotation = await tts.speech('first', input)
  assert.notDeepEqual(afterRotation, privateAudio)
  const nextModel = { ...privateProvider, model: 'second model', apiKey: 'replacement key' }
  tts.save('first', { order: ['local'], local: nextModel })
  const modelAudio = await tts.speech('first', input)
  assert.notDeepEqual(modelAudio, afterRotation)
  tts.save('first', { order: ['local'], local: { ...nextModel, baseUrl: bundled.baseUrl + '/alternate' } })
  assert.notDeepEqual(await tts.speech('first', input), modelAudio)
  assert.equal(provider.mock.callCount(), 6)
})

test('regenerates corrupted audio and tolerates an unwritable cache', async (t) => {
  const { directory, service } = await fixture(t)
  let generation = 0
  const provider = t.mock.method(globalThis, 'fetch', async () => audioResponse('audio ' + ++generation))
  const tts = service()

  await tts.speech('first', input, undefined, false)
  const [name] = await readdir(directory)
  const path = join(directory, name)
  const bad = await readFile(path)
  bad[bad.length - 1] ^= 1
  await writeFile(path, bad)

  const cleaned = await tts.speech('first', input, undefined, false)
  assert.equal(cleaned.audio.toString(), 'audio 2')
  assert.deepEqual(await tts.speech('first', input, undefined, false), cleaned)
  assert.deepEqual(await readdir(directory), [name])

  const unwritable = service(path)
  assert.equal((await unwritable.speech('first', input, undefined, false)).audio.toString(), 'audio 3')
  assert.equal((await unwritable.speech('first', input, undefined, false)).audio.toString(), 'audio 4')
  assert.equal(provider.mock.callCount(), 4)
})

test('coalesces two subscribers and lets one leave without aborting synthesis', { timeout: 10_000 }, async (t) => {
  const { directory, service } = await fixture(t)
  const tts = service()
  let start!: (signal: AbortSignal) => void
  let deliver!: (response: Response) => void
  const started = new Promise<AbortSignal>((resolve) => { start = resolve })
  const delivery = new Promise<Response>((resolve) => { deliver = resolve })
  const provider = t.mock.method(globalThis, 'fetch', (_url: URL, request: RequestInit) => {
    start(request.signal!)
    return delivery
  })

  const controller = new AbortController()
  const departing = tts.speech('first', input, controller.signal, false)
  const staying = tts.speech('second', { ...input, module: 'KJV' }, undefined, false)
  const providerSignal = await started
  controller.abort()
  await assert.rejects(departing, /cancelled/)
  assert.equal(providerSignal.aborted, false)
  assert.deepEqual(await readdir(directory), [])

  deliver(audioResponse('shared audio'))
  assert.equal((await staying).audio.toString(), 'shared audio')
  assert.equal(provider.mock.callCount(), 1)
  assert.equal((await readdir(directory)).length, 1)
})

test('aborts synthesis when all listeners leave and lets a later request retry', { timeout: 10_000 }, async (t) => {
  const { service } = await fixture(t)
  const tts = service()
  let start!: (signal: AbortSignal) => void
  const started = new Promise<AbortSignal>((resolve) => { start = resolve })
  let calls = 0
  t.mock.method(globalThis, 'fetch', (_url: URL, request: RequestInit) => {
    if (++calls > 1) return Promise.resolve(audioResponse('retry'))
    const signal = request.signal!
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(signal.reason) }, { once: true })
      start(signal)
    })
  })
  const controller = new AbortController()
  const gone = tts.speech('first', input, controller.signal, false)
  const providerSignal = await started
  controller.abort()
  await assert.rejects(gone, /cancelled/)
  assert.equal(providerSignal.aborted, true)
  assert.equal((await tts.speech('first', input, undefined, false)).audio.toString(), 'retry')
  assert.equal(calls, 2)
})

test('keeps bounded associations and persists overflow across cache hits and restart', async (t) => {
  const { directory, service } = await fixture(t)
  const tts = service()
  const provider = t.mock.method(globalThis, 'fetch', async () => audioResponse('one synthesis'))
  const names = Array.from({ length: 256 }, (_, i) => 'module-' + String(i).padStart(3, '0'))
  await Promise.all(names.map((module) => tts.speech('first', { ...input, module }, undefined, false)))
  const complete = (await readCacheEntry(directory)).metadata
  assert.equal(complete.associationsIncomplete, false)
  assert.deepEqual(complete.modules, names)

  const overflow = await tts.speech('first', { ...input, module: 'overflow' }, undefined, false)
  assert.equal(overflow.audio.toString(), 'one synthesis')
  assert.deepEqual((await readCacheEntry(directory)).metadata, { ...complete, associationsIncomplete: true })
  assert.deepEqual(await service().speech('second', { ...input, module: names[0] }, undefined, false), overflow)
  assert.deepEqual((await readCacheEntry(directory)).metadata, { ...complete, associationsIncomplete: true })
  assert.equal(provider.mock.callCount(), 1)
})

test('records legacy missing module identity, retaining the marker on later known cache hits', async (t) => {
  const { directory, service } = await fixture(t)
  const provider = t.mock.method(globalThis, 'fetch', async () => audioResponse('one synthesis'))
  const tts = service()
  await tts.speech('first', input, undefined, false)
  assert.equal((await readCacheEntry(directory)).metadata.associationsIncomplete, false)

  const legacy = { provider: input.provider, text: input.text }
  await tts.speech('first', legacy, undefined, false)
  assert.equal((await readCacheEntry(directory)).metadata.associationsIncomplete, true)
  await service().speech('second', { ...input, module: 'KJV' }, undefined, false)
  assert.deepEqual((await readCacheEntry(directory)).metadata, {
    contentType: 'audio/mpeg', modules: ['KJV', 'WEB'], associationsIncomplete: true
  })
  assert.equal(provider.mock.callCount(), 1)
})

test('failed association persistence regenerates on one flight without cancelling the other subscriber', { timeout: 10_000 }, async (t) => {
  const { directory, service } = await fixture(t)
  const tts = service()
  let began!: (signal: AbortSignal) => void
  let deliver!: (response: Response) => void
  const started = new Promise<AbortSignal>((resolve) => { began = resolve })
  const delivery = new Promise<Response>((resolve) => { deliver = resolve })
  let calls = 0
  t.mock.method(globalThis, 'fetch', (_url: URL, request: RequestInit) => {
    if (++calls === 1) return Promise.resolve(audioResponse('retained audio'))
    began(request.signal!)
    return delivery
  })
  await tts.speech('first', input, undefined, false)

  const rename = t.mock.method(fs, 'rename', async () => { throw new Error('synthetic rename failure') })
  syncBuiltinESMExports()
  try {
    const changed = { ...input, module: 'KJV' }
    const controller = new AbortController()
    const departing = tts.speech('first', changed, controller.signal, false)
    const staying = tts.speech('second', changed, undefined, false)
    const providerSignal = await started
    controller.abort()
    await assert.rejects(departing, /cancelled/)
    assert.equal(providerSignal.aborted, false)
    deliver(audioResponse('uncached audio'))
    assert.equal((await staying).audio.toString(), 'uncached audio')
    assert.equal(calls, 2)
    assert.deepEqual((await readCacheEntry(directory)).metadata, {
      contentType: 'audio/mpeg', modules: ['WEB'], associationsIncomplete: false
    })
  } finally {
    rename.mock.restore()
    syncBuiltinESMExports()
  }
})
