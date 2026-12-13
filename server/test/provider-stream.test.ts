import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { ServerResponse } from 'node:http'
import { it } from 'node:test'
import { AiProviderError, streamProviderChat, type AiProviderKind, type ChatInput } from '../src/ai.ts'
import { anthropicMessageStop, anthropicTextDelta, listen } from './fixtures/provider-stream.ts'

const input: ChatInput = {
  passage: { reference: 'John 1:1', module: 'WEB', content: 'The Word' },
  messages: [{ role: 'user', content: 'Question' }],
  preferences: { alwaysCite: true, drawApocrypha: false }
}

const openAiDelta = 'data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n'
const anthropicDelta = 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Partial"}}\n\n'

for (const prefix of ['', 'Partial']) {
  const position = prefix ? 'after a valid prefix' : 'as the first delta'
  it(`rejects malformed Anthropic text ${position} and closes the upstream stream`, async (t) => {
    let frames = ''
    const responses: ServerResponse[] = []
    const upstream = await listen((request, response) => {
      request.resume()
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write(frames)
      // Leave the response open so the client has to cancel the body.
      responses.push(response)
    }, { closeOpenConnections: true })
    t.after(upstream.close)

    const malformedValues = {
      number: 42, zero: 0, true: true, false: false,
      object: { value: 'text' }, array: ['text'], null: null, missing: undefined
    }
    for (const [label, value] of Object.entries(malformedValues)) {
      frames = (prefix ? anthropicTextDelta(prefix) : '') + anthropicTextDelta(value) + anthropicMessageStop
      const deltas: string[] = []
      await assert.rejects(async () => {
        const stream = streamProviderChat({
          config: { kind: 'anthropic', baseUrl: upstream.baseUrl, model: 'test', hasApiKey: true },
          apiKey: 'fake-key'
        }, input, t.signal)
        for await (const delta of stream) deltas.push(delta)
      }, (error: unknown) => error instanceof AiProviderError &&
        error.message === 'Provider sent a malformed stream event', label)
      assert.deepEqual(deltas, prefix ? [prefix] : [], label)

      const response = responses.shift()
      assert.ok(response, label)
      if (!response.destroyed) await once(response, 'close', { signal: AbortSignal.timeout(5000) })
      assert.equal(response.writableEnded, false, label)
    }
  })
}

it('requires provider-specific completion, preserves partial text, and releases the stream', async (t) => {
  const cases: Array<[AiProviderKind, string, boolean]> = [
    ['openai-compatible', openAiDelta, false],
    ['anthropic', anthropicDelta, false],
    ['openai-compatible', openAiDelta + 'data: broken\n\n', false],
    ['anthropic', anthropicDelta + 'data: [DONE]\n\n', false],
    ['openai-compatible', openAiDelta + 'data: [DONE]\n\n', true],
    ['local', openAiDelta + 'data: {"choices":[{"finish_reason":"stop"}]}\n\n', true],
    ['anthropic', anthropicDelta + 'data: {"type":"message_stop"}\n\n', true]
  ]
  for (const [kind, frames, complete] of cases) {
    let cancelled = false
    const stream = new ReadableStream({
      start(controller) {
        const bytes = new TextEncoder().encode(frames)
        controller.enqueue(bytes.slice(0, 17))
        controller.enqueue(bytes.slice(17))
        if (!complete) controller.close()
      },
      cancel() { cancelled = true }
    })
    t.mock.method(globalThis, 'fetch', async () => new Response(stream, {
      headers: { 'content-type': 'text/event-stream' }
    }))
    const deltas: string[] = []
    const consume = async () => {
      for await (const delta of streamProviderChat({
        config: { kind, baseUrl: 'https://provider.invalid/v1', model: 'test', hasApiKey: true }, apiKey: 'fake-key'
      }, input, new AbortController().signal)) deltas.push(delta)
    }
    if (complete) {
      await consume()
      assert.equal(cancelled, true)
    } else await assert.rejects(consume, /before completion|malformed/)
    assert.deepEqual(deltas, ['Partial'])
    t.mock.restoreAll()
  }
})

it('reports cancellation rather than a completed response', async (t) => {
  const controller = new AbortController()
  controller.abort()
  t.mock.method(globalThis, 'fetch', async () => { throw controller.signal.reason })
  await assert.rejects(async () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Drain the stream to exercise completion and failure paths.
    for await (const _delta of streamProviderChat({
      config: { kind: 'local', baseUrl: 'https://provider.invalid/v1', model: 'test', hasApiKey: false }, apiKey: null
    }, input, controller.signal)) { /* no completed response */ }
  }, /cancelled/)
})

it('does not accept buffered completion after cancellation during a delta', async (t) => {
  const controller = new AbortController()
  t.mock.method(globalThis, 'fetch', async () => new Response(openAiDelta + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' }
  }))
  const stream = streamProviderChat({
    config: { kind: 'local', baseUrl: 'https://provider.invalid/v1', model: 'test', hasApiKey: false }, apiKey: null
  }, input, controller.signal)
  assert.deepEqual(await stream.next(), { value: 'Partial', done: false })
  controller.abort()
  await assert.rejects(stream.next(), /cancelled/)
})

it('requires verse-level sources even with optional extra citations off', async (t) => {
  let prompt = ''
  let reply = 'The Word was there at the beginning (John 1:1). Compare creation (Genesis 1:1).'
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    prompt = JSON.parse(String(options.body)).system
    return new Response(anthropicTextDelta(reply) + anthropicMessageStop, {
      headers: { 'content-type': 'text/event-stream' }
    })
  })
  async function answer() {
    let text = ''
    for await (const delta of streamProviderChat({
      config: { kind: 'anthropic', baseUrl: 'https://example.com', model: 'test', hasApiKey: true },
      apiKey: 'fake-key'
    }, { ...input, preferences: { ...input.preferences, alwaysCite: false } }, t.signal)) text += delta
    return text
  }
  assert.equal(await answer(), reply)
  assert.match(prompt, /every verse you quote, paraphrase, or rely on/i)
  assert.match(prompt, /current passage and retrieved verses/i)
  assert.match(prompt, /Book Chapter:Verse/)
  assert.match(prompt, /no verse.*no citation/i)
  reply = 'You are welcome.'
  assert.equal(await answer(), reply)
})
