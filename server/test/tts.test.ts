import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import Database from 'better-sqlite3'
import NodeSwordInterface from 'node-sword-interface'
import { buildApp } from '../src/app.ts'
import { openDatabase } from '../src/database.ts'
import { provisionMemberSession } from './fixtures/member-session.ts'
import { TtsAudioCache } from '../src/tts-cache.ts'

function cookie(response: { headers: Record<string, string | string[] | undefined> }): string {
  const header = response.headers['set-cookie']
  const value = Array.isArray(header) ? header[0] : header
  assert.ok(value)
  return value.split(';', 1)[0]
}

async function listen(handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>) {
  const server = createServer((request, response) => {
    void Promise.resolve(handler(request, response)).catch((error: Error) => response.destroy(error))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

async function requestBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = ''
  for await (const chunk of request) raw += chunk
  return JSON.parse(raw) as Record<string, unknown>
}

const local = {
  provider: 'openai-compatible',
  baseUrl: 'http://127.0.0.1:8880/v1',
  model: 'kokoro',
  voice: 'af_heart'
}

const cloud = {
  provider: 'venice',
  baseUrl: 'https://api.venice.ai/api/v1',
  model: 'tts-kokoro',
  voice: 'af_sky'
}

describe('TTS configuration API', () => {
  it('isolates redacted provider configuration and encrypts keys', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machaira-tts-'))
    const filename = join(dir, 'machaira.sqlite')
    const app = await buildApp({
      databasePath: filename, secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    await app.ready()
    try {
      const owner = cookie(await app.inject({
        method: 'POST', url: '/api/auth/bootstrap',
        payload: { username: 'Owner', password: 'correct horse battery staple' }
      }))
      const saved = await app.inject({
        method: 'PUT', url: '/api/tts/config', headers: { cookie: owner },
        payload: {
          order: ['local', 'browser', 'cloud'],
          local: { ...local, apiKey: 'local-secret' },
          cloud: { ...cloud, apiKey: 'cloud-secret' }
        }
      })
      assert.equal(saved.statusCode, 200)
      assert.deepEqual(saved.json().config, {
        order: ['local', 'browser', 'cloud'],
        local: { ...local, hasApiKey: true },
        cloud: { ...cloud, hasApiKey: true },
        remoteAudioCacheSize: 4
      })
      assert.doesNotMatch(saved.body, /local-secret|cloud-secret/)

      const member = await provisionMemberSession(app, owner)
      assert.deepEqual((await app.inject({
        method: 'GET', url: '/api/tts/config', headers: { cookie: member }
      })).json().config, {
        order: ['browser'], local: null, cloud: null, remoteAudioCacheSize: 4
      })

      const resized = await app.inject({
        method: 'PUT', url: '/api/tts/config', headers: { cookie: member },
        payload: { order: ['browser'], remoteAudioCacheSize: 6 }
      })
      assert.equal(resized.statusCode, 200)
      assert.equal(resized.json().config.remoteAudioCacheSize, 6)
      const legacySave = await app.inject({
        method: 'PUT', url: '/api/tts/config', headers: { cookie: member },
        payload: { order: ['browser'] }
      })
      assert.equal(legacySave.statusCode, 200)
      assert.equal(legacySave.json().config.remoteAudioCacheSize, 6)

      const preserved = await app.inject({
        method: 'PUT', url: '/api/tts/config', headers: { cookie: owner },
        payload: { order: ['cloud'], local: null, cloud: { ...cloud, model: 'tts-other' } }
      })
      assert.equal(preserved.statusCode, 200)
      assert.equal(preserved.json().config.cloud.hasApiKey, true)
      assert.equal(preserved.json().config.local, null)

      const changedCloudIdentity = await app.inject({
        method: 'PUT', url: '/api/tts/config', headers: { cookie: owner },
        payload: {
          order: ['cloud'], local: null,
          cloud: { ...cloud, baseUrl: 'https://api.openai.com/v1' }
        }
      })
      assert.equal(changedCloudIdentity.statusCode, 400)

      for (const payload of [
        { order: ['cloud'], local: null, cloud: null },
        { order: ['browser', 'browser'], local: null, cloud: null },
        { order: ['local'], local: { ...local, provider: 'venice' }, cloud: null },
        { order: ['cloud'], local: null, cloud: { ...cloud, clearApiKey: true } },
        { order: ['browser'], local: null, cloud: null, remoteAudioCacheSize: 2 },
        { order: ['browser'], local: null, cloud: null, remoteAudioCacheSize: 9 },
        { order: ['browser'], local: null, cloud: null, remoteAudioCacheSize: 4.5 }
      ]) {
        assert.equal((await app.inject({
          method: 'PUT', url: '/api/tts/config', headers: { cookie: owner }, payload
        })).statusCode, 400)
        assert.equal((await app.inject({
          method: 'PUT', url: '/api/tts/config', headers: { cookie: member }, payload
        })).statusCode, 403)
      }
    } finally {
      await app.close()
    }
    const bytes = await readFile(filename)
    assert.equal(bytes.includes(Buffer.from('local-secret')), false)
    assert.equal(bytes.includes(Buffer.from('cloud-secret')), false)
    await rm(dir, { recursive: true, force: true })
  })
})

describe('TTS speech proxy', () => {
  it('uses a configurable disk cache for installed translations across app restarts while keeping speech session-only', async (t) => {
    const lookup = t.mock.method(NodeSwordInterface.prototype, 'getLocalModule', (name: string) =>
      name === 'WEB' || name === 'KJV' ? { name, type: 'Biblical Texts' } : undefined)
    t.mock.method(NodeSwordInterface.prototype, 'getBookList', () => ['Gen'])
    t.mock.method(NodeSwordInterface.prototype, 'getBookChapterCount', () => 1)
    t.mock.method(NodeSwordInterface.prototype, 'getChapterText', (moduleCode: string) => [
      { moduleCode, bibleBookShortTitle: 'Gen', chapter: 1, verseNr: 1, content: 'Synthetic   verse' }
    ])
    const dir = await mkdtemp(join(tmpdir(), 'machaira-tts-app-cache-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const calls: Record<string, unknown>[] = []
    t.mock.method(globalThis, 'fetch', async (_url: URL, request: RequestInit) => {
      calls.push(JSON.parse(String(request.body)) as Record<string, unknown>)
      return new Response('fake-mp3', { headers: { 'content-type': 'audio/mpeg' } })
    })

    const secretKey = randomBytes(32)
    const open = (withCache = true) => buildApp({
      databasePath: join(dir, 'machaira.sqlite'), secretKey, logger: false, registerFeatureRoutes: false,
      ttsAudioCache: new TtsAudioCache(join(dir, 'audio-cache'), 1024),
      ttsCache: { enabled: withCache, maxBytes: 1024 },
      deploymentProviders: { tts: {
        source: 'external', engine: 'kokoro', baseUrl: local.baseUrl,
        model: 'kokoro', voice: 'af_heart'
      } }
    })
    const verseRef = { module: 'WEB', book: 'Gen', chapter: 1, verse: 1, chunk: 0 }
    const payload = { provider: 'local', text: 'Synthetic\tverse', verseRef }
    const url = '/api/tts/speech'
    const first = await open()
    let owner: string
    let reader: string
    try {
      assert.equal((await first.inject({ method: 'POST', url, payload })).statusCode, 401)
      assert.equal(calls.length, 0)
      assert.equal(lookup.mock.callCount(), 0)
      owner = cookie(await first.inject({
        method: 'POST', url: '/api/auth/bootstrap',
        payload: { username: 'Owner', password: 'correct horse battery staple' }
      }))
      reader = await provisionMemberSession(first, owner)
      const response = await first.inject({ method: 'POST', url, headers: { cookie: reader }, payload })
      assert.equal(response.statusCode, 200)
      assert.equal(response.body, 'fake-mp3')
      assert.equal(response.headers['cache-control'], 'no-store')
      assert.equal(calls.length, 1)
      assert.equal(calls[0]?.input, 'Synthetic verse')
      assert.equal(calls[0]?.verseRef, undefined)
    } finally {
      await first.close()
    }
    const second = await open()
    try {
      const response = await second.inject({
        method: 'POST', url, headers: { cookie: reader }, payload: { ...payload, verseRef: { ...verseRef, module: 'KJV' } }
      })
      assert.equal(response.statusCode, 200)
      assert.equal(response.body, 'fake-mp3')
      assert.equal(response.headers['cache-control'], 'no-store')
      assert.equal(calls.length, 1, 'the restarted app should serve the cached audio')
      assert.deepEqual(lookup.mock.calls.map(call => call.arguments), [['WEB'], ['KJV']])

      const savedLocal = local
      async function saveOwnerProvider(settings: typeof savedLocal & { apiKey?: string }) {
        const saved = await second.inject({
          method: 'PUT', url: '/api/tts/config', headers: { cookie: owner },
          payload: { order: ['local'], local: settings }
        })
        assert.equal(saved.statusCode, 200, saved.body)
      }
      async function playAsOwner() {
        const speech = await second.inject({ method: 'POST', url, headers: { cookie: owner }, payload })
        assert.equal(speech.statusCode, 200, speech.body)
        assert.equal(speech.body, 'fake-mp3')
      }

      await saveOwnerProvider(savedLocal)
      await playAsOwner()
      assert.equal(calls.length, 1, 'the saved keyless deployment config shares the existing audio')

      await saveOwnerProvider({ ...savedLocal, apiKey: 'local-test-key' })
      await playAsOwner()
      assert.equal(calls.length, 2, 'credentials isolate a saved deployment config')
      await playAsOwner()
      assert.equal(calls.length, 2, 'the owner can reuse the private entry')

      await saveOwnerProvider({ ...savedLocal, model: 'another-model' })
      await playAsOwner()
      assert.equal(calls.length, 3, 'a different saved model generates its own audio')
      assert.equal(calls[2]?.model, 'another-model')

      const usage = () => second.inject({ method: 'GET', url: '/api/tts/cache', headers: { cookie: owner } })
      const before = (await usage()).json()
      for (const legacy of [
        { provider: 'local', text: 'Synthetic verse' },
        { provider: 'local', text: 'Synthetic verse', module: 'WEB' }
      ]) {
        const speech = await second.inject({ method: 'POST', url, headers: { cookie: reader }, payload: legacy })
        assert.equal(speech.statusCode, 200, speech.body)
        assert.equal(speech.body, 'fake-mp3')
      }
      assert.equal(calls.length, 5, 'legacy playback and previews synthesize without using the deployment cache')
      assert.deepEqual((await usage()).json(), before)
    } finally {
      await second.close()
    }

    const lookups = lookup.mock.callCount()
    const uncached = await open(false)
    try {
      const response = await uncached.inject({ method: 'POST', url, headers: { cookie: reader }, payload })
      assert.equal(response.statusCode, 200, response.body)
      assert.equal(response.body, 'fake-mp3')
      assert.equal(calls.length, 6, 'playback without a cache synthesizes even when an entry exists')
      assert.equal(lookup.mock.callCount(), lookups)
    } finally {
      await uncached.close()
    }
  })

  it('uses the deployment default and keeps approved voice, priority and word tap preferences per account', async () => {
    const voices: unknown[] = []
    const upstream = await listen(async (request, response) => {
      voices.push((await requestBody(request)).voice)
      response.writeHead(200, { 'content-type': 'audio/mpeg' }).end('fake-mp3')
    })
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false,
      deploymentProviders: { tts: {
        source: 'external', engine: 'kokoro', baseUrl: upstream.baseUrl,
        model: 'kokoro', voice: 'af_heart', approvedVoices: ['af_sky']
      } }
    })
    try {
      const owner = cookie(await app.inject({
        method: 'POST', url: '/api/auth/bootstrap',
        payload: { username: 'Owner', password: 'correct horse battery staple' }
      }))
      const reader = await provisionMemberSession(app, owner)
      const other = await provisionMemberSession(app, owner, 'OtherReader')
      const configUrl = '/api/tts/config'
      const preferencesUrl = '/api/me/preferences'
      const get = (url: string, session: string) => app.inject({ url, headers: { cookie: session } })
      const put = (url: string, session: string, payload: object) =>
        app.inject({ method: 'PUT', url, headers: { cookie: session }, payload })
      const speak = () => app.inject({
        method: 'POST', url: '/api/tts/speech', headers: { cookie: reader },
        payload: { provider: 'local', text: 'In the beginning' }
      })
      const initial = await get(configUrl, reader)
      const { localProviderVersion, ...initialConfig } = initial.json().config
      assert.match(localProviderVersion, /^[A-Za-z0-9_-]{43}$/)
      assert.deepEqual(initialConfig, {
        order: ['local', 'browser'], enabledProviders: ['browser', 'local'],
        local: null, cloud: null, remoteAudioCacheSize: 4,
        voices: { approved: ['af_heart', 'af_sky'], default: 'af_heart', selected: null }
      })
      assert.doesNotMatch(initial.body, /baseUrl|model|hasApiKey/)
      assert.equal((await speak()).statusCode, 200)
      assert.equal((await put(configUrl, reader, { order: ['cloud'] })).statusCode, 400)
      assert.equal((await put(configUrl, reader, { order: ['local'], voice: 'am_adam', localProviderVersion })).statusCode, 400)
      assert.equal((await get('/api/providers/deployment', reader)).statusCode, 403)
      assert.equal((await app.inject({
        method: 'POST', url: '/api/providers/discover', headers: { cookie: reader },
        payload: { target: 'tts-local', provider: 'openai-compatible', baseUrl: upstream.baseUrl }
      })).statusCode, 403)

      const order = ['browser', 'local']
      assert.equal((await put(configUrl, reader, { order, voice: 'af_sky', remoteAudioCacheSize: 6, localProviderVersion })).statusCode, 200)
      assert.equal((await put(preferencesUrl, reader, { preferences: { tapWordForTools: false }, updated_at: 10 })).statusCode, 200)
      assert.equal((await put(preferencesUrl, reader, { preferences: { theme: 'ink' }, updated_at: 11 })).statusCode, 200)
      assert.deepEqual((await get(preferencesUrl, reader)).json(), {
        preferences: { theme: 'ink', tapWordForTools: false }, updated_at: 11
      })
      assert.equal((await get(preferencesUrl, other)).body, 'null')
      const { localProviderVersion: otherVersion, ...otherConfig } = (await get(configUrl, other)).json().config
      assert.notEqual(otherVersion, localProviderVersion)
      assert.deepEqual(otherConfig, initialConfig)
      const personal = (await get(configUrl, reader)).json().config
      assert.deepEqual(personal.order, order)
      assert.equal(personal.remoteAudioCacheSize, 6)
      assert.equal(personal.voices.selected, 'af_sky')
      assert.equal((await speak()).statusCode, 200)
      assert.equal((await put(configUrl, reader, { order, voice: null, localProviderVersion })).statusCode, 200)
      assert.equal((await speak()).statusCode, 200)
      assert.deepEqual(voices, ['af_heart', 'af_sky', 'af_heart'])
    } finally {
      await app.close()
      await upstream.close()
    }
  })

  it('normalizes local and cloud requests without exposing credentials', async () => {
    const requests: { headers: IncomingMessage['headers']; body: Record<string, unknown> }[] = []
    const upstream = await listen(async (request, response) => {
      requests.push({ headers: request.headers, body: await requestBody(request) })
      response.writeHead(200, { 'content-type': 'audio/mpeg' })
      response.end(Buffer.from('fake-mp3'))
    })
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    await app.ready()
    try {
      const session = cookie(await app.inject({
        method: 'POST', url: '/api/auth/bootstrap',
        payload: { username: 'Owner', password: 'correct horse battery staple' }
      }))
      await app.inject({
        method: 'PUT', url: '/api/tts/config', headers: { cookie: session },
        payload: {
          order: ['local', 'cloud'],
          local: { ...local, baseUrl: upstream.baseUrl },
          cloud: { ...cloud, baseUrl: upstream.baseUrl, apiKey: 'venice-key' }
        }
      })

      const localSpeech = await app.inject({
        method: 'POST', url: '/api/tts/speech', headers: { cookie: session },
        payload: { provider: 'local', text: 'In the beginning' }
      })
      assert.equal(localSpeech.statusCode, 200)
      assert.equal(localSpeech.headers['content-type'], 'audio/mpeg')
      assert.equal(localSpeech.rawPayload.toString(), 'fake-mp3')
      assert.equal(requests[0].headers.authorization, undefined)
      assert.deepEqual(requests[0].body, {
        model: 'kokoro', voice: 'af_heart', input: 'In the beginning',
        response_format: 'mp3', speed: 1
      })

      const cloudSpeech = await app.inject({
        method: 'POST', url: '/api/tts/speech', headers: { cookie: session },
        payload: { provider: 'cloud', text: 'The Word was with God' }
      })
      assert.equal(cloudSpeech.statusCode, 200)
      assert.equal(requests[1].headers.authorization, 'Bearer venice-key')
      assert.equal(requests[1].body.model, 'tts-kokoro')

      await app.inject({
        method: 'PUT', url: '/api/tts/config', headers: { cookie: session },
        payload: {
          order: ['browser'], local: { ...local, baseUrl: upstream.baseUrl },
          cloud: { ...cloud, baseUrl: upstream.baseUrl }
        }
      })
      assert.equal((await app.inject({
        method: 'POST', url: '/api/tts/speech', headers: { cookie: session },
        payload: { provider: 'cloud', text: 'must not leave' }
      })).statusCode, 400)
      assert.equal(requests.length, 2)
    } finally {
      await app.close()
      await upstream.close()
    }
  })

  it('rejects provider errors, non-audio responses, and oversized audio', async () => {
    let mode: 'error' | 'json' | 'large' = 'error'
    const upstream = await listen((_request, response) => {
      if (mode === 'error') {
        response.writeHead(429, { 'content-type': 'application/json' })
        response.end('{"error":"slow down"}')
      } else if (mode === 'json') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end('{}')
      } else {
        response.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': `${11 * 1024 * 1024}` })
        response.end('too-large')
      }
    })
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    await app.ready()
    try {
      const session = cookie(await app.inject({
        method: 'POST', url: '/api/auth/bootstrap',
        payload: { username: 'Owner', password: 'correct horse battery staple' }
      }))
      await app.inject({
        method: 'PUT', url: '/api/tts/config', headers: { cookie: session },
        payload: { order: ['local'], local: { ...local, baseUrl: upstream.baseUrl }, cloud: null }
      })
      for (const expected of [/429/, /did not return audio/, /oversized audio/]) {
        const response = await app.inject({
          method: 'POST', url: '/api/tts/speech', headers: { cookie: session },
          payload: { provider: 'local', text: 'test' }
        })
        assert.equal(response.statusCode, 502)
        assert.match(response.json().error, expected)
        assert.doesNotMatch(response.body, /slow down/)
        mode = mode === 'error' ? 'json' : 'large'
      }
    } finally {
      await app.close()
      await upstream.close()
    }
  })
})

describe('TTS schema migration', () => {
  it('upgrades schema v5 and cascades TTS metadata with its user', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machaira-tts-migration-'))
    const filename = join(dir, 'machaira.sqlite')
    const old = new Database(filename)
    old.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      INSERT INTO schema_migrations VALUES (5, 1);
      CREATE TABLE users (
        id TEXT PRIMARY KEY, username TEXT NOT NULL, username_normalized TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL, role TEXT NOT NULL, disabled_at INTEGER, created_at INTEGER NOT NULL
      );
      CREATE TABLE semantic_index_runs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider_signature TEXT NOT NULL,
        module_signature TEXT NOT NULL,
        dimension INTEGER,
        status TEXT NOT NULL CHECK (status IN ('building', 'ready', 'failed')),
        chunk_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        completed_at INTEGER,
        error TEXT
      );
      INSERT INTO users VALUES ('user-1', 'Owner', 'owner', 'hash', 'admin', NULL, 1);
    `)
    old.close()
    const db = openDatabase(filename)
    try {
      const version = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number }
      assert.equal(version.version, 21)
      const columns = db.prepare('PRAGMA table_info(tts_configs)').all() as Array<{
        name: string; dflt_value: string | null
      }>
      assert.deepEqual(
        columns.find((column) => column.name === 'remote_audio_cache_size')?.dflt_value,
        '4'
      )
      db.prepare(`
        INSERT INTO tts_configs (user_id, provider_order_json, updated_at)
        VALUES ('user-1', '["browser"]', 1)
      `).run()
      assert.equal((db.prepare(`
        SELECT remote_audio_cache_size AS size FROM tts_configs WHERE user_id = 'user-1'
      `).get() as { size: number }).size, 4)
      db.prepare("DELETE FROM users WHERE id = 'user-1'").run()
      const count = db.prepare('SELECT COUNT(*) AS count FROM tts_configs').get() as { count: number }
      assert.equal(count.count, 0)
    } finally {
      db.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
