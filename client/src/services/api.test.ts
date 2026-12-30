import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, consumeSse, consumeSseEvents, onPasswordChangeRequired } from './api'

afterEach(() => vi.unstubAllGlobals())

function fragmentedResponse(parts: string[]): Response {
  const encoder = new TextEncoder()
  return new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part))
      controller.close()
    }
  }), { headers: { 'content-type': 'text/event-stream' } })
}

describe('API request content type', () => {
  it('uses keepalive for lifecycle saves and propagates rejected requests', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Keepalive payload too large'))
    vi.stubGlobal('fetch', fetchMock)
    await expect(api.updateNote('note-1', { body: 'Unsaved draft' }, true)).rejects.toThrow('Keepalive payload too large')
    expect(fetchMock).toHaveBeenCalledWith('/api/notes/note-1', expect.objectContaining({
      keepalive: true, method: 'PATCH', body: JSON.stringify({ body: 'Unsaved draft' })
    }))
  })

  it.each([
    { url: '/api/ai/conversations', method: 'POST', send: () => api.createChatConversation() },
    { url: '/api/auth/logout', method: 'POST', send: () => api.logout() },
    { url: '/api/catalog/refresh', method: 'POST', send: () => api.catalog(true) },
    { url: '/api/semantic-index/rebuild', method: 'POST', send: () => api.rebuildSemanticIndex() },
    { url: '/api/sources/WEB', method: 'DELETE', send: () => api.uninstall('WEB') },
    { url: '/api/embeddings/provider', method: 'DELETE', send: () => api.removeEmbeddingProvider() },
    { url: '/api/ai/provider', method: 'DELETE', send: () => api.removeAiProvider() },
    { url: '/api/notes/note-1', method: 'DELETE', send: () => api.deleteNote('note-1') },
    { url: '/api/highlights/verse-1', method: 'DELETE', send: () => api.deleteHighlight('verse-1') },
    { url: '/api/ai/conversations/chat-1', method: 'DELETE', send: () => api.deleteChatConversation('chat-1') }
  ])('omits JSON content-type on bodiless $method $url', async ({ url, method, send }) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => url === '/api/semantic-index/rebuild'
      ? new Response('{"index":{"state":"building"}}', { status: 202, headers: { 'content-type': 'application/json' } })
      : new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)

    await send()

    expect(fetchMock).toHaveBeenCalledOnce()
    const [requestUrl, init] = fetchMock.mock.calls[0]
    expect(requestUrl).toBe(url)
    expect(init?.method).toBe(method)
    expect(init?.credentials).toBe('same-origin')
    expect(init?.body).toBeUndefined()
    expect(new Headers(init?.headers).has('content-type')).toBe(false)
  })

  it.each([
    { method: 'POST', body: {}, send: () => api.createNote() },
    { method: 'PUT', body: { key: 'verse-1', color: '' }, send: () => api.setHighlight('verse-1', '') },
    { method: 'PATCH', body: {}, send: () => api.updateNote('note-1', {}) },
    { method: 'PATCH', body: { disabled: false }, send: () => api.setUserDisabled('user-1', false) }
  ])('keeps JSON content-type and serialization for $method body $body', async ({ method, body, send }) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)

    await send()

    expect(fetchMock).toHaveBeenCalledOnce()
    const init = fetchMock.mock.calls[0][1]
    expect(init?.method).toBe(method)
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json')
    expect(init?.body).toBe(JSON.stringify(body))
  })
})

describe('shared corpus preferences', () => {
  it.each([
    { enabled: true, expected: { module: 'WEB', enabled: true, licenseAcknowledged: true, sourceIdentity: 'repository:fixture|v1-local' } },
    { enabled: false, expected: { module: 'WEB', enabled: false, licenseAcknowledged: false } }
  ])('binds only enabled consent to the reviewed source ($enabled)', async ({ enabled, expected }) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ preference: { module: 'WEB', enabled } })))
    vi.stubGlobal('fetch', fetchMock)

    await api.setCorpusPreference('WEB', enabled, 'repository:fixture|v1-local')

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/corpus/preferences', expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify(expected)
    }))
  })
})

describe('TTS downloads', () => {
  it('forwards Reader verse references and preserves legacy and preview request bodies', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('audio'))
    vi.stubGlobal('fetch', fetchMock)
    const signal = new AbortController().signal

    const verseRef = { module: 'WEB', book: 'Gen', chapter: 1, verse: 1, chunk: 0 }
    await api.ttsSpeech('local', 'Verse text', signal, 'WEB', verseRef)
    await api.ttsSpeech('local', 'Verse text', signal, 'WEB')
    await api.ttsSpeech('local', 'Voice preview', signal)

    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/tts/speech', expect.objectContaining({
      signal, body: JSON.stringify({ provider: 'local', text: 'Verse text', module: 'WEB', verseRef })
    }))
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/tts/speech', expect.objectContaining({
      signal, body: JSON.stringify({ provider: 'local', text: 'Verse text', module: 'WEB' })
    }))
    expect(fetchMock).toHaveBeenNthCalledWith(3, '/api/tts/speech', expect.objectContaining({
      signal, body: JSON.stringify({ provider: 'local', text: 'Voice preview' })
    }))
  })

  it.each([502, 503])('rejects an ingress HTTP %s HTML response instead of treating it as audio', async (status) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('<html>upstream unavailable</html>', {
      status, headers: { 'content-type': 'text/html' }
    }))
    vi.stubGlobal('fetch', fetchMock)
    const abort = new AbortController()
    await expect(api.ttsSpeech('local', 'In the beginning', abort.signal)).rejects.toMatchObject({
      status, body: {}
    })
    expect(fetchMock).toHaveBeenCalledWith('/api/tts/speech', expect.objectContaining({
      method: 'POST', signal: abort.signal
    }))
  })
})

describe('chat SSE parser', () => {
  it('joins fragmented frames and emits deltas', async () => {
    const deltas: string[] = []
    await consumeSse(fragmentedResponse([
      'event: delta\ndata: {"text":"The', ' Word"}\n\n',
      'event: delta\r\ndata: {"text":" end"}\r\n\r\nevent: done\ndata: {}\n\n'
    ]), { delta: (text) => deltas.push(text) })
    expect(deltas).toEqual(['The Word', ' end'])
  })

  it('throws server stream errors', async () => {
    await expect(consumeSse(fragmentedResponse([
      'event: error\ndata: {"message":"Provider unavailable"}\n\n'
    ]), { delta: () => undefined })).rejects.toThrow('Provider unavailable')
  })

  it('rejects truncated and malformed streams without losing emitted text', async () => {
    const deltas: string[] = []
    await expect(consumeSse(fragmentedResponse([
      'event: delta\ndata: {"text":"Partial"}\n\n'
    ]), { delta: (text) => deltas.push(text) })).rejects.toThrow('before completion')
    expect(deltas).toEqual(['Partial'])
    await expect(consumeSse(fragmentedResponse([
      'event: delta\ndata: {"text":"Partial"}\n\nevent: done\ndata: broken\n\n'
    ]), { delta: () => undefined })).rejects.toThrow()
  })

  it('cancels the reader after completion rather than waiting for EOF', async () => {
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: done\ndata: {}\n\n'))
      },
      cancel
    }))
    await consumeSse(response, { delta: () => undefined })
    expect(cancel).toHaveBeenCalledOnce()
  })
})

describe('install SSE completion', () => {
  it('rejects progress-only EOF and reports 100 only after fragmented completion', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(fragmentedResponse(['event: progress\ndata: {"pct":40}\n\n']))
      .mockResolvedValueOnce(fragmentedResponse([
        'event: progress\r\ndata: {"pct":40}\r\n\r\nevent: do', 'ne\r\ndata: {}\r\n\r\n'
      ]))
    vi.stubGlobal('fetch', fetchMock)
    const progress = vi.fn()
    await expect(api.install('CrossWire', 'WEB', progress)).rejects.toThrow('before completion')
    expect(progress.mock.calls).toEqual([[40]])
    await api.install('CrossWire', 'WEB', progress)
    expect(progress.mock.calls).toEqual([[40], [40], [100]])
  })

  it('rejects a conversation completion without a completed message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fragmentedResponse([
      'event: done\ndata: {}\n\n'
    ])))
    await expect(api.streamConversationMessage('conversation-1', {
      content: 'Question', passage: { reference: 'John 1:1', module: 'WEB', content: 'The Word' },
      preferences: { alwaysCite: true, drawApocrypha: false }
    }, { accepted: vi.fn(), delta: vi.fn(), done: vi.fn(), error: vi.fn() }))
      .rejects.toThrow('Invalid conversation completion')
  })
})

describe('generic SSE parser', () => {
  it('parses rebuild progress and completion across fragmented frames', async () => {
    const events: Array<{ event: string; data: Record<string, unknown> }> = []
    await consumeSseEvents(fragmentedResponse([
      'event: progress\ndata: {"module":"WEB",', '"processed":64,"batchSize":32}\n\n',
      'event: done\ndata: {"state":"ready","chunkCount":64}\n\n'
    ]), (event, data) => events.push({ event, data }))
    expect(events).toEqual([
      { event: 'progress', data: { module: 'WEB', processed: 64, batchSize: 32 } },
      { event: 'done', data: { state: 'ready', chunkCount: 64 } }
    ])
  })
})

describe('provider discovery client', () => {
  it('sends staged connection data only on the explicit discovery request', async () => {
    const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push([input, init])
      return new Response(JSON.stringify({
        supported: true,
        source: 'openai-compatible',
        cached: false,
        fetchedAt: 1,
        truncated: false,
        models: [{ id: 'model-a', name: 'Model A', compatibility: 'unknown', capabilities: [] }],
        voices: []
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await api.discoverProvider({
      target: 'chat', provider: 'openai-compatible', baseUrl: 'https://provider.test/v1',
      apiKey: 'staged-key', refresh: true
    })

    expect(result.models[0].id).toBe('model-a')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = calls[0]
    expect(url).toBe('/api/providers/discover')
    expect(init?.credentials).toBe('same-origin')
    expect(JSON.parse(String(init?.body))).toEqual({
      target: 'chat', provider: 'openai-compatible', baseUrl: 'https://provider.test/v1',
      apiKey: 'staged-key', refresh: true
    })
  })
})

describe('deployment provider client', () => {
  it('loads system-provided inference choices without sending configuration', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      providers: {
        embeddings: {
          source: 'bundled', engine: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1',
          model: 'all-minilm:22m', batchSize: 16,
          readiness: { state: 'ready', checkedAt: 1 }
        }
      }
    }), { headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const providers = await api.deploymentProviders()

    expect(providers.embeddings?.model).toBe('all-minilm:22m')
    expect(fetchMock).toHaveBeenCalledWith('/api/providers/deployment', {
      credentials: 'same-origin'
    })
  })
})

describe('reader state API', () => {
  it('sends timestamped cursor and preference writes with session credentials and propagates failures', async () => {
    const cursor = { moduleName: 'WEB', book: 'Gen', chapter: 2, updated_at: 100 }
    const preferences = { preferences: { theme: 'ink' as const }, updated_at: 101 }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('null'))
      .mockResolvedValueOnce(new Response(JSON.stringify(cursor)))
      .mockResolvedValueOnce(new Response(JSON.stringify(preferences)))
      .mockResolvedValueOnce(new Response('{"error":"Unavailable"}', { status: 503 }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await api.readingCursor()).toBeNull()
    expect(await api.saveReadingCursor(cursor)).toEqual(cursor)
    expect(await api.savePreferences(preferences)).toEqual(preferences)
    await expect(api.preferences()).rejects.toMatchObject({ status: 503 })
    expect(fetchMock.mock.calls).toEqual([
      ['/api/me/reading-cursor', { credentials: 'same-origin' }],
      ['/api/me/reading-cursor', { credentials: 'same-origin', method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cursor) }],
      ['/api/me/preferences?readerTypography=1', { credentials: 'same-origin', method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(preferences) }],
      ['/api/me/preferences?readerTypography=1', { credentials: 'same-origin' }]
    ])
  })
})

describe('password change required handling', () => {
  it('does not re-enter the handler when the status refresh returns the same 403', async () => {
    const body = { error: 'Password change required' }
    const gateResponse = () => new Response(JSON.stringify(body), { status: 403 })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(gateResponse())
      .mockResolvedValueOnce(gateResponse())
      .mockRejectedValue(new Error('Unexpected additional request'))
    vi.stubGlobal('fetch', fetchMock)
    const refresh = vi.fn(async () => {
      await expect(api.authStatus()).rejects.toMatchObject({ status: 403, body })
    })
    onPasswordChangeRequired(refresh)
    try {
      await expect(api.notes()).rejects.toMatchObject({ status: 403, body })
      expect(refresh).toHaveBeenCalledOnce()
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/notes', '/api/auth/status'])
    } finally {
      onPasswordChangeRequired(async () => {})
    }
  })
})

describe('durable rebuild transport', () => {
  it('returns the accepted JSON status without waiting for completion and posts cancel', async () => {
    const building = { state: 'building', chunkCount: 0, modules: [], model: null, updatedAt: null, lastError: null, lastErrorAt: null, staleReason: null, nextManualRebuildAt: null, job: { processed: 0, planned: 3, percent: 0, restarted: false, retries: 0, startedAt: 1 } }
    const cancelled = { ...building, state: 'error', job: null, lastError: 'Cancelled. No index has been built yet.', lastErrorAt: 2 }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ index: building }), { status: 202, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ index: cancelled }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(api.rebuildSemanticIndex()).resolves.toEqual(building)
    await expect(api.cancelSemanticIndexRebuild()).resolves.toEqual(cancelled)
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/semantic-index/rebuild', expect.objectContaining({ method: 'POST', credentials: 'same-origin' }))
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/semantic-index/cancel', expect.objectContaining({ method: 'POST', credentials: 'same-origin' }))
  })
})
