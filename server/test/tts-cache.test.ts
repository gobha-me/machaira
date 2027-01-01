import assert from 'node:assert/strict'
import fs, { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { VerseSpeechReference } from '@machaira/scripture'
import { openDatabase } from '../src/database.ts'
import { SecretStore } from '../src/secrets.ts'
import { MAX_TTS_AUDIO_BYTES, TtsProviderError, TtsService } from '../src/tts.ts'
import { TtsAudioCache } from '../src/tts-cache.ts'

const bundled = {
  source: 'bundled' as const, engine: 'kokoro',
  baseUrl: 'http://127.0.0.1:8880/v1', model: 'kokoro', voice: 'af_heart'
}
const input = {
  provider: 'local', text: 'Synthetic verse',
  verseRef: { module: 'WEB', book: 'Gen', chapter: 1, verse: 1, chunk: 0 }
}
const canonical = (module: string) => ({ ...input, verseRef: { ...input.verseRef, module } })
const audioResponse = (text: string) => new Response(text, { headers: { 'content-type': 'audio/mpeg' } })

async function readCacheEntry(directory: string) {
  const entries = await readdir(directory)
  assert.equal(entries.length, 1)
  assert.match(entries[0], /^[A-Za-z0-9_-]{43}$/)
  const file = await readFile(join(directory, entries[0]))
  const metadataEnd = 36 + file.readUInt32BE(32)
  const metadata = JSON.parse(file.toString('utf8', 36, metadataEnd)) as {
    contentType: string; modules: string[]; associationsIncomplete: boolean; voice?: string
  }
  return { file, metadata }
}

async function cacheDirectory(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'machaira-tts-cache-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

async function fixture(t: TestContext, readVerse = async (_reference: VerseSpeechReference): Promise<string | undefined> => input.text) {
  const directory = await cacheDirectory(t)
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  for (const id of ['first', 'second']) {
    db.prepare('INSERT INTO users (id, username, username_normalized, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, 1)')
      .run(id, id, id, 'unused', 'member')
  }
  const secrets = new SecretStore(db, Buffer.alloc(32, 5))
  const service = (root = directory) => new TtsService(db, secrets, bundled, {
    cache: new TtsAudioCache(root, MAX_TTS_AUDIO_BYTES), readVerse
  })
  return { directory, service }
}

test('reuses persisted audio across services and records additional modules without another synthesis', async (t) => {
  const { directory, service } = await fixture(t)
  const provider = t.mock.method(globalThis, 'fetch', async () => audioResponse('first audio'))

  const initial = await service().speech('first', input, undefined, false)
  const replay = await service().speech('second', canonical('KJV'), undefined, false)
  const again = await service().speech('first', input, undefined, false)

  assert.deepEqual(replay, initial)
  assert.deepEqual(again, initial)
  assert.equal(provider.mock.callCount(), 1)
  const { file, metadata } = await readCacheEntry(directory)
  assert.deepEqual(metadata, {
    contentType: 'audio/mpeg', modules: ['KJV', 'WEB'], associationsIncomplete: false, voice: 'af_heart'
  })
  assert.equal(file.includes(Buffer.from(input.text)), false)
})

test('partitions and records the authorized voice and keeps private providers separate', async (t) => {
  const { directory, service } = await fixture(t)
  const tts = service()
  let generation = 0
  const provider = t.mock.method(globalThis, 'fetch', async () => audioResponse('audio ' + ++generation))

  const shared = await tts.speech('first', input, undefined, false)
  tts.savePreferences('first', {
    order: ['local'], voice: 'af_sky',
    localProviderVersion: tts.getForUser('first', false).localProviderVersion
  })
  const anotherVoice = await tts.speech('first', { ...input, voice: 'unapproved' }, undefined, false)
  assert.notDeepEqual(anotherVoice, shared)
  assert.deepEqual(await tts.speech('second', input, undefined, false), shared)
  const { voices } = await new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES).getUsage()
  assert.deepEqual(voices.map(({ voice }) => voice), ['af_heart', 'af_sky'])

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
  const staying = tts.speech('second', canonical('KJV'), undefined, false)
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
  await Promise.all(names.map((module) => tts.speech('first', canonical(module), undefined, false)))
  const complete = (await readCacheEntry(directory)).metadata
  assert.equal(complete.associationsIncomplete, false)
  assert.deepEqual(complete.modules, names)

  const overflow = await tts.speech('first', canonical('overflow'), undefined, false)
  assert.equal(overflow.audio.toString(), 'one synthesis')
  assert.deepEqual((await readCacheEntry(directory)).metadata, { ...complete, associationsIncomplete: true })
  assert.deepEqual(await service().speech('second', canonical(names[0]), undefined, false), overflow)
  assert.deepEqual((await readCacheEntry(directory)).metadata, { ...complete, associationsIncomplete: true })
  assert.equal(provider.mock.callCount(), 1)
})

test('keeps legacy speech and unavailable verses uncached', async (t) => {
  let installed = false
  const lookup = t.mock.fn(async ({ module }: VerseSpeechReference) => {
    if (module === 'Unavailable') throw new Error('fixture lookup failure')
    return installed && module === input.verseRef.module ? input.text : undefined
  })
  const { directory, service } = await fixture(t, lookup)
  const tts = service()
  let generation = 0
  t.mock.method(globalThis, 'fetch', async () => audioResponse('audio ' + ++generation))
  const { verseRef: _reference, ...preview } = input
  const speak = async (request: object) => (await tts.speech('first', request, undefined, false)).audio.toString()

  assert.equal(await speak(preview), 'audio 1')
  assert.equal(await speak({ ...preview, module: 'WEB' }), 'audio 2')
  assert.equal(lookup.mock.callCount(), 0)
  assert.equal(await speak(input), 'audio 3')
  assert.deepEqual(await readdir(directory), [])

  installed = true
  assert.equal(await speak(input), 'audio 4')
  assert.equal(await speak(input), 'audio 4')
  const entry = await readCacheEntry(directory)

  installed = false
  assert.equal(await speak(input), 'audio 5')
  assert.equal(await speak(preview), 'audio 6')
  assert.equal(await speak(canonical('Unavailable')), 'audio 7')
  assert.deepEqual(await readCacheEntry(directory), entry)
  assert.deepEqual(lookup.mock.calls.map(call => call.arguments[0].module), [
    'WEB', 'WEB', 'WEB', 'WEB', 'Unavailable'
  ])
})

test('cancels speech during pending translation lookup', async (t) => {
  let finishLookup!: (text: string) => void
  const lookup = new Promise<string>(resolve => { finishLookup = resolve })
  const { directory, service } = await fixture(t, () => lookup)
  const provider = t.mock.method(globalThis, 'fetch', async () => audioResponse('unused'))
  const controller = new AbortController()
  const request = service().speech('first', input, controller.signal, false)
  const result = request.then(() => undefined, (error: unknown) => error)
  controller.abort()

  try {
    const error = await Promise.race([result, new Promise(resolve => setImmediate(resolve))])
    assert.ok(error instanceof TtsProviderError)
    assert.equal(error.message, 'TTS request was cancelled')
  } finally {
    finishLookup(input.text)
    await result
  }
  assert.equal(provider.mock.callCount(), 0)
  assert.deepEqual(await readdir(directory), [])
})

test('delivers speech without caching a lookup that became stale during uninstall', { timeout: 10_000 }, async (t) => {
  let finishLookup!: (text: string) => void
  const pending = new Promise<string>(resolve => { finishLookup = resolve })
  const lookup = t.mock.fn(async (_reference: VerseSpeechReference) => input.text)
  lookup.mock.mockImplementationOnce(() => pending)
  const { directory, service } = await fixture(t, lookup)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => audioResponse('fixture audio ' + ++calls))
  const tts = service()
  const speech = tts.speech('first', input, undefined, false)
  assert.equal(lookup.mock.callCount(), 1)

  try {
    await new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES).removeModule('WEB')
  } finally {
    finishLookup(input.text)
  }
  assert.deepEqual(await speech, cachedAudio('fixture audio 1'))
  assert.deepEqual(await readdir(directory), [])

  // A fresh positive lookup can admit the translation again after reinstall.
  assert.deepEqual(await tts.speech('first', input, undefined, false), cachedAudio('fixture audio 2'))
  assert.deepEqual((await readCacheEntry(directory)).metadata.modules, ['WEB'])
})

test('records legacy missing module identity, retaining the marker on later known cache hits', async (t) => {
  const directory = await cacheDirectory(t)
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  const generate = t.mock.fn(async () => cachedAudio('one synthesis'))
  await cache.getOrCreate(key('A'), 'WEB', undefined, generate)
  assert.equal((await readCacheEntry(directory)).metadata.associationsIncomplete, false)

  await cache.getOrCreate(key('A'), undefined, undefined, generate)
  assert.equal((await readCacheEntry(directory)).metadata.associationsIncomplete, true)
  const restart = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  await restart.getOrCreate(key('A'), 'KJV', undefined, generate)
  assert.deepEqual((await readCacheEntry(directory)).metadata, {
    contentType: 'audio/mpeg', modules: ['KJV', 'WEB'], associationsIncomplete: true
  })
  assert.equal(generate.mock.callCount(), 1)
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
    const changed = canonical('KJV')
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
      contentType: 'audio/mpeg', modules: ['WEB'], associationsIncomplete: false, voice: 'af_heart'
    })
  } finally {
    rename.mock.restore()
    syncBuiltinESMExports()
  }
})

const key = (letter: string) => letter.repeat(43)
const cachedAudio = (text: string) => ({ audio: Buffer.from(text), contentType: 'audio/mpeg' })

test('reuses legacy audio and reports its bytes without assigning the current voice', async (t) => {
  const directory = await cacheDirectory(t)
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  const generate = t.mock.fn(async () => cachedAudio('legacy audio'))
  await cache.getOrCreate(key('A'), 'WEB', undefined, generate)

  const restart = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  const replay = await restart.getOrCreate(key('A'), 'KJV', undefined, generate, 'af_heart')
  assert.deepEqual(replay, cachedAudio('legacy audio'))
  assert.equal(generate.mock.callCount(), 1)
  const { file, metadata } = await readCacheEntry(directory)
  assert.equal(metadata.voice, undefined)
  const bytes = file.length
  const voices = [{ voice: null, bytes }]
  assert.deepEqual(await restart.getUsage(), {
    totalBytes: bytes, voices,
    translations: [
      { module: 'KJV', bytes, reclaimableBytes: 0, voices },
      { module: 'WEB', bytes, reclaimableBytes: 0, voices }
    ]
  })
})

test('usage verifies the tail of large records before attributing their bytes', async (t) => {
  const directory = await cacheDirectory(t)
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES, { maxTotalBytes: 10 * 1024 * 1024 })
  const audio = Buffer.alloc(2 * 1024 * 1024 + 17, 0x41)
  const generate = async () => ({ audio, contentType: 'audio/mpeg' })
  await cache.getOrCreate(key('A'), 'WEB', undefined, generate, 'alto')
  await cache.getOrCreate(key('A'), 'KJV', undefined, generate)
  await cache.getOrCreate(key('B'), 'WEB', undefined, generate, 'soprano')

  const path = join(directory, key('B'))
  const file = await fs.open(path, 'r+')
  try {
    await file.write(Buffer.from([0x42]), 0, 1, (await file.stat()).size - 1)
  } finally {
    await file.close()
  }
  const valid = await lstat(join(directory, key('A')))
  const corrupt = await lstat(path)
  const voices = [{ voice: 'alto', bytes: valid.size }]
  assert.deepEqual(await cache.getUsage(), {
    totalBytes: valid.size + corrupt.size,
    voices: [...voices, { voice: null, bytes: corrupt.size }],
    translations: [
      { module: 'KJV', bytes: valid.size, reclaimableBytes: 0, voices },
      { module: 'WEB', bytes: valid.size, reclaimableBytes: 0, voices }
    ]
  })
  assert.equal((await lstat(join(directory, key('A')))).mtimeMs, valid.mtimeMs)
})

test('a usage read failure drains the other reads before releasing the queue', { timeout: 10_000 }, async (t) => {
  const directory = await cacheDirectory(t)
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  await put(cache, 'A')
  await put(cache, 'B')

  let markFailed!: () => void
  let markPaused!: () => void
  let resume!: () => void
  const failed = new Promise<void>(resolve => { markFailed = resolve })
  const started = new Promise<void>(resolve => { markPaused = resolve })
  const paused = new Promise<void>(resolve => { resume = resolve })
  const originalOpen = fs.open
  const open = t.mock.method(fs, 'open', async (...args: Parameters<typeof fs.open>) => {
    if (args[0] === join(directory, key('A'))) {
      markFailed()
      throw new Error('synthetic read failure')
    }
    if (args[0] === join(directory, key('B'))) {
      markPaused()
      await paused
    }
    return originalOpen(...args)
  })
  syncBuiltinESMExports()
  let usageSettled = false
  const usage = assert.rejects(cache.getUsage(), /synthetic read failure/).then(() => { usageSettled = true })
  try {
    await Promise.race([Promise.all([failed, started]), usage])
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(usageSettled, false)
    resume()
    await usage
  } finally {
    resume()
    await Promise.allSettled([usage])
    open.mock.restore()
    syncBuiltinESMExports()
  }
  await hit(cache, 'B')
})

test('clear readback sees the serialized removal before a queued disk hit records another link', { timeout: 10_000 }, async (t) => {
  const directory = await cacheDirectory(t)
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES, { maxTotalBytes: 1024 * 1024 })
  const generate = async () => cachedAudio('synthetic playback')
  const buffered = await cache.getOrCreate(key('A'), 'WEB', undefined, generate, 'alto')
  await cache.getOrCreate(key('B'), 'WEB', undefined, generate, 'alto')
  await cache.getOrCreate(key('B'), 'KJV', undefined, generate)

  let markReadback!: () => void
  let resume!: () => void
  const entered = new Promise<void>(resolve => { markReadback = resolve })
  const paused = new Promise<void>(resolve => { resume = resolve })
  const originalLstat = fs.lstat
  let scans = 0
  const stat = t.mock.method(fs, 'lstat', async (path: string) => {
    if (path === directory && ++scans === 2) {
      markReadback()
      await paused
    }
    return originalLstat(path)
  })
  syncBuiltinESMExports()
  const clear = cache.clear('WEB')
  let hit: ReturnType<TtsAudioCache['getOrCreate']> | undefined
  try {
    await Promise.race([entered, clear.then(() => assert.fail('expected a clear readback scan'))])
    assert.deepEqual(await readdir(directory), [key('B')])
    assert.deepEqual(buffered, cachedAudio('synthetic playback'))
    const { size } = await lstat(join(directory, key('B')))
    let hitFinished = false
    const playback = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES, { initialize: false })
    hit = playback.getOrCreate(key('B'), 'ASV', undefined, async () => {
      assert.fail('expected a disk cache hit')
    }).then(audio => {
      hitFinished = true
      return audio
    })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(hitFinished, false)
    resume()

    const voices = [{ voice: 'alto', bytes: size }]
    assert.deepEqual(await clear, {
      cleared: true, usage: {
        totalBytes: size, voices, translations: [{ module: 'KJV', bytes: size, reclaimableBytes: size, voices }]
      }
    })
    assert.deepEqual(await hit, buffered)
    const usage = await cache.getUsage()
    assert.deepEqual(usage.translations.map(({ module }) => module), ['ASV', 'KJV'])
    assert.equal(usage.totalBytes, (await lstat(join(directory, key('B')))).size)
  } finally {
    resume()
    await Promise.allSettled([clear, hit])
    stat.mock.restore()
    syncBuiltinESMExports()
  }
})

test('clearing a translation keeps existing shared playback and discards its in-flight writes', { timeout: 10_000 }, async (t) => {
  const directory = await cacheDirectory(t)
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  let markStarted!: () => void
  let resume!: () => void
  const started = new Promise<void>(resolve => { markStarted = resolve })
  const paused = new Promise<void>(resolve => { resume = resolve })
  let calls = 0
  const generate = async () => {
    if (++calls === 2) markStarted()
    await paused
    return cachedAudio('in-flight audio')
  }
  const solo = cache.getOrCreate(key('A'), 'WEB', undefined, generate)
  const first = cache.getOrCreate(key('B'), 'WEB', undefined, generate)
  await started
  const shared = cache.getOrCreate(key('B'), 'KJV', undefined, generate)

  try {
    assert.equal((await new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES).clear('WEB')).cleared, true)
  } finally {
    resume()
  }
  for (const audio of await Promise.all([solo, first, shared])) {
    assert.deepEqual(audio, cachedAudio('in-flight audio'))
  }
  assert.equal(calls, 2)
  assert.deepEqual(await readdir(directory), [])
})

test('a new request after clearing its only translation does not join pre-clear synthesis', { timeout: 10_000 }, async (t) => {
  for (const nextModule of ['WEB', 'KJV']) {
    await t.test(nextModule, async (t) => {
      const directory = await cacheDirectory(t)
      const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
      let markStarted!: () => void
      let resume!: () => void
      const started = new Promise<void>(resolve => { markStarted = resolve })
      const paused = new Promise<void>(resolve => { resume = resolve })
      const original = cache.getOrCreate(key('A'), 'WEB', undefined, async () => {
        markStarted()
        await paused
        return cachedAudio('pre-clear audio')
      })
      await started
      assert.equal((await cache.clear('WEB')).cleared, true)

      const generate = t.mock.fn(async () => cachedAudio('post-clear audio'))
      try {
        const next = await cache.getOrCreate(key('A'), nextModule, t.signal, generate)
        assert.deepEqual(next, cachedAudio('post-clear audio'))
      } finally {
        resume()
      }
      assert.deepEqual(await original, cachedAudio('pre-clear audio'))
      assert.equal(generate.mock.callCount(), 1)
      assert.deepEqual(await cache.getOrCreate(key('A'), nextModule, undefined, generate), cachedAudio('post-clear audio'))
      assert.equal(generate.mock.callCount(), 1)
    })
  }
})

test('cleared shared flights cannot publish over a fresh listen', { timeout: 10_000 }, async (t) => {
  for (const oldFinishesFirst of [true, false]) {
    await t.test(oldFinishesFirst ? 'old flight settles first' : 'new flight settles first', async (t) => {
      const directory = await cacheDirectory(t)
      const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
      let markStarted!: () => void
      let resume!: () => void
      const started = new Promise<void>(resolve => { markStarted = resolve })
      const paused = new Promise<void>(resolve => { resume = resolve })
      const old = async () => {
        markStarted()
        await paused
        return cachedAudio('shared old audio')
      }
      const removed = cache.getOrCreate(key('A'), 'WEB', undefined, old)
      await started
      const retained = cache.getOrCreate(key('A'), 'KJV', undefined, old)
      assert.equal((await cache.clear('WEB')).cleared, true)

      const generate = t.mock.fn(async () => cachedAudio('new audio'))
      try {
        if (oldFinishesFirst) {
          resume()
          await removed
        }
        assert.deepEqual(await cache.getOrCreate(key('A'), 'WEB', t.signal, generate), cachedAudio('new audio'))
      } finally {
        resume()
      }
      assert.deepEqual(await Promise.all([removed, retained]), [cachedAudio('shared old audio'), cachedAudio('shared old audio')])
      assert.deepEqual(await cache.getOrCreate(key('A'), 'WEB', undefined, generate), cachedAudio('new audio'))
      assert.equal(generate.mock.callCount(), 1)
    })
  }
})

test('clearing an overflow translation fences flights with incomplete associations', { timeout: 10_000 }, async (t) => {
  const directory = await cacheDirectory(t)
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  let markStarted!: () => void
  let resume!: () => void
  const started = new Promise<void>(resolve => { markStarted = resolve })
  const paused = new Promise<void>(resolve => { resume = resolve })
  const original = async () => {
    markStarted()
    await paused
    return cachedAudio('incomplete old audio')
  }
  const first = cache.getOrCreate(key('A'), 'WEB', undefined, original)
  await started
  const subscribers = Array.from({ length: 255 }, (_, i) =>
    cache.getOrCreate(key('A'), `Translation-${i}`, undefined, original))
  const overflow = cache.getOrCreate(key('A'), 'Overflow', undefined, original)
  assert.equal((await cache.clear('Overflow')).cleared, true)

  const generate = t.mock.fn(async () => cachedAudio('fresh audio'))
  const next = cache.getOrCreate(key('A'), 'Overflow', undefined, generate)
  resume()
  assert.deepEqual(await next, cachedAudio('fresh audio'))
  for (const result of await Promise.all([first, ...subscribers, overflow])) {
    assert.deepEqual(result, cachedAudio('incomplete old audio'))
  }
  assert.deepEqual(await cache.getOrCreate(key('A'), 'Overflow', undefined, generate), cachedAudio('fresh audio'))
  assert.equal(generate.mock.callCount(), 1)
})

test('clear all fences existing synthesis and lookups across cache instances', { timeout: 10_000 }, async (t) => {
  const directory = await cacheDirectory(t)
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  const maintenance = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES, { initialize: false })
  let markStarted!: () => void
  let resume!: () => void
  const started = new Promise<void>(resolve => { markStarted = resolve })
  const paused = new Promise<void>(resolve => { resume = resolve })
  let calls = 0
  const generate = async (signal?: AbortSignal) => {
    if (++calls === 2) markStarted()
    await paused
    assert.equal(signal?.aborted, false)
    return cachedAudio('old audio')
  }
  const known = cache.getOrCreate(key('A'), 'WEB', undefined, generate, 'voice')
  const unknown = cache.getOrCreate(key('B'), undefined, undefined, generate)
  const lookup = cache.withModuleAdmission('KJV', async current => {
    await paused
    return current()
  })
  await started

  try {
    assert.deepEqual(await maintenance.clear(), {
      cleared: true, usage: { totalBytes: 0, voices: [], translations: [] }
    })
    const generateFresh = async () => cachedAudio('fresh audio')
    assert.deepEqual(await cache.getOrCreate(key('A'), 'KJV', undefined, generateFresh), cachedAudio('fresh audio'))
  } finally {
    resume()
  }
  assert.deepEqual(await Promise.all([known, unknown, lookup]), [cachedAudio('old audio'), cachedAudio('old audio'), false])
  assert.deepEqual(await readdir(directory), [key('A')])
  assert.deepEqual((await readCacheEntry(directory)).metadata.modules, ['KJV'])
  assert.deepEqual(await cache.getOrCreate(key('A'), 'KJV', undefined, generate), cachedAudio('fresh audio'))
  assert.equal(calls, 2)
})

function put(cache: TtsAudioCache, letter: string, text = letter.repeat(8)) {
  return cache.getOrCreate(key(letter), 'WEB', undefined, async () => cachedAudio(text))
}

async function hit(cache: TtsAudioCache, letter: string) {
  const result = await cache.getOrCreate(key(letter), 'WEB', undefined, async () => {
    assert.fail('expected a disk cache hit')
  })
  assert.deepEqual(result, cachedAudio(letter.repeat(8)))
  return result
}

test('trims to the serialized byte cap at startup and retains hit recency across restart', async (t) => {
  const directory = await cacheDirectory(t)
  const seed = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  for (const letter of ['A', 'B', 'C']) {
    await put(seed, letter)
    await utimes(join(directory, key(letter)), 1, 1)
  }
  const bytes = (await lstat(join(directory, key('A')))).size
  const restart = () => new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES, { maxTotalBytes: 2 * bytes })
  const cache = restart()

  await hit(cache, 'B')
  assert.deepEqual((await readdir(directory)).sort(), [key('B'), key('C')])
  await put(cache, 'D')
  assert.deepEqual((await readdir(directory)).sort(), [key('B'), key('D')])
  await hit(cache, 'B')

  await put(restart(), 'E')
  assert.deepEqual((await readdir(directory)).sort(), [key('B'), key('E')])
})

test('serves audio whose serialized record cannot fit without displacing cached audio', async (t) => {
  const directory = await cacheDirectory(t)
  const seed = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  await put(seed, 'A')
  const { size } = await lstat(join(directory, key('A')))
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES, { maxTotalBytes: size })
  const generate = t.mock.fn(async () => cachedAudio('oversized'))
  const request = () => cache.getOrCreate(key('B'), 'WEB', undefined, generate)

  const results = await Promise.all([request(), request()])
  assert.deepEqual(results, [cachedAudio('oversized'), cachedAudio('oversized')])
  assert.equal(generate.mock.callCount(), 1)
  await request()
  assert.equal(generate.mock.callCount(), 2)
  await hit(cache, 'A')
  assert.deepEqual(await readdir(directory), [key('A')])
})

test('charges a metadata rewrite for the replacement size', async (t) => {
  const directory = await cacheDirectory(t)
  const seed = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  await put(seed, 'A')
  await put(seed, 'B')
  const { size } = await lstat(join(directory, key('A')))
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES, { maxTotalBytes: 2 * size })

  const rewritten = await cache.getOrCreate(key('A'), 'KJV', undefined, async () => {
    assert.fail('expected to reuse buffered audio for the rewrite')
  })
  assert.deepEqual(rewritten, cachedAudio('AAAAAAAA'))
  const { file, metadata } = await readCacheEntry(directory)
  assert.ok(file.length > size && file.length <= 2 * size)
  assert.deepEqual(metadata.modules, ['KJV', 'WEB'])
  await hit(cache, 'A')
})

test('cleans only regular staging files with owned names even with the cap omitted', async (t) => {
  const directory = await cacheDirectory(t)
  const leftover = '.01234567-0123-4123-8123-0123456789ab'
  const stagingDirectory = '.01234567-0123-4123-8123-0123456789ac'
  const stagingLink = '.01234567-0123-4123-8123-0123456789ad'
  const unrelated = '.01234567-0123-3123-8123-0123456789ab'
  await writeFile(join(directory, leftover), 'partial record')
  await writeFile(join(directory, unrelated), 'unrelated file')
  await mkdir(join(directory, stagingDirectory))
  await symlink(unrelated, join(directory, stagingLink))

  await put(new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES), 'A')
  assert.deepEqual((await readdir(directory)).sort(), [unrelated, stagingDirectory, stagingLink, key('A')])
  assert.equal((await lstat(join(directory, stagingDirectory))).isDirectory(), true)
  assert.equal((await lstat(join(directory, stagingLink))).isSymbolicLink(), true)
  assert.equal(await readFile(join(directory, unrelated), 'utf8'), 'unrelated file')
})

test('accounts for missing and replaced records and ignores unrelated names and nonregular entries', async (t) => {
  const directory = await cacheDirectory(t)
  const seed = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  await put(seed, 'A')
  await put(seed, 'B')
  const { size } = await lstat(join(directory, key('A')))
  const unrelated = key('A') + 'x'
  await writeFile(join(directory, unrelated), Buffer.alloc(3 * size))
  await mkdir(join(directory, key('C')))
  await symlink(unrelated, join(directory, key('D')))
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES, { maxTotalBytes: 2 * size })

  await hit(cache, 'A')
  await rm(join(directory, key('B')))
  await put(cache, 'E')
  await writeFile(join(directory, key('E')), Buffer.alloc(size + 9))
  assert.deepEqual(await put(cache, 'E'), cachedAudio('EEEEEEEE'))
  await hit(cache, 'E')
  assert.equal((await lstat(join(directory, key('E')))).size, size)
  assert.deepEqual(await put(cache, 'C'), cachedAudio('CCCCCCCC'))
  assert.deepEqual(await put(cache, 'D'), cachedAudio('DDDDDDDD'))
  await hit(cache, 'A')
  assert.equal((await lstat(join(directory, key('C')))).isDirectory(), true)
  assert.equal((await lstat(join(directory, key('D')))).isSymbolicLink(), true)
  assert.equal((await lstat(join(directory, unrelated))).size, 3 * size)
})

test('keeps the cap when separate misses finish synthesis together', { timeout: 10_000 }, async (t) => {
  const directory = await cacheDirectory(t)
  const seed = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  await put(seed, 'A')
  const { size } = await lstat(join(directory, key('A')))
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES, { maxTotalBytes: 2 * size })

  let start!: () => void
  let deliver!: () => void
  const bothStarted = new Promise<void>((resolve) => { start = resolve })
  const delivery = new Promise<void>((resolve) => { deliver = resolve })
  let calls = 0
  const request = (letter: string) => cache.getOrCreate(key(letter), 'WEB', undefined, async () => {
    if (++calls === 2) start()
    await delivery
    return cachedAudio(letter.repeat(8))
  })

  const first = request('B')
  const second = request('C')
  await bothStarted
  deliver()
  assert.deepEqual(await Promise.all([first, second]), [cachedAudio('BBBBBBBB'), cachedAudio('CCCCCCCC')])
  assert.deepEqual((await readdir(directory)).sort(), [key('B'), key('C')])
  await hit(cache, 'B')
  await hit(cache, 'C')
})

test('coordinates concurrent publications and startup cleanup while buffered audio remains usable', { timeout: 10_000 }, async (t) => {
  const directory = await cacheDirectory(t)
  const seed = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  await put(seed, 'A')
  const { size } = await lstat(join(directory, key('A')))
  const restart = () => new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES, { maxTotalBytes: size })
  const cache = restart()
  const buffered = await hit(cache, 'A')

  let enter!: () => void
  let resume!: () => void
  const entered = new Promise<void>((resolve) => { enter = resolve })
  const paused = new Promise<void>((resolve) => { resume = resolve })
  const committed: Array<Parameters<typeof fs.rename>[1]> = []
  const originalRename = fs.rename
  const rename = t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
    if (args[1] === join(directory, key('B'))) {
      enter()
      await paused
    }
    await originalRename(...args)
    committed.push(args[1])
  })
  syncBuiltinESMExports()
  try {
    const generate = t.mock.fn(async () => cachedAudio('BBBBBBBB'))
    const first = cache.getOrCreate(key('B'), 'WEB', undefined, generate)
    await entered
    const duplicate = cache.getOrCreate(key('B'), 'WEB', undefined, generate)
    const next = put(restart(), 'C')
    resume()

    assert.deepEqual(await Promise.all([first, duplicate, next]), [
      cachedAudio('BBBBBBBB'), cachedAudio('BBBBBBBB'), cachedAudio('CCCCCCCC')
    ])
    assert.equal(generate.mock.callCount(), 1)
    assert.deepEqual(committed, [join(directory, key('B')), join(directory, key('C'))])
    assert.deepEqual(await readdir(directory), [key('C')])
    assert.deepEqual(buffered, cachedAudio('AAAAAAAA'))
  } finally {
    resume()
    rename.mock.restore()
    syncBuiltinESMExports()
  }
})

test('returns generated audio on a failed eviction, cleans its stage, and retries the write', async (t) => {
  const directory = await cacheDirectory(t)
  const seed = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES)
  await put(seed, 'A')
  const { size } = await lstat(join(directory, key('A')))
  const cache = new TtsAudioCache(directory, MAX_TTS_AUDIO_BYTES, { maxTotalBytes: size })
  await hit(cache, 'A')

  const originalUnlink = fs.unlink
  const unlink = t.mock.method(fs, 'unlink', async (...args: Parameters<typeof fs.unlink>) => {
    if (args[0] === join(directory, key('A'))) throw new Error('synthetic eviction failure')
    await originalUnlink(...args)
  })
  syncBuiltinESMExports()
  try {
    assert.deepEqual(await put(cache, 'B', 'uncached'), cachedAudio('uncached'))
    assert.deepEqual(await readdir(directory), [key('A')])
    assert.equal(unlink.mock.calls.filter(({ arguments: [path] }) => path === join(directory, key('A'))).length, 1)
  } finally {
    unlink.mock.restore()
    syncBuiltinESMExports()
  }
  await put(cache, 'B')
  await hit(cache, 'B')
  assert.deepEqual(await readdir(directory), [key('B')])
})
