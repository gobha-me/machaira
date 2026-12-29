import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'
import { describe, it } from 'node:test'
import Database from 'better-sqlite3'
import { buildApp } from '../src/app.ts'
import { openDatabase } from '../src/database.ts'
import { onProviderResponseHeaders, writePartialProviderResponse } from './fixtures/interrupted-stt-response.ts'
import { provisionMemberSession } from './fixtures/member-session.ts'

function cookie(response: { headers: Record<string, string | string[] | undefined> }): string {
  const header = response.headers['set-cookie']
  const value = Array.isArray(header) ? header[0] : header
  assert.ok(value)
  return value.split(';', 1)[0]
}

function wavFixture(durationSeconds = 0.25): Buffer {
  const sampleRate = 16_000
  const samples = Math.ceil(sampleRate * durationSeconds)
  const dataSize = samples * 2
  const output = Buffer.alloc(44 + dataSize)
  output.write('RIFF', 0)
  output.writeUInt32LE(36 + dataSize, 4)
  output.write('WAVEfmt ', 8)
  output.writeUInt32LE(16, 16)
  output.writeUInt16LE(1, 20)
  output.writeUInt16LE(1, 22)
  output.writeUInt32LE(sampleRate, 24)
  output.writeUInt32LE(sampleRate * 2, 28)
  output.writeUInt16LE(2, 32)
  output.writeUInt16LE(16, 34)
  output.write('data', 36)
  output.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples; i += 1) {
    output.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / sampleRate) * 4000), 44 + i * 2)
  }
  return output
}

function multipartRecording(
  provider: 'local' | 'cloud',
  audio = wavFixture(),
  durationMs = 250,
  mimetype = 'audio/wav'
): { boundary: string; body: Buffer } {
  const boundary = `machaira-${randomBytes(8).toString('hex')}`
  const chunks = [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="provider"\r\n\r\n${provider}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="durationMs"\r\n\r\n${durationMs}\r\n`),
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording.wav"\r\n`
      + `Content-Type: ${mimetype}\r\n\r\n`
    ),
    audio,
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ]
  return { boundary, body: Buffer.concat(chunks) }
}

function injectLocalRecording(app: Awaited<ReturnType<typeof buildApp>>, session: string) {
  const recording = multipartRecording('local')
  return app.inject({
    method: 'POST', url: '/api/stt/transcriptions',
    headers: {
      cookie: session,
      'content-type': `multipart/form-data; boundary=${recording.boundary}`
    },
    payload: recording.body
  })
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

const local = {
  provider: 'openai-compatible',
  baseUrl: 'http://127.0.0.1:8000/v1',
  model: 'Systran/faster-whisper-small'
}

const cloud = {
  provider: 'venice',
  baseUrl: 'https://api.venice.ai/api/v1',
  model: 'nvidia/parakeet-tdt-0.6b-v3'
}

describe('STT configuration API', () => {
  it('isolates redacted provider configuration and encrypts keys', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machaira-stt-'))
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
        method: 'PUT', url: '/api/stt/config', headers: { cookie: owner },
        payload: {
          order: ['local', 'browser', 'cloud'],
          local: { ...local, apiKey: 'local-stt-secret' },
          cloud: { ...cloud, apiKey: 'cloud-stt-secret' }
        }
      })
      assert.equal(saved.statusCode, 200)
      assert.deepEqual(saved.json().config, {
        order: ['local', 'browser', 'cloud'],
        local: { ...local, hasApiKey: true },
        cloud: { ...cloud, hasApiKey: true }
      })
      assert.doesNotMatch(saved.body, /local-stt-secret|cloud-stt-secret/)

      const member = await provisionMemberSession(app, owner)
      assert.deepEqual((await app.inject({
        method: 'GET', url: '/api/stt/config', headers: { cookie: member }
      })).json().config, { order: ['browser'], local: null, cloud: null })

      const preserved = await app.inject({
        method: 'PUT', url: '/api/stt/config', headers: { cookie: owner },
        payload: { order: ['cloud'], local: null, cloud: { ...cloud, model: 'openai/whisper-large-v3' } }
      })
      assert.equal(preserved.statusCode, 200)
      assert.equal(preserved.json().config.cloud.hasApiKey, true)

      for (const payload of [
        { order: ['cloud'], local: null, cloud: null },
        { order: ['browser', 'browser'], local: null, cloud: null },
        { order: ['local'], local: { ...local, provider: 'venice' }, cloud: null },
        { order: ['cloud'], local: null, cloud: { ...cloud, clearApiKey: true } }
      ]) {
        assert.equal((await app.inject({
          method: 'PUT', url: '/api/stt/config', headers: { cookie: owner }, payload
        })).statusCode, 400)
        assert.equal((await app.inject({
          method: 'PUT', url: '/api/stt/config', headers: { cookie: member }, payload
        })).statusCode, 403)
      }
    } finally {
      await app.close()
    }
    const bytes = await readFile(filename)
    assert.equal(bytes.includes(Buffer.from('local-stt-secret')), false)
    assert.equal(bytes.includes(Buffer.from('cloud-stt-secret')), false)
    await rm(dir, { recursive: true, force: true })
  })
})

describe('STT staged connection checks', () => {
  for (const tier of ['local', 'cloud'] as const) {
    it(`stages API key clearing for ${tier} without changing the saved endpoint`, async (t) => {
      const dir = await mkdtemp(join(tmpdir(), 'machaira-stt-check-'))
      const app = await buildApp({
        databasePath: join(dir, 'machaira.sqlite'), secretKey: randomBytes(32), logger: false,
        registerFeatureRoutes: false
      })
      t.after(async () => {
        try {
          await app.close()
        } finally {
          await rm(dir, { recursive: true, force: true })
        }
      })

      const apiKey = randomBytes(32).toString('hex')
      const replacementKey = randomBytes(32).toString('hex')
      const knownHeaders = new Map([
        [undefined, 'absent'],
        [`Bearer ${apiKey}`, 'saved'],
        [`Bearer ${replacementKey}`, 'replacement']
      ])
      const authorizations: string[] = []
      const { provider, model } = tier === 'local' ? local : cloud
      const upstream = await listen((request, response) => {
        authorizations.push(knownHeaders.get(request.headers.authorization) ?? 'unexpected')
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ data: [{ id: model }] }))
      })
      t.after(upstream.close)

      const session = cookie(await app.inject({
        method: 'POST', url: '/api/auth/bootstrap',
        payload: { username: 'Owner', password: 'correct horse battery staple' }
      }))
      const headers = { cookie: session }
      const endpoint = { provider, baseUrl: upstream.baseUrl, model }
      const saved = await app.inject({
        method: 'PUT', url: '/api/stt/config', headers,
        payload: { order: [tier], [tier]: { ...endpoint, apiKey } }
      })
      assert.equal(saved.statusCode, 200)

      const check = (staged?: typeof endpoint & { apiKey?: string; clearApiKey?: boolean }) =>
        app.inject({ method: 'POST', url: '/api/stt/check', headers, payload: { tier, endpoint: staged } })

      const cleared = await check({ ...endpoint, clearApiKey: true })
      if (tier === 'local') {
        assert.equal(cleared.statusCode, 200)
        assert.equal(cleared.json().modelAvailable, true)
        assert.deepEqual(authorizations.splice(0), ['absent'])
      } else {
        assert.equal(authorizations.length, 0, 'A cloud check without a key must stop before contacting the provider')
        assert.equal(cleared.statusCode, 400)
        assert.ok(cleared.json().error === 'The cloud STT provider needs an API key', 'Expected the missing API key error')
      }

      const current = await app.inject({ method: 'GET', url: '/api/stt/config', headers })
      assert.equal(current.statusCode, 200)
      assert.ok(!current.body.includes(apiKey), 'The configuration response must redact the saved API key')
      const redacted = { ...endpoint, hasApiKey: true }
      assert.deepEqual(current.json().config, {
        order: [tier],
        local: tier === 'local' ? redacted : null,
        cloud: tier === 'cloud' ? redacted : null
      })
      for (const staged of [undefined, endpoint, { ...endpoint, clearApiKey: false }]) {
        assert.equal((await check(staged)).statusCode, 200)
        assert.deepEqual(authorizations.splice(0), ['saved'])
      }

      assert.equal((await check({ ...endpoint, apiKey: replacementKey })).statusCode, 200)
      assert.deepEqual(authorizations.splice(0), ['replacement'])

      const conflict = await check({ ...endpoint, apiKey: replacementKey, clearApiKey: true })
      assert.equal(conflict.statusCode, 400)
      assert.ok(conflict.json().error === 'Cannot replace and clear the API key together', 'Expected conflicting key input to be rejected')
      assert.equal(authorizations.length, 0)

      const otherUrl = { ...endpoint, baseUrl: `${upstream.baseUrl}/alternate` }
      if (tier === 'local') {
        assert.equal((await check(otherUrl)).statusCode, 200)
        assert.deepEqual(authorizations, ['absent'])
      } else {
        assert.equal((await check(otherUrl)).statusCode, 400)
        assert.equal((await check({ ...endpoint, provider: 'openai-compatible' })).statusCode, 400)
        assert.equal(authorizations.length, 0)
      }
    })
  }
})

describe('STT provider boundary', () => {
  it('checks models and transcribes normalized recorded audio without exposing keys', async () => {
    const requests: { url: string; authorization: string | undefined; body: Buffer }[] = []
    const upstream = await listen(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const body = Buffer.concat(chunks)
      requests.push({
        url: request.url ?? '',
        authorization: request.headers.authorization,
        body
      })
      if (request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ data: [{ id: local.model }] }))
      } else {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ text: 'faith comes by hearing' }))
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
        method: 'PUT', url: '/api/stt/config', headers: { cookie: session },
        payload: {
          order: ['local', 'cloud'],
          local: { ...local, baseUrl: upstream.baseUrl },
          cloud: { ...cloud, baseUrl: upstream.baseUrl, apiKey: 'venice-stt-key' }
        }
      })

      const checked = await app.inject({
        method: 'POST', url: '/api/stt/check', headers: { cookie: session },
        payload: { tier: 'local' }
      })
      assert.equal(checked.statusCode, 200)
      assert.equal(checked.json().modelAvailable, true)

      const transcribed = await injectLocalRecording(app, session)
      assert.equal(transcribed.statusCode, 200, transcribed.body)
      assert.deepEqual(transcribed.json(), { text: 'faith comes by hearing' })
      assert.equal(transcribed.headers['cache-control'], 'no-store')
      assert.equal(requests[0].authorization, undefined)
      assert.equal(requests[1].authorization, undefined)
      assert.match(requests[1].body.toString('latin1'), /Systran\/faster-whisper-small/)
      assert.match(requests[1].body.toString('latin1'), /recording\.wav/)
      assert.ok(requests[1].body.includes(Buffer.from('RIFF')))

      const cloudRecording = multipartRecording('cloud')
      const cloudResult = await app.inject({
        method: 'POST', url: '/api/stt/transcriptions',
        headers: {
          cookie: session,
          'content-type': `multipart/form-data; boundary=${cloudRecording.boundary}`
        },
        payload: cloudRecording.body
      })
      assert.equal(cloudResult.statusCode, 200)
      assert.equal(requests[2].authorization, 'Bearer venice-stt-key')
      assert.match(requests[2].body.toString('latin1'), /nvidia\/parakeet-tdt-0\.6b-v3/)
    } finally {
      await app.close()
      await upstream.close()
    }
  })

  it('redacts provider HTTP error bodies from check and transcription responses', async (t) => {
    const marker = 'fixture-stt-provider-diagnostic'
    const upstream = await listen((request, response) => {
      request.resume()
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: marker }))
    })
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    const diagnostics: unknown[] = []
    t.mock.method(app.log, 'warn', (value: unknown) => { diagnostics.push(value) })
    await app.ready()
    try {
      const session = cookie(await app.inject({
        method: 'POST', url: '/api/auth/bootstrap',
        payload: { username: 'Owner', password: 'correct horse battery staple' }
      }))
      const saved = await app.inject({
        method: 'PUT', url: '/api/stt/config', headers: { cookie: session },
        payload: { order: ['local'], local: { ...local, baseUrl: upstream.baseUrl }, cloud: null }
      })
      assert.equal(saved.statusCode, 200)
      for (const operation of ['check', 'transcription'] as const) {
        const previousLogs = diagnostics.length
        const failed = operation === 'check'
          ? await app.inject({ method: 'POST', url: '/api/stt/check', headers: { cookie: session }, payload: { tier: 'local' } })
          : await injectLocalRecording(app, session)
        assert.equal(failed.statusCode, 502)
        assert.deepEqual(failed.json(), {
          error: 'The STT provider rejected the request. Check the provider settings and try again. (HTTP 400)',
          providerStatus: 400
        })
        assert.doesNotMatch(failed.body, new RegExp(marker))
        assert.match(JSON.stringify(diagnostics.slice(previousLogs)), new RegExp(marker), 'diagnostic is server-only')
      }
    } finally {
      await app.close()
      await upstream.close()
    }
  })

  for (const status of [200, 400]) {
    for (const operation of ['check', 'transcription'] as const) {
      it(`returns 502 for ${operation} when the upstream HTTP ${status} body is interrupted`, { timeout: 10_000 }, async (t) => {
        const app = await buildApp({
          databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
        })
        let partialResponse: ServerResponse | undefined
        let interrupted = false
        const upstream = await listen(async (request, response) => {
          await finished(request.resume())
          if (interrupted) {
            response.writeHead(200, { 'content-type': 'application/json' })
            response.end(JSON.stringify({ text: 'complete transcript' }))
            return
          }

          partialResponse = response
          const partialBody = status === 200
            ? (operation === 'check' ? '{"data":[' : '{"text":"partial transcript"')
            : '{"error":{"message":"partial provider error"'
          writePartialProviderResponse(response, status, partialBody)
        })
        const stopObserving = onProviderResponseHeaders(upstream.baseUrl, () => {
          if (!partialResponse) return
          interrupted = true
          partialResponse.destroy()
        })
        t.after(async () => {
          stopObserving()
          partialResponse?.destroy()
          await app.close()
          await upstream.close()
        })

        await app.ready()
        const session = cookie(await app.inject({
          method: 'POST', url: '/api/auth/bootstrap',
          payload: { username: 'Owner', password: 'correct horse battery staple' }
        }))
        const saved = await app.inject({
          method: 'PUT', url: '/api/stt/config', headers: { cookie: session },
          payload: { order: ['local'], local: { ...local, baseUrl: upstream.baseUrl }, cloud: null }
        })
        assert.equal(saved.statusCode, 200, saved.body)

        const failed = operation === 'check'
          ? await app.inject({
            method: 'POST', url: '/api/stt/check', headers: { cookie: session }, payload: { tier: 'local' }
          })
          : await injectLocalRecording(app, session)
        assert.equal(interrupted, true, 'The provider socket was closed after fetch received the headers')
        assert.equal(failed.statusCode, 502, failed.body)
        const payload = failed.json<{ error: string }>()
        assert.deepEqual(Object.keys(payload), ['error'])
        assert.match(payload.error, /^Could not reach STT provider:/)
        assert.doesNotMatch(failed.body, /partial transcript|partial provider error/)

        if (operation === 'transcription') {
          const recovered = await injectLocalRecording(app, session)
          assert.equal(recovered.statusCode, 200, recovered.body)
          assert.deepEqual(recovered.json(), { text: 'complete transcript' })
        }
      })
    }
  }

  it('rejects invalid formats, declared duration, and decoded recordings over one minute', async () => {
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
        method: 'PUT', url: '/api/stt/config', headers: { cookie: session },
        payload: { order: ['local'], local, cloud: null }
      })
      for (const recording of [
        multipartRecording('local', wavFixture(), 61_000),
        multipartRecording('local', wavFixture(), 250, 'application/octet-stream'),
        multipartRecording('local', wavFixture(60.1), 60_000)
      ]) {
        const response = await app.inject({
          method: 'POST', url: '/api/stt/transcriptions',
          headers: {
            cookie: session,
            'content-type': `multipart/form-data; boundary=${recording.boundary}`
          },
          payload: recording.body
        })
        assert.equal(response.statusCode, 400)
      }
    } finally {
      await app.close()
    }
  })

  it('allows only one active transcription per user and local provider', async () => {
    let signalStarted!: () => void
    let releaseUpstream!: () => void
    const started = new Promise<void>((resolve) => { signalStarted = resolve })
    const release = new Promise<void>((resolve) => { releaseUpstream = resolve })
    const upstream = await listen(async (request, response) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Drain the stream to exercise completion and failure paths.
      for await (const _chunk of request) {
        // Drain the multipart request before holding the provider response.
      }
      signalStarted()
      await release
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ text: 'first recording' }))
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
        method: 'PUT', url: '/api/stt/config', headers: { cookie: session },
        payload: {
          order: ['local'],
          local: { ...local, baseUrl: upstream.baseUrl },
          cloud: null
        }
      })
      const first = injectLocalRecording(app, session)
      await started
      const busy = await injectLocalRecording(app, session)
      assert.equal(busy.statusCode, 429)
      assert.equal(busy.headers['retry-after'], '2')
      releaseUpstream()
      const completed = await first
      assert.equal(completed.statusCode, 200)
      assert.deepEqual(completed.json(), { text: 'first recording' })
    } finally {
      releaseUpstream()
      await app.close()
      await upstream.close()
    }
  })
})

describe('STT schema migration', () => {
  it('upgrades schema v6 and cascades STT metadata with its user', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machaira-stt-migration-'))
    const filename = join(dir, 'machaira.sqlite')
    const old = new Database(filename)
    old.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      INSERT INTO schema_migrations VALUES (6, 1);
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
      CREATE TABLE tts_configs (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        provider_order_json TEXT NOT NULL,
        local_provider TEXT CHECK (local_provider IN ('openai-compatible')),
        local_base_url TEXT, local_model TEXT, local_voice TEXT,
        cloud_provider TEXT CHECK (cloud_provider IN ('openai-compatible', 'venice')),
        cloud_base_url TEXT, cloud_model TEXT, cloud_voice TEXT,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO users VALUES ('user-1', 'Owner', 'owner', 'hash', 'admin', NULL, 1);
    `)
    old.close()
    const db = openDatabase(filename)
    try {
      const version = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number }
      assert.equal(version.version, 21)
      db.prepare(`
        INSERT INTO stt_configs (user_id, provider_order_json, updated_at)
        VALUES ('user-1', '["browser"]', 1)
      `).run()
      db.prepare("DELETE FROM users WHERE id = 'user-1'").run()
      const count = db.prepare('SELECT COUNT(*) AS count FROM stt_configs').get() as { count: number }
      assert.equal(count.count, 0)
    } finally {
      db.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
