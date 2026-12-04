import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { describe, it, type TestContext } from 'node:test'
import { openDatabase } from '../src/database.ts'
import { SecretStore } from '../src/secrets.ts'
import { SttProviderError, SttService } from '../src/stt.ts'
import { onProviderResponseHeaders, writePartialProviderResponse } from './fixtures/interrupted-stt-response.ts'

const userId = 'stt-test-user'
const model = 'test-whisper'
const recording = Buffer.from('normalized test recording')
const transcript = 'complete transcript'

async function serviceWithInterruptedResponse(
  t: TestContext,
  status: number,
  interrupt: (response: ServerResponse) => void
) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  db.prepare(`
    INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
    VALUES (?, 'STT test user', 'stt test user', 'unused', 'member', 1)
  `).run(userId)
  const stt = new SttService(db, new SecretStore(db, randomBytes(32)))

  let firstRequest = true
  const upstream = createServer((request, response) => {
    request.once('end', () => {
      const check = request.method === 'GET' && request.url === '/v1/models'
      const transcribe = request.method === 'POST' && request.url === '/v1/audio/transcriptions'
      if (!check && !transcribe) {
        response.writeHead(404).end()
        return
      }

      if (firstRequest) {
        firstRequest = false
        const partial = status === 200
          ? (check ? '{"data":[{"id":"test-whisper' : '{"text":"partial transcript')
          : '{"error":"partial provider error'
        t.after(onProviderResponseHeaders(baseUrl, () => interrupt(response)))
        writePartialProviderResponse(response, status, partial)
        return
      }

      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(check ? { data: [{ id: model }] } : { text: transcript }))
    })
    request.resume()
  })
  t.after(async () => {
    const closed = new Promise<void>((resolve, reject) => {
      upstream.close((error) => error ? reject(error) : resolve())
    })
    upstream.closeAllConnections()
    await closed
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const address = upstream.address()
  assert.ok(address && typeof address === 'object')
  const baseUrl = `http://127.0.0.1:${address.port}/v1`
  stt.save(userId, {
    order: ['local'],
    local: { provider: 'openai-compatible', baseUrl, model }
  })

  return {
    check: (signal?: AbortSignal) => stt.check(userId, { tier: 'local' }, signal),
    transcribe: (signal?: AbortSignal) => stt.transcribe(userId, 'local', recording, signal)
  }
}

describe('STT service provider response interruptions', () => {
  const operations = [
    {
      operation: 'check',
      timeoutMs: 10_000,
      cancellationMessage: 'STT connection check timed out or was cancelled',
      recovered: { ok: true, modelAvailable: true, message: 'Provider is reachable' }
    },
    {
      operation: 'transcribe',
      timeoutMs: 300_000,
      cancellationMessage: 'STT request timed out or was cancelled',
      recovered: transcript
    }
  ] as const

  for (const { operation, timeoutMs, cancellationMessage, recovered } of operations) {
    for (const status of [200, 503]) {
      it(`${operation} maps a disconnected HTTP ${status} response to a provider error`, { timeout: 5_000 }, async (t) => {
        const service = await serviceWithInterruptedResponse(t, status, (response) => response.destroy())
        await assert.rejects(service[operation](), {
          constructor: SttProviderError,
          message: /^Could not reach STT provider: /
        })
        assert.deepEqual(await service[operation](), recovered)
      })
    }

    it(`${operation} classifies caller cancellation during a success body read`, { timeout: 5_000 }, async (t) => {
      const caller = new AbortController()
      const service = await serviceWithInterruptedResponse(t, 200, () => caller.abort())
      await assert.rejects(service[operation](caller.signal), {
        constructor: SttProviderError,
        message: cancellationMessage
      })
      assert.deepEqual(await service[operation](), recovered)
    })

    it(`${operation} classifies a provider timeout during a rejection body read`, { timeout: 5_000 }, async (t) => {
      const timeout = new AbortController()
      const service = await serviceWithInterruptedResponse(t, 503, () => {
        timeout.abort(new DOMException('Provider deadline exceeded', 'TimeoutError'))
      })
      const originalTimeout = AbortSignal.timeout
      const requestedTimeouts: number[] = []
      const timeoutMock = t.mock.method(AbortSignal, 'timeout', (milliseconds: number) => {
        if (milliseconds !== timeoutMs) return originalTimeout(milliseconds)
        requestedTimeouts.push(milliseconds)
        return timeout.signal
      })
      await assert.rejects(service[operation](), {
        constructor: SttProviderError,
        message: cancellationMessage
      })
      assert.deepEqual(requestedTimeouts, [timeoutMs])
      timeoutMock.mock.restore()
      assert.deepEqual(await service[operation](), recovered)
    })
  }
})
