import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import Database from 'better-sqlite3'
import { buildApp } from '../src/app.ts'
import type { ChatConversation } from '../src/chat.ts'
import { openDatabase } from '../src/database.ts'
import { anthropicMessageStop, anthropicTextDelta, listen } from './fixtures/provider-stream.ts'
import { provisionMemberSession } from './fixtures/member-session.ts'

function cookie(response: { headers: Record<string, string | string[] | undefined> }): string {
  const header = response.headers['set-cookie']
  const value = Array.isArray(header) ? header[0] : header
  assert.ok(value)
  return value.split(';', 1)[0]
}

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = ''
  for await (const chunk of request) raw += chunk
  return JSON.parse(raw) as Record<string, unknown>
}

const chatPayload = {
  content: 'What does this mean?',
  passage: { reference: 'John 1:1', module: 'WEB', content: '1. In the beginning was the Word.' },
  preferences: { alwaysCite: true, drawApocrypha: false }
}

describe('AI provider API', () => {
  it('accepts empty JSON only on conversation creation and rejects malformed bodies without creating rows', async () => {
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    await app.ready()
    try {
      const session = cookie(await app.inject({
        method: 'POST', url: '/api/auth/bootstrap',
        payload: { username: 'Owner', password: 'correct horse battery staple' }
      }))
      const headers = { cookie: session, 'content-type': 'application/json' }
      assert.equal((await app.inject({
        method: 'POST', url: '/api/ai/conversations',
        headers: { 'content-type': 'application/json' }, payload: ''
      })).statusCode, 401)

      for (const payload of ['{', ' ', '{"__proto__":{"admin":true}}', '{"constructor":{"prototype":{"admin":true}}}']) {
        const rejected = await app.inject({
          method: 'POST', url: '/api/ai/conversations', headers, payload
        })
        assert.equal(rejected.statusCode, 400)
        assert.equal(rejected.json().code, 'FST_ERR_CTP_INVALID_JSON_BODY')
      }
      assert.equal((await app.inject({
        method: 'POST', url: '/api/ai/conversations', headers, payload: ' '.repeat(1024 * 1024 + 1)
      })).statusCode, 413)
      assert.deepEqual((await app.inject({
        method: 'GET', url: '/api/ai/conversations', headers: { cookie: session }
      })).json().conversations, [])

      for (const contentType of ['application/json', 'application/json; charset=utf-8']) {
        const created = await app.inject({
          method: 'POST', url: '/api/ai/conversations',
          headers: { ...headers, 'content-type': contentType }, payload: ''
        })
        assert.equal(created.statusCode, 201)
        const conversation = created.json().conversation
        assert.ok(conversation.id)
        assert.deepEqual(conversation.messages, [])
        const saved = await app.inject({
          method: 'GET', url: `/api/ai/conversations/${conversation.id}`, headers: { cookie: session }
        })
        assert.equal(saved.statusCode, 200)
        assert.deepEqual(saved.json().conversation, conversation)

        const emptyMessage = await app.inject({
          method: 'POST', url: `/api/ai/conversations/${conversation.id}/messages`, headers, payload: ''
        })
        assert.equal(emptyMessage.statusCode, 400)
        assert.equal(emptyMessage.json().code, 'FST_ERR_CTP_EMPTY_JSON_BODY')
      }
      const emptyProvider = await app.inject({
        method: 'PUT', url: '/api/ai/provider', headers, payload: ''
      })
      assert.equal(emptyProvider.statusCode, 400)
      assert.equal(emptyProvider.json().code, 'FST_ERR_CTP_EMPTY_JSON_BODY')
    } finally {
      await app.close()
    }
  })

  it('isolates redacted configuration per user and never stores the key as plaintext', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machaira-ai-'))
    const filename = join(dir, 'machaira.sqlite')
    const app = await buildApp({
      databasePath: filename,
      secretKey: randomBytes(32),
      logger: false,
      registerFeatureRoutes: false
    })
    await app.ready()
    try {
      const bootstrap = await app.inject({
        method: 'POST', url: '/api/auth/bootstrap',
        payload: { username: 'Owner', password: 'correct horse battery staple' }
      })
      const ownerCookie = cookie(bootstrap)
      const saved = await app.inject({
        method: 'PUT', url: '/api/ai/provider', headers: { cookie: ownerCookie },
        payload: {
          kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1/',
          model: 'gpt-example', apiKey: 'secret-provider-token'
        }
      })
      assert.equal(saved.statusCode, 200)
      assert.deepEqual(saved.json().provider, {
        kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-example', hasApiKey: true
      })
      assert.doesNotMatch(saved.body, /secret-provider-token/)

      const memberCookie = await provisionMemberSession(app, ownerCookie)
      const member = { cookie: memberCookie }
      assert.deepEqual((await app.inject({
        method: 'GET', url: '/api/ai/provider', headers: member
      })).json(), { available: true })
      assert.equal((await app.inject({
        method: 'PUT', url: '/api/ai/provider', headers: member,
        payload: { kind: 'local', model: 'unauthorized-change' }
      })).statusCode, 403)
      assert.equal((await app.inject({
        method: 'DELETE', url: '/api/ai/provider', headers: member
      })).statusCode, 403)
      const ownerState = await app.inject({
        method: 'GET', url: '/api/ai/provider', headers: { cookie: ownerCookie }
      })
      assert.deepEqual(ownerState.json(), { available: true, provider: saved.json().provider })
      assert.equal(ownerState.headers['cache-control'], 'no-store')

      const preserved = await app.inject({
        method: 'PUT', url: '/api/ai/provider', headers: { cookie: ownerCookie },
        payload: { kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', model: 'new-model' }
      })
      assert.equal(preserved.json().provider.hasApiKey, true)
      const changed = await app.inject({
        method: 'PUT', url: '/api/ai/provider', headers: { cookie: ownerCookie },
        payload: { kind: 'openai-compatible', baseUrl: 'https://gateway.example/v1', model: 'new-model' }
      })
      assert.equal(changed.statusCode, 400)
      assert.equal((await app.inject({
        method: 'GET', url: '/api/ai/provider', headers: { cookie: ownerCookie }
      })).json().provider.baseUrl, 'https://api.openai.com/v1')
      assert.equal((await app.inject({
        method: 'DELETE', url: '/api/ai/provider', headers: { cookie: ownerCookie }
      })).statusCode, 204)
      assert.deepEqual((await app.inject({
        method: 'GET', url: '/api/ai/provider', headers: { cookie: ownerCookie }
      })).json(), { available: false, provider: null })
    } finally {
      await app.close()
    }
    const bytes = await readFile(filename)
    assert.equal(bytes.includes(Buffer.from('secret-provider-token')), false)
    await rm(dir, { recursive: true, force: true })
  })

  it('validates provider and chat inputs', async () => {
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    await app.ready()
    try {
      const session = cookie(await app.inject({
        method: 'POST', url: '/api/auth/bootstrap',
        payload: { username: 'Owner', password: 'correct horse battery staple' }
      }))
      for (const payload of [
        { kind: 'unknown', model: 'x' },
        { kind: 'openai-compatible', baseUrl: 'file:///tmp/model', model: 'x', apiKey: 'key' },
        { kind: 'anthropic', model: 'claude-example' }
      ]) {
        assert.equal((await app.inject({
          method: 'PUT', url: '/api/ai/provider', headers: { cookie: session }, payload
        })).statusCode, 400)
      }
      assert.equal((await app.inject({
        method: 'PUT', url: '/api/ai/provider', headers: { cookie: session },
        payload: { kind: 'local', model: 'llama', baseUrl: 'http://127.0.0.1:11434/v1' }
      })).statusCode, 200)
      const conversation = (await app.inject({
        method: 'POST', url: '/api/ai/conversations', headers: { cookie: session }
      })).json().conversation
      assert.equal((await app.inject({
        method: 'POST', url: `/api/ai/conversations/${conversation.id}/messages`, headers: { cookie: session },
        payload: { ...chatPayload, content: '' }
      })).statusCode, 400)
    } finally {
      await app.close()
    }
  })
})

describe('AI provider streaming', () => {
  it('uses the deployment credential for a member without granting access to their conversation', async (t) => {
    const requests: (string | undefined)[] = []
    const upstream = await listen((request, response) => {
      requests.push(request.headers.authorization)
      request.resume()
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end('data: {"choices":[{"delta":{"content":"Shared reply"}}]}\n\ndata: [DONE]\n\n')
    })
    t.after(upstream.close)
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    t.after(() => app.close())
    const owner = { cookie: cookie(await app.inject({
      method: 'POST', url: '/api/auth/bootstrap',
      payload: { username: 'Owner', password: 'correct horse battery staple' }
    })) }
    const member = { cookie: await provisionMemberSession(app, owner.cookie) }
    assert.equal((await app.inject({
      method: 'PUT', url: '/api/ai/provider', headers: owner,
      payload: { kind: 'openai-compatible', baseUrl: upstream.baseUrl, model: 'test', apiKey: 'test-only-shared-key' }
    })).statusCode, 200)
    const created = await app.inject({ method: 'POST', url: '/api/ai/conversations', headers: member })
    const url = `/api/ai/conversations/${created.json().conversation.id}`
    const reply = await app.inject({ method: 'POST', url: `${url}/messages`, headers: member, payload: chatPayload })
    assert.equal(reply.statusCode, 200)
    assert.match(reply.body, /event: done/)
    assert.deepEqual(requests, ['Bearer test-only-shared-key'])
    assert.doesNotMatch(reply.body, /test-only-shared-key/)
    for (const method of ['GET', 'DELETE'] as const) {
      assert.equal((await app.inject({ method, url, headers: owner })).statusCode, 404)
    }
    assert.deepEqual((await app.inject({ url: '/api/ai/conversations', headers: owner })).json(), { conversations: [] })
    assert.equal((await app.inject({ url, headers: member })).statusCode, 200)
  })


  it('persists failed Anthropic replies with only valid text and allows the owner to retry', async (t) => {
    let frames = ''
    const upstream = await listen((request, response) => {
      request.resume()
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(frames)
    })
    t.after(upstream.close)
    const app = await buildApp({
      databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false
    })
    t.after(() => app.close())
    const headers = { cookie: cookie(await app.inject({
      method: 'POST', url: '/api/auth/bootstrap',
      payload: { username: 'Owner', password: 'correct horse battery staple' }
    })) }
    const provider = await app.inject({
      method: 'PUT', url: '/api/ai/provider', headers,
      payload: { kind: 'anthropic', baseUrl: upstream.baseUrl, model: 'claude-test', apiKey: 'fake-key' }
    })
    assert.equal(provider.statusCode, 200)

    const memberHeaders = { cookie: await provisionMemberSession(app, headers.cookie) }

    for (const prefix of ['', 'Partial']) {
      const created = await app.inject({ method: 'POST', url: '/api/ai/conversations', headers })
      assert.equal(created.statusCode, 201)
      const { conversation } = created.json<{ conversation: ChatConversation }>()
      const url = `/api/ai/conversations/${conversation.id}`
      frames = (prefix ? anthropicTextDelta(prefix) : '') + anthropicTextDelta(42) + anthropicMessageStop
      const result = await app.inject({ method: 'POST', url: `${url}/messages`, headers, payload: chatPayload })
      assert.equal(result.statusCode, 200)
      assert.match(String(result.headers['content-type']), /^text\/event-stream\b/)
      const events = Array.from(result.body.matchAll(/^event: (\w+)\ndata: (.+)$/gm))
      assert.deepEqual(events.map(([, event]) => event), prefix ? ['accepted', 'delta', 'error'] : ['accepted', 'error'])

      const saved = await app.inject({ method: 'GET', url, headers })
      assert.equal(saved.statusCode, 200)
      const { messages } = saved.json<{ conversation: ChatConversation }>().conversation
      assert.equal(messages.length, 2)
      const [question, failed] = messages
      const error = 'Provider sent a malformed stream event'
      assert.equal(failed.role, 'assistant')
      assert.equal(failed.content, prefix)
      assert.equal(failed.status, 'failed')
      assert.equal(failed.error, error)
      assert.deepEqual(JSON.parse(events[events.length - 1][2]), { message: error, assistantMessage: failed })
      assert.deepEqual(events.filter(([, event]) => event === 'delta').map(([, , data]) => JSON.parse(data)),
        prefix ? [{ messageId: failed.id, text: prefix }] : [])

      const retryUrl = `${url}/messages/${failed.id}/retry`
      assert.equal((await app.inject({ method: 'GET', url, headers: memberHeaders })).statusCode, 404)
      assert.equal((await app.inject({ method: 'POST', url: retryUrl, headers: memberHeaders, payload: {} })).statusCode, 404)

      const nonTextDelta = 'data: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{}"}}\n\n'
      frames = nonTextDelta + anthropicTextDelta('') + anthropicTextDelta('Recovered') + anthropicMessageStop
      const retry = await app.inject({ method: 'POST', url: retryUrl, headers, payload: {} })
      assert.equal(retry.statusCode, 200)
      const retryEvents = Array.from(retry.body.matchAll(/^event: (\w+)\ndata: (.+)$/gm))
      assert.deepEqual(retryEvents.map(([, event]) => event), ['accepted', 'delta', 'done'])
      const recovered = await app.inject({ method: 'GET', url, headers })
      assert.equal(recovered.statusCode, 200)
      const attempts = recovered.json<{ conversation: ChatConversation }>().conversation.messages
      assert.equal(attempts.length, 3)
      assert.deepEqual(attempts.slice(0, 2), [question, failed])
      const reply = attempts[2]
      assert.equal(reply.role, 'assistant')
      assert.equal(reply.replyToMessageId, question.id)
      assert.equal(reply.content, 'Recovered')
      assert.equal(reply.status, 'completed')
      assert.equal(reply.error, null)
      assert.deepEqual(JSON.parse(retryEvents[1][2]), { messageId: reply.id, text: 'Recovered' })
      assert.deepEqual(JSON.parse(retryEvents[2][2]), { assistantMessage: reply })
    }
  })

  it('persists partial replies as failed when upstream closes without completion', async () => {
    const upstream = await listen((request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(request.url?.endsWith('/messages')
        ? 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Partial"}}\n\n'
        : 'data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n')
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
      for (const kind of ['openai-compatible', 'anthropic']) {
        await app.inject({
          method: 'PUT', url: '/api/ai/provider', headers: { cookie: session },
          payload: { kind, baseUrl: upstream.baseUrl, model: 'test', apiKey: 'fake-key' }
        })
        const conversation = (await app.inject({
          method: 'POST', url: '/api/ai/conversations', headers: { cookie: session }
        })).json().conversation
        const result = await app.inject({
          method: 'POST', url: `/api/ai/conversations/${conversation.id}/messages`,
          headers: { cookie: session }, payload: chatPayload
        })
        assert.match(result.body, /event: error/)
        assert.doesNotMatch(result.body, /event: done/)
        const saved = (await app.inject({
          method: 'GET', url: `/api/ai/conversations/${conversation.id}`, headers: { cookie: session }
        })).json().conversation.messages.at(-1)
        assert.equal(saved.content, 'Partial')
        assert.equal(saved.status, 'failed')
        assert.match(saved.error, /before completion/)
      }
    } finally {
      await app.close()
      await upstream.close()
    }
  })

  it('normalizes OpenAI-compatible and Anthropic streaming responses', async () => {
    const requests: { url: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }[] = []
    const upstream = await listen(async (request, response) => {
      const payload = await body(request)
      requests.push({ url: request.url ?? '', headers: request.headers, body: payload })
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      if (payload.model === 'llama-test') {
        response.end('data: {"choices":[{"delta":{"content":"John 1:1, John 3:99, Hezekiah 1:1, Gideon 1:1, Barnabas 2:3, Jasher 1:1 and John 3:16."}}]}\n\ndata: [DONE]\n\n')
      } else if (request.url?.endsWith('/messages')) {
        response.write('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Grace"}}\n\n')
        response.end('event: message_stop\ndata: {"type":"message_stop"}\n\n')
      } else {
        response.write('data: {"choices":[{"delta":{"content":"The "}}]}\n\n')
        response.end('data: {"choices":[{"delta":{"content":"Word"}}]}\n\ndata: [DONE]\n\n')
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
        method: 'PUT', url: '/api/ai/provider', headers: { cookie: session },
        payload: {
          kind: 'openai-compatible', baseUrl: upstream.baseUrl,
          model: 'openai-test', apiKey: 'openai-key'
        }
      })
      const conversation = (await app.inject({
        method: 'POST', url: '/api/ai/conversations', headers: { cookie: session }
      })).json().conversation
      const chatUrl = `/api/ai/conversations/${conversation.id}/messages`
      const openAi = await app.inject({
        method: 'POST', url: chatUrl, headers: { cookie: session }, payload: chatPayload
      })
      assert.equal(openAi.statusCode, 200)
      assert.match(openAi.body, /event: delta\ndata: .*"text":"The "/)
      assert.match(openAi.body, /event: delta\ndata: .*"text":"Word"/)
      assert.match(openAi.body, /event: done/)
      const openAiRequest = requests.find(request => request.body.model === 'openai-test')
      assert.ok(openAiRequest)
      assert.equal(openAiRequest.url, '/v1/chat/completions')
      assert.equal(openAiRequest.headers.authorization, 'Bearer openai-key')
      const openAiMessages = openAiRequest.body.messages as { role: string; content: string }[]
      assert.equal(openAiMessages[0].role, 'system')
      assert.match(openAiMessages[0].content, /Current passage: John 1:1/)
      assert.match(openAiMessages[0].content, /Do not draw on apocryphal/)

      await app.inject({
        method: 'PUT', url: '/api/ai/provider', headers: { cookie: session },
        payload: { kind: 'local', baseUrl: upstream.baseUrl, model: 'llama-test' }
      })
      const local = await app.inject({
        method: 'POST', url: chatUrl, headers: { cookie: session }, payload: chatPayload
      })
      assert.equal(local.statusCode, 200)
      const localRequest = requests.find(request => request.body.model === 'llama-test')
      assert.ok(localRequest)
      assert.equal(localRequest.headers.authorization, undefined)
      assert.match(openAiMessages[0].content, /\[S1\] Current passage: John 1:1/)
      assert.doesNotMatch(openAiMessages[0].content, /retrieved verses/i)
      assert.match(openAi.body, /event: done\ndata: .*"citations":\[\]/)
      const citations = [
        { label: 'John 1:1', sourceId: 'S1' },
        { label: 'John 3:99', sourceId: null },
        { label: 'Hezekiah 1:1', sourceId: null },
        { label: 'Gideon 1:1', sourceId: null },
        { label: 'Barnabas 2:3', sourceId: null },
        { label: 'Jasher 1:1', sourceId: null },
        { label: 'John 3:16', sourceId: null }
      ]
      const done = JSON.parse(local.body.split('event: done\ndata: ')[1])
      assert.deepEqual(done.assistantMessage.citations, citations)
      const restored = await app.inject({
        method: 'GET', url: `/api/ai/conversations/${conversation.id}`, headers: { cookie: session }
      })
      assert.deepEqual(restored.json().conversation.messages.at(-1).citations, citations)

      await app.inject({
        method: 'PUT', url: '/api/ai/provider', headers: { cookie: session },
        payload: { kind: 'anthropic', baseUrl: upstream.baseUrl, model: 'claude-test', apiKey: 'anthropic-key' }
      })
      const anthropic = await app.inject({
        method: 'POST', url: chatUrl, headers: { cookie: session }, payload: chatPayload
      })
      assert.equal(anthropic.statusCode, 200)
      assert.match(anthropic.body, /event: delta\ndata: .*"text":"Grace"/)
      const anthropicRequest = requests.find(request => request.body.model === 'claude-test')
      assert.ok(anthropicRequest)
      assert.equal(anthropicRequest.url, '/v1/messages')
      assert.equal(anthropicRequest.headers['x-api-key'], 'anthropic-key')
      assert.equal(anthropicRequest.headers['anthropic-version'], '2023-06-01')
      assert.equal(anthropicRequest.body.system && typeof anthropicRequest.body.system, 'string')

      // The three calls above plus seven more consume the per-user minute allowance.
      for (let index = 0; index < 7; index += 1) {
        assert.equal((await app.inject({
          method: 'POST', url: chatUrl, headers: { cookie: session }, payload: chatPayload
        })).statusCode, 200)
      }
      assert.equal((await app.inject({
        method: 'POST', url: chatUrl, headers: { cookie: session }, payload: chatPayload
      })).statusCode, 429)
    } finally {
      await app.close()
      await upstream.close()
    }
  })

  it('redacts HTTP and stream provider diagnostics from SSE and persisted replies', async (t) => {
    const marker = 'fixture-chat-provider-diagnostic'
    let mode: 'http' | 'stream' = 'http'
    let kind: 'anthropic' | 'openai-compatible' = 'anthropic'
    const upstream = await listen((_request, response) => {
      if (mode === 'http') {
        response.writeHead(429, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: marker }))
      } else {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        const event = kind === 'anthropic' ? { type: 'error', error: { message: marker } } : { error: { message: marker } }
        response.end(`event: error\ndata: ${JSON.stringify(event)}\n\n`)
      }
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
      for (kind of ['anthropic', 'openai-compatible'] as const) {
        const configured = await app.inject({
          method: 'PUT', url: '/api/ai/provider', headers: { cookie: session },
          payload: { kind, baseUrl: upstream.baseUrl, model: 'test', apiKey: marker }
        })
        assert.equal(configured.statusCode, 200)
        const conversation = (await app.inject({
          method: 'POST', url: '/api/ai/conversations', headers: { cookie: session }
        })).json().conversation
        for (mode of ['http', 'stream'] as const) {
          const status = mode === 'http' ? 429 : 200
          const message = mode === 'http'
            ? 'The chat provider rejected the request. Check the provider settings and try again. (HTTP 429)'
            : 'The chat provider returned a stream error. Check the provider settings and try again. (HTTP 200)'
          const previousLogs = diagnostics.length
          const failed = await app.inject({
            method: 'POST', url: `/api/ai/conversations/${conversation.id}/messages`, headers: { cookie: session }, payload: chatPayload
          })
          assert.equal(failed.statusCode, 200, 'accepted chat remains an SSE response')
          const event = /event: error\ndata: (.*)\n/.exec(failed.body)
          assert.ok(event, failed.body)
          const payload = JSON.parse(event[1])
          assert.equal(payload.message, message)
          assert.equal(payload.providerStatus, status)
          assert.equal(payload.assistantMessage.status, 'failed')
          assert.equal(payload.assistantMessage.error, message)
          assert.doesNotMatch(failed.body, new RegExp(marker))
          assert.doesNotMatch(failed.body, /event: done/)
          const saved = await app.inject({
            method: 'GET', url: `/api/ai/conversations/${conversation.id}`, headers: { cookie: session }
          })
          assert.equal(saved.json().conversation.messages.at(-1).error, message)
          assert.doesNotMatch(saved.body, new RegExp(marker))
          assert.deepEqual(diagnostics.slice(previousLogs), [{ providerStatus: status }])
          assert.doesNotMatch(JSON.stringify(diagnostics), new RegExp(marker))
        }
      }
    } finally {
      await app.close()
      await upstream.close()
    }
  })
})

describe('AI provider migration', () => {
  it('upgrades schema v2 and cascades provider metadata with its user', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machaira-ai-migration-'))
    const filename = join(dir, 'machaira.sqlite')
    const old = new Database(filename)
    old.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      INSERT INTO schema_migrations VALUES (2, 1);
      CREATE TABLE users (
        id TEXT PRIMARY KEY, username TEXT NOT NULL, username_normalized TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL, role TEXT NOT NULL, disabled_at INTEGER, created_at INTEGER NOT NULL
      );
      INSERT INTO users VALUES ('user-1', 'Owner', 'owner', 'hash', 'admin', NULL, 1);
    `)
    old.close()
    const db = openDatabase(filename)
    try {
      const version = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number }
      assert.equal(version.version, 20)
      db.prepare(`
        INSERT INTO ai_provider_configs (user_id, kind, base_url, model, updated_at)
        VALUES ('user-1', 'local', 'http://localhost:11434/v1', 'llama', 1)
      `).run()
      db.prepare("DELETE FROM users WHERE id = 'user-1'").run()
      const count = db.prepare('SELECT COUNT(*) AS count FROM ai_provider_configs').get() as { count: number }
      assert.equal(count.count, 0)
    } finally {
      db.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
