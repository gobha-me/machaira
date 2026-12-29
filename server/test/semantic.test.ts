import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import { setTimeout as delay } from 'node:timers/promises'
import cookie from '@fastify/cookie'
import Database from 'better-sqlite3'
import Fastify from 'fastify'
import { AuthService, SESSION_COOKIE } from '../src/auth.ts'
import NodeSwordInterface from 'node-sword-interface'
import { readPlainChapter, readPlainChapterWithSummary, type RepoModuleInfo } from '../src/sword.ts'
import { registerSemantic } from '../src/routes/semantic.ts'
import { corpusSourceIdentity } from '../src/semantic-index-signatures.ts'
import { SharedSemanticCorpus } from '../src/semantic-corpus.ts'
import { openDatabase } from '../src/database.ts'
import { rollbackSemanticV15 } from './fixtures/semantic-schema.ts'
import { SecretStore } from '../src/secrets.ts'
import {
  EmbeddingProviderError,
  EmbeddingProviderService,
  requestEmbeddings,
  SemanticIndexService,
  type SemanticSources
} from '../src/semantic.ts'

const HTTP_REJECTED = 'Embedding provider rejected the request. Check the provider settings and try again.'
const HTTP_UNAVAILABLE = 'Embedding provider is unavailable. Try again later.'
const HTTP_RATE_LIMITED = 'Embedding provider is rate limited. Try again later.'
const HTTP_CREDENTIALS = 'Embedding provider rejected the credentials. Check the provider settings and try again.'

function expectedHttpFailure(status: number): string {
  return status === 429 ? HTTP_RATE_LIMITED : status === 401 || status === 403 ? HTTP_CREDENTIALS
    : status >= 500 ? HTTP_UNAVAILABLE : HTTP_REJECTED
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
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
      // Timeout tests deliberately leave response bodies unfinished.
      server.closeAllConnections()
    })
  }
}

async function requestBody(request: IncomingMessage): Promise<{ input: string[] }> {
  let raw = ''
  for await (const chunk of request) raw += chunk
  return JSON.parse(raw) as { input: string[] }
}

function seedUser(db: ReturnType<typeof openDatabase>, id = 'user-1'): void {
  db.prepare(`
    INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
    VALUES (?, 'Owner', 'owner', 'hash', 'admin', 1)
  `).run(id)
}

const sources: SemanticSources = {
  async installed() {
    return [{
      id: 'CrossWire:WEB', name: 'WEB', type: 'BIBLE', description: 'World English Bible', language: 'en',
      version: '1', hasStrongs: false, hasGreekStrongsKeys: false,
      hasHebrewStrongsKeys: false, hasFootnotes: false, hasHeadings: false,
      hasRedLetterWords: false, hasCrossReferences: false, locked: false, installed: true,
      kind: 'scripture', collection: 'bible', coverage: [], coverageSource: 'live',
      format: 'bundled', coverageSummary: 'No additional books',
      aiEligibility: 'public-domain'
    }]
  },
  async books() {
    return [{ code: 'John', name: 'John', section: 'nt', chapters: 1 }]
  },
  async chapter() {
    return [
      { module: 'WEB', book: 'John', bookName: 'John', chapter: 1, verse: 1, content: 'Love one another.' },
      { module: 'WEB', book: 'John', bookName: 'John', chapter: 1, verse: 2, content: 'Grace and truth.' },
      { module: 'WEB', book: 'John', bookName: 'John', chapter: 1, verse: 3, content: 'A lamp in darkness.' }
    ]
  }
}

function generatedSources(verseCount: number): SemanticSources {
  return {
    ...sources,
    async chapter() {
      return Array.from({ length: verseCount }, (_, index) => ({
        module: 'WEB',
        book: 'John',
        bookName: 'John',
        chapter: 1,
        verse: index + 1,
        content: `Generated verse ${index + 1}.`
      }))
    }
  }
}

function sendEmbeddingData(response: ServerResponse, data: unknown[]): void {
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ data }))
}

function sendVectors(response: ServerResponse, inputs: string[]): void {
  sendEmbeddingData(response, inputs.map((_input, index) => ({ index, embedding: [1, index % 2] })))
}

function recordRetryDelays(t: TestContext): number[] {
  const delays: number[] = []
  // Keep HTTP/abort handling real while observing backoff without waiting 30s.
  t.mock.method(timers, 'setTimeout', async (milliseconds: number) => {
    delays.push(milliseconds)
  })
  return delays
}

describe('embedding response validation', () => {
  const invalidVector = 'Embedding provider returned an invalid vector'

  function configuredProvider(t: TestContext, baseUrl: string, batchSize?: number) {
    const db = openDatabase(':memory:')
    t.after(() => db.close())
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    providers.save('user-1', { kind: 'local', baseUrl, model: 'tiny', batchSize })
    return { db, providers }
  }

  async function responseCredentials(t: TestContext, data: unknown[]) {
    const upstream = await listen(async (request, response) => {
      await requestBody(request)
      sendEmbeddingData(response, data)
    })
    t.after(() => upstream.close())
    return configuredProvider(t, upstream.baseUrl).providers.credentials('user-1')
  }

  for (const { name, data, message = invalidVector } of [
    { name: 'a null entry', data: [null] },
    { name: 'an entire batch containing a valid entry and a null entry', data: [{ index: 0, embedding: [1, 0] }, null] },
    { name: 'a false entry', data: [false] },
    { name: 'a zero entry', data: [0] },
    { name: 'a string entry', data: ['invalid'] },
    { name: 'an array entry', data: [[1, 0]] },
    { name: 'an entry without an embedding', data: [{ index: 0 }] },
    { name: 'a non-numeric coordinate', data: [{ embedding: [1, '0'] }], message: 'Embedding provider returned a non-numeric vector' },
    { name: 'inconsistent dimensions', data: [{ embedding: [1, 0] }, { embedding: [1] }], message: 'Embedding provider returned inconsistent vector dimensions' }
  ]) {
    it(`rejects ${name}`, async (t) => {
      const credentials = await responseCredentials(t, data)
      const inputs = data.map((_entry, index) => `Input ${index + 1}`)
      await assert.rejects(requestEmbeddings(credentials, inputs), (error: unknown) => {
        assert.ok(error instanceof EmbeddingProviderError)
        assert.equal(error.message, message)
        return true
      })
    })
  }

  for (const trigger of ['caller', 'deadline'] as const) {
    it(`releases a response reader promptly on ${trigger} cancellation`, async (t) => {
      const caller = new AbortController()
      const deadline = new AbortController()
      t.mock.method(AbortSignal, 'timeout', () => deadline.signal)
      let readStarted!: () => void
      const reading = new Promise<void>(resolve => { readStarted = resolve })
      let finishCancel!: () => void
      const cancellation = new Promise<void>(resolve => { finishCancel = resolve })
      let controller!: ReadableStreamDefaultController<Uint8Array>
      let cancelCount = 0
      const body = new ReadableStream<Uint8Array>({
        start(value) { controller = value },
        pull() { readStarted() },
        cancel() { cancelCount++; return cancellation }
      }, { highWaterMark: 0 })
      t.mock.method(globalThis, 'fetch', async () => new Response(body))
      const { providers } = configuredProvider(t, 'http://127.0.0.1/v1')
      const result = requestEmbeddings(providers.credentials('user-1'), ['fixture text'], caller.signal)
        .then(value => ({ value }), error => ({ error: error as unknown }))
      try {
        await reading
        if (trigger === 'caller') caller.abort()
        else deadline.abort()
        const settled = await Promise.race([result, delay(1000, null)])
        assert.ok(settled, 'cancellation must not wait for the provider stream to close')
        assert.ok('error' in settled && settled.error instanceof EmbeddingProviderError)
        assert.equal(settled.error.code, trigger === 'caller' ? 'request_cancelled' : 'request_timeout')
        assert.equal(settled.error.timedOut, trigger === 'deadline')
        assert.equal(cancelCount, 1)
        assert.equal(body.locked, false, 'the body reader must be released')
      } finally {
        if (!cancelCount) controller.close()
        finishCancel()
        await result
      }
    })
  }

  it('releases the rebuild job on stop during an in-memory response read', async (t) => {
    let readStarted!: () => void
    const reading = new Promise<void>(resolve => { readStarted = resolve })
    let controller!: ReadableStreamDefaultController<Uint8Array>
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(value) { controller = value },
      pull() { readStarted() },
      cancel() { cancelled = true }
    }, { highWaterMark: 0 })
    t.mock.method(globalThis, 'fetch', async () => new Response(body))
    const { db, providers } = configuredProvider(t, 'http://127.0.0.1/v1')
    const index = new SemanticIndexService(db, providers, sources)
    try {
      await index.rebuild('user-1')
      await reading
      const stopped = index.stop().then(() => true)
      assert.equal(await Promise.race([stopped, delay(1000, false)]), true, 'stop must release the pending reader')
      assert.equal(cancelled, true)
      assert.equal(body.locked, false)
      assert.equal((await index.status('user-1')).state, 'building', 'shutdown retains the durable rebuild')
    } finally {
      if (!cancelled) controller.close()
      await index.stop()
    }
  })

  it('orders all vectors by explicit index or response position when the index is absent', async (t) => {
    const credentials = await responseCredentials(t, [
      { index: 2, embedding: [3, 0] },
      { embedding: [2, 0] },
      { index: 0, embedding: [1, 0] }
    ])
    assert.deepEqual(await requestEmbeddings(credentials, ['first', 'second', 'third']), [[1, 0], [2, 0], [3, 0]])
  })

  it('returns HTTP 502 when authenticated semantic search receives a null embedding entry', async (t) => {
    const query = 'Search for love'
    const upstream = await listen(async (request, response) => {
      const { input } = await requestBody(request)
      if (input[0] === query) sendEmbeddingData(response, [null])
      else sendVectors(response, input)
    })
    t.after(() => upstream.close())
    const { db, providers } = configuredProvider(t, upstream.baseUrl)
    const index = new SemanticIndexService(db, providers, sources)
    assert.equal((await rebuild(index)).state, 'ready')

    const auth = new AuthService(db)
    const app = Fastify()
    t.after(() => app.close())
    await app.register(cookie)
    app.decorateRequest('authUser', null)
    app.addHook('onRequest', async (request, reply) => {
      const user = auth.authenticate(request.cookies[SESSION_COOKIE])
      if (!user) return reply.code(401).send({ error: 'Authentication required' })
      request.authUser = user
    })
    await registerSemantic(app, providers, index)

    const response = await app.inject({
      method: 'POST', url: '/api/semantic-search',
      headers: { cookie: `${SESSION_COOKIE}=${auth.createSession('user-1')}` },
      payload: { query, modules: ['WEB'] }
    })
    assert.equal(response.statusCode, 502)
    assert.deepEqual(response.json(), { error: invalidVector })
  })

  it('discards staged vectors after a null embedding entry and allows the next rebuild', async (t) => {
    let requests = 0
    let invalidResponseAt = 0
    const upstream = await listen(async (request, response) => {
      const { input } = await requestBody(request)
      requests += 1
      if (requests === invalidResponseAt) sendEmbeddingData(response, [{ index: 0, embedding: [1, 0] }, null])
      else sendVectors(response, input)
    })
    t.after(() => upstream.close())
    const { db, providers } = configuredProvider(t, upstream.baseUrl, 2)
    const index = new SemanticIndexService(db, providers, generatedSources(4))
    assert.equal((await rebuild(index)).chunkCount, 4)

    const active = db.prepare('SELECT run_id FROM semantic_active_indexes WHERE user_id = ?')
    const chunks = db.prepare('SELECT * FROM semantic_chunks ORDER BY id')
    const vectors = db.prepare('SELECT * FROM semantic_vectors_d2 ORDER BY chunk_id')
    const activeBefore = active.get('user-1')
    const chunksBefore = chunks.all()
    const vectorsBefore = vectors.all()
    invalidResponseAt = requests + 2
    const failed = await rebuild(index)
    assert.equal(failed.lastError, invalidVector)
    assert.deepEqual(active.get('user-1'), activeBefore)
    assert.deepEqual(chunks.all(), chunksBefore)
    assert.deepEqual(vectors.all(), vectorsBefore)
    const status = await index.status('user-1')
    assert.equal(status.state, 'ready')
    assert.equal(status.lastError, invalidVector)

    db.prepare('UPDATE semantic_manual_starts SET started_at = ?').run(Date.now() - 3600001)
    const rebuilt = await rebuild(index)
    assert.equal(rebuilt.state, 'ready')
    assert.equal(rebuilt.chunkCount, 4)
    assert.notDeepEqual(active.get('user-1'), activeBefore)
    assert.equal(chunks.all().length, 4)
    assert.equal(vectors.all().length, 4)
  })
})
async function waitForTerminal(index: SemanticIndexService, userId = 'user-1') {
  for (let attempt = 0; attempt < 5000; attempt += 1) {
    const status = await index.status(userId)
    if (status.state !== 'building') {
      return status
    }
    await delay(1)
  }
  assert.fail('background job did not reach terminal state')
}

async function rebuild(index: SemanticIndexService, userId = 'user-1') {
  assert.equal((await index.rebuild(userId)).state, 'building')
  return waitForTerminal(index, userId)
}

describe('semantic index', () => {
  it('keeps a deployment-default index ready across database reopen and detects changed defaults', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machaira-default-index-'))
    const filename = join(dir, 'machaira.sqlite')
    const key = randomBytes(32)
    const upstream = await listen(async (request, response) => {
      assert.equal(request.headers.authorization, undefined)
      sendVectors(response, (await requestBody(request)).input)
    })
    const descriptor = {
      source: 'external' as const, engine: 'tei', baseUrl: `${upstream.baseUrl}/`,
      model: 'minilm', batchSize: 16
    }
    let db = openDatabase(filename)
    try {
      seedUser(db)
      let providers = new EmbeddingProviderService(db, new SecretStore(db, key), descriptor)
      const initial = new SemanticIndexService(db, providers, sources)
      try { assert.equal((await rebuild(initial)).state, 'ready') } finally { await initial.stop() }
      db.close()
      db = openDatabase(filename)
      providers = new EmbeddingProviderService(db, new SecretStore(db, key), { ...descriptor, baseUrl: upstream.baseUrl })
      const index = new SemanticIndexService(db, providers, sources)
      assert.equal((await index.status('user-1')).state, 'ready')
      assert.equal((await index.search('user-1', { query: 'love', modules: ['WEB'] })).length, 3)
      const changed = new EmbeddingProviderService(db, new SecretStore(db, key), { ...descriptor, model: 'different-model' })
      assert.equal((await new SemanticIndexService(db, changed, sources).status('user-1')).state, 'stale')
      providers.remove('user-1')
      db.close()
      db = openDatabase(filename)
      providers = new EmbeddingProviderService(db, new SecretStore(db, key), descriptor)
      assert.equal(providers.get('user-1'), null)
      assert.equal((await new SemanticIndexService(db, providers, sources).status('user-1')).state, 'unconfigured')
      assert.throws(() => providers.credentials('user-1'), /Configure an embedding provider/)
    } finally {
      db.close()
      await upstream.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('owns the rebuild lock before awaiting sources and releases it after failure', async () => {
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    providers.save('user-1', { kind: 'local', baseUrl: 'https://provider.invalid/v1', model: 'test' })
    let rejectSources!: (error: Error) => void
    let sourceCalls = 0
    const blockedSources = new Promise<Awaited<ReturnType<SemanticSources['installed']>>>(
      (_resolve, reject) => { rejectSources = reject }
    )
    const index = new SemanticIndexService(db, providers, {
      ...sources,
      installed() { sourceCalls += 1; return blockedSources }
    })
    try {
      const first = index.rebuild('user-1')
      await assert.rejects(index.rebuild('user-1'), /already running/)
      assert.equal(sourceCalls, 1)
      rejectSources(new Error('source failure'))
      await assert.rejects(first, /source failure/)
      // A retry reaches source discovery rather than encountering a leaked lock.
      await assert.rejects(index.rebuild('user-1'), /source failure/)
      assert.equal(sourceCalls, 2)
    } finally {
      await index.stop()
      db.close()
    }
  })

  it('keeps a never-configured account unconfigured without a failure after a rejected manual start', async () => {
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    const index = new SemanticIndexService(db, providers, sources)
    const app = Fastify()
    try {
      app.addHook('onRequest', async (request) => {
        request.authUser = { id: 'user-1', username: 'Owner', role: 'admin', mustChangePassword: false, setupCompleted: true }
      })
      await registerSemantic(app, providers, index)
      const assertUnconfigured = async () => {
        const response = await app.inject('/api/semantic-index')
        assert.equal(response.statusCode, 200)
        const { index: status } = response.json()
        assert.equal(status.state, 'unconfigured')
        assert.equal(status.lastError, null)
        assert.equal(status.lastErrorAt, null)
        assert.equal(status.job, null)
      }
      await assertUnconfigured()
      const manual = await app.inject({ method: 'POST', url: '/api/semantic-index/rebuild' })
      assert.equal(manual.statusCode, 409)
      assert.deepEqual(manual.json(), { error: 'Configure an embedding provider in Settings first' })
      await assertUnconfigured()
      assert.deepEqual(db.prepare('SELECT status FROM semantic_index_runs').all(), [])
    } finally {
      await index.stop()
      await app.close()
      db.close()
    }
  })

  it('releases the lock after unconfigured, empty-corpus, and cancelled setup', async () => {
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    let eligible = false
    const index = new SemanticIndexService(db, providers, { ...sources, async installed() { return eligible ? sources.installed() : [] }, async chapter() { await delay(20); return [] } })
    try {
      await assert.rejects(index.rebuild('user-1'), /Configure an embedding provider/)
      providers.save('user-1', { kind: 'local', baseUrl: 'https://provider.invalid/v1', model: 'test' })
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await assert.rejects(index.rebuild('user-1'), /Install a public-domain corpus/)
      }
      eligible = true
      await index.rebuild('user-1')
      assert.equal((await index.cancel('user-1')).lastError, 'Cancelled. No index has been built yet.')
      eligible = false
      await assert.rejects(index.rebuild('user-1'), /Install a public-domain corpus/)
    } finally {
      await index.stop()
      db.close()
    }
  })

  it('filters module kind and apocryphal books before semantic top-k ranking', async () => {
    const upstream = await listen(async (request, response) => {
      const body = await requestBody(request)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: body.input.map((text, index) => ({
        index, embedding: /love/i.test(text) ? [1, 0] : [0, 1]
      })) }))
    })
    const scopedSources: SemanticSources = {
      ...sources,
      async installed() {
        const [bible] = await sources.installed()
        return [bible, { ...bible, id: 'Local:Ancient', name: 'Ancient', type: 'GENBOOK', kind: 'general-book', collection: 'ancient-writings' }]
      },
      async books() {
        return [{ code: 'John', name: 'John', section: 'nt', chapters: 1 }, { code: 'Tob', name: 'Tobit', section: 'apocrypha', chapters: 1 }]
      },
      async chapter(module, book) {
        return [{ module, book, bookName: book, chapter: 1, verse: 1, content: book === 'John' ? 'Love' : 'Other words' }]
      },
      async generalBookEntries() { return [{ key: 'Entry', title: 'Entry', content: 'Other words' }] }
    }
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'test' })
    const index = new SemanticIndexService(db, providers, scopedSources)
    try {
      await rebuild(index)
      const query = { query: 'love', modules: ['WEB', 'Ancient'], limit: 1 }
      const all = await index.search('user-1', query)
      assert.equal(all[0].kind, 'scripture')
      const apocrypha = await index.search('user-1', { ...query, scope: 'apocrypha' })
      assert.equal(apocrypha.length, 1)
      assert.equal(apocrypha[0].kind, 'scripture')
      if (apocrypha[0].kind === 'scripture') assert.equal(apocrypha[0].book, 'Tob')
      const ancient = await index.search('user-1', { ...query, scope: 'ancient-writings' })
      assert.equal(ancient[0].kind, 'general-book')
      assert.deepEqual(await index.search('user-1', { ...query, modules: ['Ancient'], scope: 'scripture' }), [])
      await assert.rejects(index.search('user-1', { ...query, scope: 'invalid' }), /Invalid search scope/)
    } finally {
      await index.stop()
      db.close()
      await upstream.close()
    }
  })

  it('uses the same cosine ranking and distances for unequal-magnitude apocryphal vectors', async (t) => {
    const scopedSources: SemanticSources = {
      ...sources,
      async installed() {
        const [bible] = await sources.installed()
        return [bible, { ...bible, id: 'Local:Ancient', name: 'Ancient', type: 'GENBOOK', kind: 'general-book', collection: 'ancient-writings' }]
      },
      async books() {
        return [{ code: 'John', name: 'John', section: 'nt', chapters: 1 }, { code: 'Tob', name: 'Tobit', section: 'apocrypha', chapters: 1 }]
      },
      async chapter(module, book) {
        const texts = book === 'Tob' ? ['Aligned passage', 'Diagonal passage'] : ['Canonical passage']
        return texts.map((content, index) => ({ module, book, bookName: book, chapter: 1, verse: index + 1, content }))
      },
      async generalBookEntries() { return [{ key: 'Entry', title: 'Entry', content: 'Ancient passage' }] }
    }
    const fixture = await jobFixture(t, (inputs, response) => {
      sendEmbeddingData(response, inputs.map((text, index) => ({
        index, embedding: text.endsWith('Aligned passage') ? [10, 0] : text.endsWith('Diagonal passage') ? [1, 1] : [1, 0]
      })))
    }, scopedSources)
    const index = fixture.service()
    assert.equal((await rebuild(index)).state, 'ready')
    const query = { query: 'query', modules: ['WEB', 'Ancient'] }
    const ordinary = await index.search('user-1', { ...query, limit: 10 })
    const scoped = await index.search('user-1', { ...query, scope: 'apocrypha', limit: 2 })
    assert.equal(scoped.length, 2)
    assert.deepEqual(scoped.map((hit) => hit.content), ['Aligned passage', 'Diagonal passage'])
    for (const hit of scoped) {
      const match = ordinary.find((candidate) => candidate.content === hit.content)
      assert.ok(match)
      assert.ok(Math.abs(hit.distance - match.distance) < 1e-6)
    }
    assert.ok(Math.abs(scoped[0].distance) < 1e-6)
    assert.ok(Math.abs(scoped[1].distance - (1 - 1 / Math.sqrt(2))) < 1e-6)
    const top = await index.search('user-1', { ...query, scope: 'apocrypha', limit: 1 })
    assert.deepEqual(top, [scoped[0]])
  })

  it('isolates embedding configuration and never exposes or stores plaintext keys', () => {
    const db = openDatabase(':memory:')
    seedUser(db)
    db.prepare(`
      INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
      VALUES ('user-2', 'Reader', 'reader', 'hash', 'member', 2)
    `).run()
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    try {
      const saved = providers.save('user-1', {
        kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1',
        model: 'text-embedding-example', batchSize: 17, apiKey: 'plaintext-embedding-secret'
      })
      assert.deepEqual(saved, {
        kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1',
        model: 'text-embedding-example', batchSize: 17, hasApiKey: true
      })
      assert.throws(() => providers.save('user-1', {
        kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1',
        model: 'text-embedding-example', batchSize: 0
      }), /integer between 1 and 64/)
      assert.throws(() => providers.save('user-1', {
        kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1',
        model: 'text-embedding-example', batchSize: 32.5
      }), /integer between 1 and 64/)
      const retained = providers.save('user-1', {
        kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1',
        model: 'text-embedding-example'
      })
      assert.equal(retained.batchSize, 17)
      assert.equal(providers.get('user-2'), null)
      const row = db.prepare(`
        SELECT ciphertext FROM user_secrets WHERE user_id = 'user-1' AND name = 'embedding-provider-api-key'
      `).get() as { ciphertext: Buffer }
      assert.equal(row.ciphertext.includes(Buffer.from('plaintext-embedding-secret')), false)
    } finally {
      db.close()
    }
  })

  it('stores per-user provider settings, rebuilds staged vectors, and ranks by meaning', async () => {
    let fail = false
    let embeddingRequests = 0
    const upstream = await listen(async (request, response) => {
      embeddingRequests += 1
      assert.equal(request.url, '/v1/embeddings')
      if (fail) {
        response.writeHead(503, { 'content-type': 'application/json' })
        response.end('{"error":"offline"}')
        return
      }
      const body = await requestBody(request)
      const data = body.input.map((input, index) => ({
        index,
        embedding: /love/i.test(input) ? [1, 0] : /grace/i.test(input) ? [0, 1] : [-1, 0]
      }))
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data }))
    })
    const db = openDatabase(':memory:')
    seedUser(db)
    db.prepare(`
      INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
      VALUES ('user-2', 'Reader', 'reader', 'hash', 'member', 2)
    `).run()
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    const index = new SemanticIndexService(db, providers, sources, { retryBackoffMs: [0, 0, 0] })
    try {
      assert.deepEqual(await index.status('user-1'), {
        state: 'unconfigured', chunkCount: 0, summary: null, modules: [], model: null,
        updatedAt: null, lastError: null, lastErrorAt: null, staleReason: null, nextManualRebuildAt: null, job: null
      })
      providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny' })
      const built = await rebuild(index)
      assert.equal(built.state, 'ready')
      assert.equal(built.chunkCount, 3)
      assert.deepEqual(built.modules, ['WEB'])
      assert.equal(built.job, null)
      assert.equal(embeddingRequests, 1)

      const hits = await index.search('user-1', { query: 'teachings about love', modules: ['WEB'], limit: 2 })
      assert.equal(hits.length, 2)
      assert.equal(hits[0].verse, 1)
      assert.equal(hits[0].distance, 0)

      const beforeNeighbors = embeddingRequests
      const neighbors = await index.neighbors('user-1', {
        module: 'WEB', book: 'John', chapter: 1, verseStart: 1, verseEnd: 1
      }, 2)
      assert.equal(neighbors.state, 'ready')
      assert.deepEqual(neighbors.results.map((hit) => hit.verse), [2, 3])
      assert.equal(embeddingRequests, beforeNeighbors, 'stored vectors should avoid an upstream request')

      providers.save('user-2', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny' })
      const isolated = await index.neighbors('user-2', {
        module: 'WEB', book: 'John', chapter: 1, verseStart: 1, verseEnd: 1
      })
      assert.deepEqual(isolated, { state: 'empty', results: [] })

      fail = true
      assert.equal((await rebuild(index)).lastError, HTTP_UNAVAILABLE)
      const preserved = await index.status('user-1')
      assert.equal(preserved.state, 'ready')
      assert.equal(preserved.chunkCount, 3)
      assert.equal(preserved.lastError, HTTP_UNAVAILABLE)
      assert.deepEqual(db.prepare("SELECT error_code FROM semantic_index_runs WHERE status = 'failed'").all(), [{ error_code: 'provider_http_503' }])
    } finally {
      await index.stop()
      db.close()
      await upstream.close()
    }
  })

  it('indexes Generic Book entries only after a non-public-domain license opt-in', async () => {
    const upstream = await listen(async (request, response) => {
      const body = await requestBody(request)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: body.input.map((input, index) => ({
        index, embedding: /watchers/i.test(input) ? [1, 0] : [0, 1]
      })) }))
    })
    const generalSources: SemanticSources = {
      async installed() {
        return [{
          id: 'Local import:Ancient', name: 'Ancient', type: 'GENBOOK',
          description: 'Ancient writing', language: 'en', distributionLicense: 'CC BY-SA',
          hasStrongs: false, hasGreekStrongsKeys: false, hasHebrewStrongsKeys: false,
          hasFootnotes: false, hasHeadings: false, hasRedLetterWords: false,
          hasCrossReferences: false, locked: false, installed: true, kind: 'general-book',
          collection: 'ancient-writings', coverage: [], coverageSource: 'live',
          format: 'standalone', coverageSummary: 'Standalone ancient writing',
          aiEligibility: 'review-required'
        }]
      },
      async books() { return [] },
      async chapter() { return [] },
      async generalBookEntries() {
        return [
          { key: '/Ancient/Watchers', title: 'Watchers', content: 'The watchers gathered.', depth: 1 },
          { key: '/Ancient/Journey', title: 'Journey', content: 'A distant journey.', depth: 1 }
        ]
      }
    }
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    const index = new SemanticIndexService(db, providers, generalSources)
    try {
      providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny' })
      await assert.rejects(index.rebuild('user-1'), /enable an installed module/)
      assert.throws(() => index.setCorpusPreference('user-1', {
        module: 'Ancient', enabled: true, licenseAcknowledged: false
      }), /Acknowledge the module license/)
      index.setCorpusPreference('user-1', {
        module: 'Ancient', enabled: true, licenseAcknowledged: true
      })
      const built = await rebuild(index)
      assert.equal(built.chunkCount, 2)
      const [hit] = await index.search('user-1', { query: 'watchers', modules: ['Ancient'] })
      assert.equal(hit.kind, 'general-book')
      if (hit.kind === 'general-book') {
        assert.equal(hit.key, '/Ancient/Watchers')
        assert.equal(hit.title, 'Watchers')
      }
    } finally {
      await index.stop()
      db.close()
      await upstream.close()
    }
  })

  it('marks an index stale after embedding configuration changes', async () => {
    const upstream = await listen(async (request, response) => {
      const body = await requestBody(request)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: body.input.map((_input, index) => ({ index, embedding: [1, 0] })) }))
    })
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    const index = new SemanticIndexService(db, providers, sources)
    try {
      providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'first' })
      await rebuild(index)
      providers.save('user-1', {
        kind: 'local', baseUrl: upstream.baseUrl, model: 'first', batchSize: 16
      })
      assert.equal((await index.status('user-1')).state, 'ready')
      providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'second' })
      assert.equal((await index.status('user-1')).state, 'stale')
      await assert.rejects(
        index.search('user-1', { query: 'love', modules: ['WEB'] }),
        /stale/
      )
    } finally {
      await index.stop()
      db.close()
      await upstream.close()
    }
  })

  it('uses the configured provider batch size across a multi-batch rebuild', async () => {
    const requestSizes: number[] = []
    const processedAtRequest: number[] = []
    const upstream = await listen(async (request, response) => {
      const body = await requestBody(request)
      requestSizes.push(body.input.length)
      processedAtRequest.push((await index.status('user-1')).job!.processed)
      sendVectors(response, body.input)
    })
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    const index = new SemanticIndexService(db, providers, generatedSources(70))
    try {
      providers.save('user-1', {
        kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 20
      })
      const built = await rebuild(index)
      assert.equal(built.chunkCount, 70)
      assert.deepEqual(requestSizes, [20, 20, 20, 10])
      assert.deepEqual(processedAtRequest, [0, 20, 40, 60])
    } finally {
      await index.stop()
      db.close()
      await upstream.close()
    }
  })

  for (const failure of ['timeout', 'body timeout'] as const) {
    it(`retries ${failure}, then halves an odd batch and continues without losing or duplicating inputs`, async (t) => {
      const delays = recordRetryDelays(t)
      const originalTimeout = AbortSignal.timeout.bind(AbortSignal)
      t.mock.method(AbortSignal, 'timeout', () => originalTimeout(100))
      const requestSizes: number[] = []
      const processedAtRequest: number[] = []
      const completedInputs: string[] = []
      const upstream = await listen(async (request, response) => {
        const body = await requestBody(request)
        requestSizes.push(body.input.length)
        processedAtRequest.push((await index.status('user-1')).job!.processed)
        if (requestSizes.length <= 4) {
          if (failure === 'timeout') return // No headers: exercise fetch's timeout path.
          if (failure === 'body timeout') {
            response.writeHead(200, { 'content-type': 'application/json' })
            response.write('{"data":[') // Headers arrive, but the body never finishes.
            return
          }
        }
        completedInputs.push(...body.input)
        sendVectors(response, body.input)
      })
      const db = openDatabase(':memory:')
      seedUser(db)
      const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
      const index = new SemanticIndexService(db, providers, generatedSources(11))
      try {
        providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 5 })
        const built = await rebuild(index)
        assert.equal(built.state, 'ready')
        assert.equal(built.chunkCount, 11)
        assert.deepEqual(requestSizes, [5, 5, 5, 5, 2, 2, 1, 2, 2, 2])
        assert.deepEqual(delays, [2000, 8000, 30000])
        assert.deepEqual(completedInputs, Array.from({ length: 11 }, (_, i) => `John 1:${i + 1}\nGenerated verse ${i + 1}.`))
        assert.deepEqual(processedAtRequest, [0, 0, 0, 0, 0, 0, 0, 5, 7, 9])
        assert.equal(providers.get('user-1')?.batchSize, 5, 'reduction must only affect this run')
      } finally {
        await index.stop()
        db.close()
        await upstream.close()
      }
    })
  }

  for (const status of [429, 502]) {
    it(`recovers from ${status} within the retry budget without reducing the batch size`, async (t) => {
      const delays = recordRetryDelays(t)
      const requestSizes: number[] = []
      const upstream = await listen(async (request, response) => {
        const body = await requestBody(request)
        requestSizes.push(body.input.length)
        if (requestSizes.length <= 2) {
          response.writeHead(status)
          response.end('temporary gateway failure')
        } else sendVectors(response, body.input)
      })
      const db = openDatabase(':memory:')
      seedUser(db)
      const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
      const index = new SemanticIndexService(db, providers, generatedSources(9))
      try {
        providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 4 })
        assert.equal((await rebuild(index)).chunkCount, 9)
        assert.deepEqual(requestSizes, [4, 4, 4, 4, 1])
        assert.deepEqual(delays, [2000, 8000])
      } finally {
        await index.stop()
        db.close()
        await upstream.close()
      }
    })
  }

  for (const status of [429, 500, 503, 599]) {
    it(`exhausts ${status} retries without splitting, removes staged data and preserves the active index`, async (t) => {
      const delays = recordRetryDelays(t)
      let failing = false
      const requestSizes: number[] = []
      const upstream = await listen(async (request, response) => {
        const body = await requestBody(request)
        requestSizes.push(body.input.length)
        // Stage one successful batch in the replacement run before the outage.
        if (failing && requestSizes.length > 1) {
          response.writeHead(status)
          // Even misleading batch-limit text in a 429/5xx must not cause splitting.
          response.end('provider offline: maximum batch size 1')
        } else sendVectors(response, body.input)
      })
      const db = openDatabase(':memory:')
      seedUser(db)
      const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
      const index = new SemanticIndexService(db, providers, generatedSources(9))
      try {
        providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 4 })
        await rebuild(index)
        const activeBefore = db.prepare('SELECT * FROM semantic_active_indexes').all()
        const chunksBefore = db.prepare('SELECT * FROM semantic_chunks ORDER BY id').all()
        const vectorsBefore = db.prepare('SELECT * FROM semantic_vectors_d2 ORDER BY chunk_id').all()
        failing = true
        requestSizes.length = 0
        assert.equal((await rebuild(index)).lastError, expectedHttpFailure(status))
        assert.deepEqual(requestSizes, [4, 4, 4, 4, 4])
        assert.deepEqual(delays, [2000, 8000, 30000])
        assert.deepEqual(db.prepare('SELECT * FROM semantic_active_indexes').all(), activeBefore)
        assert.deepEqual(db.prepare('SELECT * FROM semantic_chunks ORDER BY id').all(), chunksBefore)
        assert.deepEqual(db.prepare('SELECT * FROM semantic_vectors_d2 ORDER BY chunk_id').all(), vectorsBefore)
        const failed = db.prepare("SELECT chunk_count FROM semantic_index_runs WHERE status = 'failed'").all()
        assert.deepEqual(failed, [{ chunk_count: 0 }])
        const indexStatus = await index.status('user-1')
        assert.equal(indexStatus.state, 'ready')
        assert.equal(indexStatus.chunkCount, 9)
        assert.equal(indexStatus.lastError, expectedHttpFailure(status))
        assert.deepEqual(db.prepare("SELECT error_code FROM semantic_index_runs WHERE status = 'failed'").all(), [{ error_code: `provider_http_${status}` }])
        failing = false
        assert.equal((await index.search('user-1', { query: 'love', modules: ['WEB'] })).length, 9)
        // Advance past the two admitted manual starts; a leaked lock would still reject.
        db.prepare('UPDATE semantic_manual_starts SET started_at = ?').run(Date.now() - 3600001)
        assert.equal((await rebuild(index)).state, 'ready')
      } finally {
        await index.stop()
        db.close()
        await upstream.close()
      }
    })
  }

  const retryNow = Date.UTC(2030, 0, 1)
  for (const status of [429, 503]) {
    for (const [name, header, expectedDelay] of [
      ['missing', undefined, 2000],
      ['zero', '0', 2000],
      ['seconds', '2', 2000],
      ['at cap', '30', 30_000],
      ['above cap', '31', 30_000],
      ['overflowing seconds', '9'.repeat(400), 30_000],
      ['negative', '-1', 2000],
      ['fractional', '1.5', 2000],
      ['exponent', '1e3', 2000],
      ['empty', '', 2000],
      ['invalid date', 'not a date', 2000],
      ['future date', new Date(retryNow + 5000).toUTCString(), 5000],
      ['capped date', new Date(retryNow + 60_000).toUTCString(), 30_000],
      ['past date', new Date(retryNow - 5000).toUTCString(), 2000]
    ] as const) {
      it(`handles ${name} Retry-After on ${status} without splitting or exceeding the retry budget`, async (t) => {
        t.mock.method(Date, 'now', () => retryNow)
        const delays = recordRetryDelays(t)
        const requestSizes: number[] = []
        const upstream = await listen(async (request, response) => {
          const body = await requestBody(request)
          requestSizes.push(body.input.length)
          assert.equal((await index.status('user-1')).job?.processed, 0, 'failed batch must not advance progress')
          // The next response omits Retry-After: a previous value must not stick.
          response.writeHead(status, requestSizes.length === 1 && header !== undefined
            ? { 'retry-after': header } : {})
          response.end('unavailable')
        })
        const db = openDatabase(':memory:')
        seedUser(db)
        const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
        const index = new SemanticIndexService(db, providers, generatedSources(8))
        try {
          providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 8 })
          assert.equal((await rebuild(index)).lastError, expectedHttpFailure(status))
          assert.deepEqual(db.prepare("SELECT error_code FROM semantic_index_runs WHERE status = 'failed'").all(), [{ error_code: `provider_http_${status}` }])
          assert.deepEqual(requestSizes, [8, 8, 8, 8])
          assert.deepEqual(delays, [expectedDelay, 8000, 30000])
          assert.equal((await index.status('user-1')).state, 'error')
          assert.deepEqual(db.prepare('SELECT * FROM semantic_chunks').all(), [])
        } finally {
          await index.stop()
          db.close()
          await upstream.close()
        }
      })
    }
  }

  for (const failure of ['timeout', 'body timeout'] as const) {
    it(`bounds permanent ${failure} at batch size 8 to exactly 16 requests and skips all sibling batches`, async (t) => {
      const delays = recordRetryDelays(t)
      const originalTimeout = AbortSignal.timeout.bind(AbortSignal)
      t.mock.method(AbortSignal, 'timeout', () => originalTimeout(100))
      const requestedInputs: string[][] = []
      const upstream = await listen(async (request, response) => {
        requestedInputs.push((await requestBody(request)).input)
        assert.equal((await index.status('user-1')).job?.processed, 0, 'failed batch must not advance progress')
        if (failure === 'body timeout') {
          response.writeHead(200, { 'content-type': 'application/json' })
          response.write('{"data":[')
        }
        // Permanently stall every request, including singletons.
      })
      const db = openDatabase(':memory:')
      seedUser(db)
      const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
      const index = new SemanticIndexService(db, providers, generatedSources(16))
      try {
        providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 8 })
        assert.match((await rebuild(index)).lastError ?? '', /timed out/)
        assert.equal(requestedInputs.length, 16, '4 attempts * 4 sizes; the first failing child stops recursion')
        assert.deepEqual(requestedInputs.map((inputs) => inputs.length), [8, 8, 8, 8, 4, 4, 4, 4, 2, 2, 2, 2, 1, 1, 1, 1])
        for (const inputs of requestedInputs) {
          assert.deepEqual(inputs, requestedInputs[0].slice(0, inputs.length), 'only the first child may run')
        }
        assert.deepEqual(delays, [2000, 8000, 30000, 2000, 8000, 30000, 2000, 8000, 30000, 2000, 8000, 30000])
        assert.equal((await index.status('user-1')).state, 'error')
        assert.deepEqual(db.prepare('SELECT * FROM semantic_chunks').all(), [])
      } finally {
        await index.stop()
        db.close()
        await upstream.close()
      }
    })
  }

  it('stops retrying immediately when cancelled during backoff', async () => {
    let cancellation: Promise<unknown> | undefined
    let requests = 0
    const upstream = await listen(async (request, response) => {
      await requestBody(request)
      requests += 1
      response.writeHead(429, { 'retry-after': '120' })
      response.end('rate limited')
      setTimeout(() => { cancellation = index.cancel('user-1') }, 50)
    })
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    const index = new SemanticIndexService(db, providers, sources)
    try {
      providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny' })
      await index.rebuild('user-1')
      assert.match((await waitForTerminal(index)).lastError ?? '', /Cancelled/)
      await cancellation
      assert.equal(requests, 1)
      assert.equal((await index.status('user-1')).state, 'error')
      assert.deepEqual(db.prepare('SELECT * FROM semantic_chunks').all(), [])
    } finally {
      await index.stop()
      db.close()
      await upstream.close()
    }
  })

  it('reuses the minimum batch size for remaining inputs after repeated timeouts', async (t) => {
    recordRetryDelays(t)
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal)
    t.mock.method(AbortSignal, 'timeout', () => originalTimeout(100))
    const requestSizes: number[] = []
    const upstream = await listen(async (request, response) => {
      const body = await requestBody(request)
      requestSizes.push(body.input.length)
      if (body.input.length > 1) return // A provider that only completes singletons.
      sendVectors(response, body.input)
    })
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    const index = new SemanticIndexService(db, providers, generatedSources(7))
    try {
      providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 5 })
      assert.equal((await rebuild(index)).chunkCount, 7)
      assert.deepEqual(requestSizes, [5, 5, 5, 5, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1])
    } finally {
      await index.stop()
      db.close()
      await upstream.close()
    }
  })

  it('fails immediately on malformed vectors after a transient failure', async () => {
    let requests = 0
    const upstream = await listen(async (request, response) => {
      await requestBody(request)
      requests += 1
      response.writeHead(requests === 1 ? 500 : 200)
      response.end(requests === 1 ? 'temporary failure' : '{"data":[{"embedding":[null]}]}')
    })
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    const index = new SemanticIndexService(db, providers, generatedSources(1), { retryBackoffMs: [0, 0, 0] })
    try {
      providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 1 })
      assert.match((await rebuild(index)).lastError ?? '', /non-numeric vector/)
      assert.equal(requests, 2)
      assert.equal((await index.status('user-1')).state, 'error')
    } finally {
      await index.stop()
      db.close()
      await upstream.close()
    }
  })

  it('reduces a rejected 64-input batch to the reported limit and continues at 32', async () => {
    const requestSizes: number[] = []
    const processedAtRequest: number[] = []
    const upstream = await listen(async (request, response) => {
      const body = await requestBody(request)
      requestSizes.push(body.input.length)
      processedAtRequest.push((await index.status('user-1')).job!.processed)
      if (body.input.length > 32) {
        response.writeHead(422, { 'content-type': 'text/plain' })
        response.end('batch size 64 > maximum allowed batch size 32')
        return
      }
      sendVectors(response, body.input)
    })
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    const index = new SemanticIndexService(db, providers, generatedSources(70))
    try {
      providers.save('user-1', {
        kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 64
      })
      const built = await rebuild(index)
      assert.equal(built.state, 'ready')
      assert.equal(built.chunkCount, 70)
      assert.deepEqual(requestSizes, [64, 32, 32, 6])
      assert.deepEqual(processedAtRequest, [0, 0, 0, 64])
    } finally {
      await index.stop()
      db.close()
      await upstream.close()
    }
  })

  it('rejects inconsistent vector dimensions across adaptive sub-batches', async () => {
    let acceptedBatches = 0
    const upstream = await listen(async (request, response) => {
      const body = await requestBody(request)
      if (body.input.length > 32) {
        response.writeHead(422, { 'content-type': 'text/plain' })
        response.end('maximum allowed batch size 32')
        return
      }
      acceptedBatches += 1
      const embedding = acceptedBatches === 1 ? [1, 0] : [1, 0, 0]
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        data: body.input.map((_input, index) => ({ index, embedding }))
      }))
    })
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    const index = new SemanticIndexService(db, providers, generatedSources(64))
    try {
      providers.save('user-1', {
        kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 64
      })
      assert.match((await rebuild(index)).lastError ?? '', /dimension changed within a retried batch/)
      assert.equal((await index.status('user-1')).state, 'error')
    } finally {
      await index.stop()
      db.close()
      await upstream.close()
    }
  })

  it('cancels during an adaptive retry without sending further sub-batches', async () => {
    const requestSizes: number[] = []
    let cancellation: Promise<unknown> | undefined
    const upstream = await listen(async (request, response) => {
      const body = await requestBody(request)
      requestSizes.push(body.input.length)
      if (body.input.length === 64) {
        response.writeHead(422, { 'content-type': 'text/plain' })
        response.end('maximum allowed batch size 32')
        return
      }
      cancellation = index.cancel('user-1')
      await delay(20)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"data":[]}')
    })
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    const index = new SemanticIndexService(db, providers, generatedSources(64))
    try {
      providers.save('user-1', {
        kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 64
      })
      await index.rebuild('user-1')
      assert.match((await waitForTerminal(index)).lastError ?? '', /Cancelled/)
      await cancellation
      assert.deepEqual(requestSizes, [64, 32])
      assert.equal((await index.status('user-1')).state, 'error')
    } finally {
      await index.stop()
      db.close()
      await upstream.close()
    }
  })

  it('does not retry a non-batch-related 422 response', async () => {
    let requests = 0
    const upstream = await listen(async (request, response) => {
      await requestBody(request)
      requests += 1
      response.writeHead(422, { 'content-type': 'application/json' })
      response.end('{"error":"model is unavailable"}')
    })
    const db = openDatabase(':memory:')
    seedUser(db)
    const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
    const index = new SemanticIndexService(db, providers, generatedSources(70))
    try {
      providers.save('user-1', {
        kind: 'local', baseUrl: upstream.baseUrl, model: 'missing', batchSize: 64
      })
      assert.equal((await rebuild(index)).lastError, HTTP_REJECTED)
      assert.deepEqual(db.prepare("SELECT error_code FROM semantic_index_runs WHERE status = 'failed'").all(), [{ error_code: 'provider_http_422' }])
      assert.equal(requests, 1)
    } finally {
      await index.stop()
      db.close()
      await upstream.close()
    }
  })
})

describe('semantic provider migration', () => {
  it('upgrades schema v4 provider rows with the conservative batch default', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machaira-semantic-migration-'))
    const filename = join(dir, 'machaira.sqlite')
    const old = new Database(filename)
    old.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      INSERT INTO schema_migrations VALUES (4, 1);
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
      CREATE TABLE embedding_provider_configs (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('openai-compatible', 'local')),
        base_url TEXT NOT NULL,
        model TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO embedding_provider_configs
        VALUES ('user-1', 'local', 'http://localhost:11434/v1', 'tiny', 1);
    `)
    old.close()

    const db = openDatabase(filename)
    try {
      const version = db.prepare('SELECT MAX(version) AS version FROM schema_migrations')
        .get() as { version: number }
      const provider = db.prepare(`
        SELECT batch_size FROM embedding_provider_configs WHERE user_id = 'user-1'
      `).get() as { batch_size: number }
      assert.equal(version.version, 21)
      assert.equal(provider.batch_size, 32)
    } finally {
      db.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})

it('computes map centroid distances from stored Scripture only, with missing data, stale configuration, and account isolation', async () => {
  let embeddingRequests = 0
  const upstream = await listen(async (request, response) => {
    embeddingRequests++
    const body = await requestBody(request)
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ data: body.input.map((_value, index) => ({ index, embedding: index === 0 ? [1, 0] : index === 1 ? [0, 1] : [-1, 0] })) }))
  })
  const db = openDatabase(':memory:')
  seedUser(db)
  const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
  const index = new SemanticIndexService(db, providers, sources)
  const nodes = [
    { id: 'one', book: 'John', chapter: 1, verse: 1, label: 'John 1:1' },
    { id: 'two', book: 'John', chapter: 1, verse: 2, label: 'John 1:2' },
    { id: 'missing', book: 'Gen', chapter: null, verse: null, label: 'Genesis' }
  ]
  const sample = { source: 'John.1.1', target: 'John.1.2' }
  const edges = [{ source: 'one', target: 'two', count: 1, sample }, { source: 'one', target: 'missing', count: 1, sample }]
  try {
    assert.deepEqual(await index.mapDistances('user-1', 'WEB', nodes, edges), { state: 'unconfigured', distances: [null, null] })
    providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny' })
    assert.deepEqual(await index.mapDistances('user-1', 'WEB', nodes, edges), { state: 'empty', distances: [null, null] })
    await rebuild(index)
    const before = embeddingRequests
    const result = await index.mapDistances('user-1', 'WEB', nodes, edges)
    assert.equal(result.state, 'ready')
    assert.ok(Math.abs(result.distances[0]! - Math.sqrt(2)) < 0.00001)
    assert.equal(result.distances[1], null)
    const merged = await index.mapDistances('user-1', 'WEB', [nodes[0], { ...nodes[0], id: 'two' }], edges)
    assert.equal(merged.distances[0], 0, 'merged canonical verses must both receive their translation vector')
    assert.deepEqual((await index.mapDistances('user-1', 'not-indexed', nodes, edges)).distances, [null, null])
    assert.deepEqual((await index.mapDistances('another-user', 'WEB', nodes, edges)).distances, [null, null])
    const centroid = await index.mapDistances('user-1', 'WEB', [nodes[0], { id: 'two', book: 'John', chapter: null, verse: null, label: 'John' }], edges)
    // The verse node consumes verse 1; the remaining book aggregate has mean [-0.5, 0.5].
    assert.ok(Math.abs(centroid.distances[0]! - Math.sqrt(2.5)) < 0.00001)
    assert.equal(embeddingRequests, before, 'map similarity must never invoke the embedding provider')
    const chunk = db.prepare('SELECT id FROM semantic_chunks WHERE verse = 2').get() as { id: number }
    db.prepare('DELETE FROM semantic_vectors_d2 WHERE chunk_id = ?').run(BigInt(chunk.id))
    assert.deepEqual((await index.mapDistances('user-1', 'WEB', nodes, edges)).distances, [null, null])
    providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'changed' })
    assert.deepEqual(await index.mapDistances('user-1', 'WEB', nodes, edges), { state: 'stale', distances: [null, null] })
  } finally { await index.stop(); db.close(); await upstream.close() }
})

async function jobFixture(t: TestContext, handler: (inputs: string[], response: ServerResponse) => void | Promise<void>, corpus: SemanticSources = sources) {
  const upstream = await listen(async (request, response) => handler((await requestBody(request)).input, response))
  const db = openDatabase(':memory:')
  seedUser(db)
  const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
  providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 2 })
  const log: unknown[] = []
  const services: SemanticIndexService[] = []
  const apps: ReturnType<typeof Fastify>[] = []
  const service = () => {
    const index = new SemanticIndexService(db, providers, corpus, { retryBackoffMs: [0, 0, 0], logError: (e) => log.push(e) })
    services.push(index)
    return index
  }
  const routes = async (index: SemanticIndexService) => {
    const app = Fastify()
    apps.push(app)
    app.addHook('onRequest', async (request) => {
      request.authUser = { id: 'user-1', username: 'Owner', role: 'admin', mustChangePassword: false, setupCompleted: true }
    })
    await registerSemantic(app, providers, index)
    return app
  }
  t.after(async () => {
    for (const index of services) await index.stop()
    for (const app of apps) await app.close()
    db.close()
    await upstream.close()
  })
  const active = () => (db.prepare('SELECT run_id FROM semantic_active_indexes WHERE user_id = ?').get('user-1') as { run_id: string } | undefined)?.run_id
  const building = () => (db.prepare("SELECT id FROM semantic_index_runs WHERE status = 'building'").get() as { id: string }).id
  const count = (table: 'semantic_chunks' | 'semantic_vectors_d2', id: string) => (db.prepare(`SELECT count(*) AS n FROM ${table} WHERE run_id = ?`).get(id) as { n: number }).n
  const get = async (app: ReturnType<typeof Fastify>) => {
    const response = await app.inject('/api/semantic-index')
    assert.equal(response.statusCode, 200)
    return response.json().index as Awaited<ReturnType<SemanticIndexService['status']>>
  }
  return { db, providers, upstream, service, routes, active, building, count, get, log }
}

async function until(check: () => boolean, message: string) {
  for (let i = 0; i < 2500; i++) {
    if (check()) return
    await delay(2)
  }
  assert.fail(message)
}

describe('semantic provider error redaction (#349)', () => {
  it('exposes only fixed error wording and stores a short code on failed rebuilds', async (t) => {
    const marker = 'fixture-private-provider-diagnostic'
    let failing = false
    const f = await jobFixture(t, (inputs, response) => {
      if (failing) {
        response.writeHead(422, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: marker }))
      } else sendVectors(response, inputs)
    })
    const index = f.service()
    const app = await f.routes(index)
    assert.equal((await rebuild(index)).state, 'ready')
    failing = true
    const message = HTTP_REJECTED
    await assert.rejects(requestEmbeddings(f.providers.credentials('user-1'), ['fixture query']), (error: unknown) => {
      assert.ok(error instanceof EmbeddingProviderError)
      assert.equal(error.message, message)
      assert.equal(error.code, 'provider_http_422')
      assert.equal(JSON.stringify(error).includes(marker), false)
      return true
    })
    const search = await app.inject({
      method: 'POST', url: '/api/semantic-search', payload: { query: 'love', modules: ['WEB'] }
    })
    assert.equal(search.statusCode, 502)
    assert.deepEqual(search.json(), { error: message })
    assert.equal(search.body.includes(marker), false)

    assert.equal((await app.inject({ method: 'POST', url: '/api/semantic-index/rebuild' })).statusCode, 202)
    await waitForTerminal(index)
    const status = await app.inject('/api/semantic-index')
    assert.equal(status.statusCode, 200)
    assert.equal(status.json().index.lastError, message)
    assert.equal(status.body.includes(marker), false)
    assert.deepEqual(f.db.prepare("SELECT error, error_code FROM semantic_index_runs WHERE status = 'failed'").all(), [
      { error: message, error_code: 'provider_http_422' }
    ])
    assert.deepEqual(f.log, [{ code: 'provider_http_422', message }])
    assert.equal(JSON.stringify(f.log).includes(marker), false)
    assert.equal(status.json().index.state, 'ready', 'preserve the previous working index')
  })

  it('logs unexpected rebuild failures privately while persisting and returning a fixed diagnostic', async (t) => {
    const failure = new Error('SQLITE_FULL: simulated disk exhaustion')
    const f = await jobFixture(t, (inputs, response) => sendVectors(response, inputs), {
      ...sources,
      async chapter() { throw failure }
    })
    const index = f.service()
    const app = await f.routes(index)
    assert.equal((await app.inject({ method: 'POST', url: '/api/semantic-index/rebuild' })).statusCode, 202)
    await waitForTerminal(index)
    const status = await app.inject('/api/semantic-index')
    const message = 'Index rebuild failed. Try again.'
    assert.equal(status.statusCode, 200)
    assert.equal(status.json().index.state, 'error')
    assert.equal(status.json().index.lastError, message)
    assert.equal(status.body.includes(failure.message), false)
    assert.deepEqual(f.db.prepare("SELECT error, error_code FROM semantic_index_runs WHERE status = 'failed'").all(), [
      { error: message, error_code: 'rebuild_failed' }
    ])
    assert.equal(f.log.length, 1)
    assert.equal(f.log[0], failure)
  })

  it('redacts old provider diagnostics when upgrading the v16 run schema', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'machaira-semantic-errors-'))
    const filename = join(dir, 'machaira.sqlite')
    try {
      const old = openDatabase(filename)
      seedUser(old)
      const columns = old.prepare('PRAGMA table_info(semantic_index_runs)').all() as { name: string }[]
      if (columns.some(column => column.name === 'checkpoint_json')) old.exec('ALTER TABLE semantic_index_runs DROP COLUMN checkpoint_json')
      if (columns.some(column => column.name === 'restart_status')) old.exec('ALTER TABLE semantic_index_runs DROP COLUMN restart_status')
      if (columns.some(column => column.name === 'error_code')) old.exec('ALTER TABLE semantic_index_runs DROP COLUMN error_code')
      old.exec('DROP TABLE hidden_scripture_translations; DROP TABLE pinned_scripture_translations; DROP TABLE shared_semantic_active_index; DROP TABLE shared_semantic_chunks; DROP TABLE shared_semantic_index_runs; DROP TABLE shared_semantic_manual_starts; DROP TABLE shared_corpus_module_preferences; DROP TABLE shared_embedding_provider; DROP TABLE study_partner_provider; DROP TABLE deployment_secrets; DELETE FROM schema_migrations WHERE version > 16')
      const insert = old.prepare(`INSERT INTO semantic_index_runs
        (id, user_id, provider_signature, module_signature, status, created_at, completed_at, error)
        VALUES (?, 'user-1', 'provider', 'modules', 'failed', 1, 2, ?)`)
      insert.run('legacy', 'Embedding provider rejected the request (422): fixture-private-provider-diagnostic')
      insert.run('cancelled', 'Cancelled. The previous index is still in use.')
      insert.run('unknown', 'Unexpected fixture-private-provider-diagnostic')
      old.close()

      const migrated = openDatabase(filename)
      try {
        assert.deepEqual(migrated.prepare('SELECT id, error, error_code, completed_at FROM semantic_index_runs ORDER BY id').all(), [
          { id: 'cancelled', error: 'Cancelled. The previous index is still in use.', error_code: 'cancelled_previous', completed_at: 2 },
          { id: 'legacy', error: HTTP_REJECTED, error_code: 'provider_http_422', completed_at: 2 },
          { id: 'unknown', error: 'Index rebuild failed. Try again.', error_code: 'rebuild_failed', completed_at: 2 }
        ])
      } finally { migrated.close() }
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})

describe('rebuild input limits (#346)', () => {
  it('counts empty and whitespace-only verses dropped by the real plain chapter reader', async (t) => {
    // Stub only the SWORD binding: exercise the real reader/filter and the
    // default semantic corpus wiring, without downloading a Bible module.
    t.mock.method(NodeSwordInterface.prototype, 'getAllLocalModules', (type: string) =>
      type === 'BIBLE' ? [{ name: 'WEB', distributionLicense: 'Public Domain' }] : [])
    t.mock.method(NodeSwordInterface.prototype, 'getBookList', () => ['John'])
    t.mock.method(NodeSwordInterface.prototype, 'getBookChapterCount', () => 1)
    const disableMarkup = t.mock.method(NodeSwordInterface.prototype, 'disableMarkup', () => {})
    const chapterText = t.mock.method(NodeSwordInterface.prototype, 'getChapterText',
      (module: string, book: string, chapter: number) => [
        { bibleBookShortTitle: book, verseNr: 1, content: ' First verse. ' },
        { bibleBookShortTitle: book, verseNr: 2, content: '' },
        { bibleBookShortTitle: book, verseNr: 3, content: ' \t\n  ' },
        { bibleBookShortTitle: book, verseNr: 4, content: 'Last verse.' },
        // SWORD may over-read a single-chapter book; these are not part of John.
        { bibleBookShortTitle: 'Acts', verseNr: 1, content: '' },
        { bibleBookShortTitle: 'Acts', verseNr: 2, content: 'Other book.' }
      ].map((verse) => ({ ...verse, moduleCode: module, chapter, absoluteVerseNr: verse.verseNr })))
    const expected = [
      { module: 'WEB', book: 'John', bookName: 'John', chapter: 1, verse: 1, content: 'First verse.' },
      { module: 'WEB', book: 'John', bookName: 'John', chapter: 1, verse: 4, content: 'Last verse.' }
    ]
    assert.deepEqual(await readPlainChapter('WEB', 'John', 1), expected)
    assert.deepEqual(await readPlainChapterWithSummary('WEB', 'John', 1), {
      verses: expected, skippedEmptyCount: 2
    })

    const sent: string[] = []
    const f = await jobFixture(t, (inputs, response) => {
      sent.push(...inputs)
      sendVectors(response, inputs)
    })
    const index = new SemanticIndexService(f.db, f.providers)
    try {
      const done = await rebuild(index)
      assert.equal(done.state, 'ready')
      assert.equal(done.lastError, null)
      assert.equal(done.chunkCount, 2)
      assert.deepEqual(done.summary, {
        indexedSourceCount: 2, skippedEmptyCount: 2, skippedTooLongCount: 0, splitCount: 0, truncatedCount: 0
      })
      assert.deepEqual(sent, ['John 1:1\nFirst verse.', 'John 1:4\nLast verse.'])
      assert.deepEqual(f.db.prepare('SELECT planned, chunk_count FROM semantic_index_runs').all(), [
        { planned: 2, chunk_count: 2 }
      ])
      assert.equal(f.count('semantic_vectors_d2', f.active()!), 2)
      assert.deepEqual(chapterText.mock.calls.map((call) => call.arguments), Array.from({ length: 3 }, () => ['WEB', 'John', 1]))
      assert.equal(disableMarkup.mock.callCount(), 3)
    } finally { await index.stop() }
  })

  it('isolates and skips a provider-rejected input, but keeps the ready index on a non-length 422', async (t) => {
    const good = 'John 1:1\nFirst.'
    const rejected = 'John 1:2\n' + 'x'.repeat(80)
    const last = 'John 1:3\nLast.'
    const corpus: SemanticSources = {
      ...sources,
      async chapter() {
        return (await sources.chapter('WEB', 'John', 1)).map((verse, i) => ({
          ...verse, content: ['First.', 'x'.repeat(80), 'Last.'][i]
        }))
      }
    }
    const requests: string[][] = []
    let fatal = false
    const f = await jobFixture(t, (inputs, response) => {
      requests.push(inputs)
      if (fatal && inputs.includes(last)) {
        response.writeHead(422)
        response.end('Requested embedding model is unavailable')
      } else if (!fatal && inputs.some((input) => input.length > 32)) {
        response.writeHead(422)
        response.end('Embedding input length exceeds maximum of 32 characters')
      } else sendVectors(response, inputs)
    }, corpus)
    const index = f.service()
    const app = await f.routes(index)
    const done = await rebuild(index)
    assert.deepEqual(requests, [[good, rejected], [good], [rejected], [last]])
    assert.equal(done.state, 'ready')
    assert.equal(done.lastError, null)
    assert.equal(done.job, null)
    assert.equal(done.chunkCount, 2)
    assert.deepEqual(done.summary, {
      indexedSourceCount: 2, skippedEmptyCount: 0, skippedTooLongCount: 1, splitCount: 0, truncatedCount: 0
    })
    assert.deepEqual(await f.get(app), done)
    const active = f.active()!
    const chunks = () => f.db.prepare('SELECT * FROM semantic_chunks ORDER BY id').all()
    const vectors = () => f.db.prepare('SELECT * FROM semantic_vectors_d2 ORDER BY chunk_id').all()
    const publishedChunks = chunks()
    const publishedVectors = vectors()
    assert.deepEqual(f.db.prepare('SELECT verse, part, content FROM semantic_chunks ORDER BY verse').all(), [
      { verse: 1, part: 0, content: 'First.' },
      { verse: 3, part: 0, content: 'Last.' }
    ])
    assert.equal(publishedVectors.length, 2)
    assert.deepEqual(f.db.prepare('SELECT status, planned, chunk_count, skipped_too_long_count FROM semantic_index_runs').all(), [
      { status: 'ready', planned: 2, chunk_count: 2, skipped_too_long_count: 1 }
    ])

    // The next rebuild can stage its first batch, but an unrelated 422 must
    // fail the run (not silently skip the third item and publish partial data).
    fatal = true
    requests.length = 0
    const failed = await rebuild(index)
    assert.deepEqual(requests, [[good, rejected], [last]])
    assert.equal(failed.state, 'ready')
    assert.equal(failed.lastError, HTTP_REJECTED)
    assert.deepEqual(f.db.prepare("SELECT error_code FROM semantic_index_runs WHERE status = 'failed'").all(), [{ error_code: 'provider_http_422' }])
    assert.equal(failed.job, null)
    assert.equal(failed.chunkCount, done.chunkCount)
    assert.deepEqual(failed.summary, done.summary)
    assert.equal(f.active(), active)
    assert.deepEqual(chunks(), publishedChunks)
    assert.deepEqual(vectors(), publishedVectors)
    assert.deepEqual(f.db.prepare('SELECT status, chunk_count FROM semantic_index_runs ORDER BY rowid').all(), [
      { status: 'ready', chunk_count: 2 }, { status: 'failed', chunk_count: 0 }
    ])
    assert.deepEqual((await index.search('user-1', { query: 'first', modules: ['WEB'] })).map((hit) => hit.verse).sort(), [1, 3])
  })

  it('isolates and skips an input rejected with 413 Input is too large and publishes a ready index', async (t) => {
    const good = 'John 1:1\nFirst.'
    const rejected = 'John 1:2\n' + 'x'.repeat(80)
    const last = 'John 1:3\nLast.'
    const corpus: SemanticSources = {
      ...sources,
      async chapter() {
        return (await sources.chapter('WEB', 'John', 1)).map((verse, i) => ({
          ...verse, content: ['First.', 'x'.repeat(80), 'Last.'][i]
        }))
      }
    }
    const requests: string[][] = []
    const f = await jobFixture(t, (inputs, response) => {
      requests.push(inputs)
      if (inputs.some((input) => input.length > 32)) {
        response.writeHead(413)
        response.end('Input is too large')
      } else sendVectors(response, inputs)
    }, corpus)
    const done = await rebuild(f.service())
    assert.deepEqual(requests, [[good, rejected], [good], [rejected], [last]])
    assert.equal(done.state, 'ready')
    assert.equal(done.lastError, null)
    assert.equal(done.job, null)
    assert.equal(done.chunkCount, 2)
    assert.deepEqual(done.summary, {
      indexedSourceCount: 2, skippedEmptyCount: 0, skippedTooLongCount: 1, splitCount: 0, truncatedCount: 0
    })
    const active = f.active()
    assert.ok(active)
    assert.deepEqual(f.db.prepare('SELECT verse, part, content FROM semantic_chunks WHERE run_id = ? ORDER BY verse').all(active), [
      { verse: 1, part: 0, content: 'First.' },
      { verse: 3, part: 0, content: 'Last.' }
    ])
    assert.equal(f.count('semantic_vectors_d2', active), 2)
    assert.deepEqual(f.db.prepare('SELECT status, planned, chunk_count, skipped_too_long_count FROM semantic_index_runs WHERE id = ?').get(active), {
      status: 'ready', planned: 2, chunk_count: 2, skipped_too_long_count: 1
    })
  })

  for (const previous of [false, true]) {
    it(`fails an all-skipped length-rejected rebuild ${previous ? 'without replacing the previous ready index' : 'without publishing an empty index'}`, async (t) => {
      const message = 'Nothing could be indexed. Your previous index is still in use.'
      const query = { query: 'love', modules: ['WEB'] }
      const requests: string[][] = []
      let rejecting = false
      const f = await jobFixture(t, (inputs, response) => {
        requests.push(inputs)
        if (rejecting && inputs.some((input) => input.startsWith('John '))) {
          response.writeHead(413)
          response.end('Input is too large')
        } else sendVectors(response, inputs)
      })
      const index = f.service()
      const ready = previous ? await rebuild(index) : null
      const active = f.active()
      const chunks = () => f.db.prepare('SELECT * FROM semantic_chunks ORDER BY id').all()
      const vectors = () => f.db.prepare('SELECT * FROM semantic_vectors_d2 ORDER BY chunk_id').all()
      const publishedChunks = chunks()
      const publishedVectors = previous ? vectors() : []
      const hits = previous ? await index.search('user-1', query) : []
      if (ready) {
        assert.equal(ready.state, 'ready')
        assert.ok(active)
        assert.equal(ready.chunkCount, 3)
        assert.deepEqual(hits.map((hit) => hit.verse).sort(), [1, 2, 3])
      } else assert.equal(active, undefined)

      rejecting = true
      requests.length = 0
      const failed = await rebuild(index)
      const first = 'John 1:1\nLove one another.'
      const second = 'John 1:2\nGrace and truth.'
      const last = 'John 1:3\nA lamp in darkness.'
      assert.deepEqual(requests, [[first, second], [first], [second], [last]])
      assert.equal(failed.state, previous ? 'ready' : 'error')
      assert.equal(failed.lastError, message)
      assert.equal(failed.job, null)
      assert.equal(failed.chunkCount, ready?.chunkCount ?? 0)
      assert.deepEqual(failed.summary, ready?.summary ?? null)
      assert.equal(f.active(), active)
      assert.deepEqual(chunks(), publishedChunks)
      assert.deepEqual(f.db.prepare('SELECT status, planned, chunk_count, error FROM semantic_index_runs ORDER BY rowid').all(), [
        ...(previous ? [{ status: 'ready', planned: 3, chunk_count: 3, error: null }] : []),
        { status: 'failed', planned: 0, chunk_count: 0, error: message }
      ])
      if (ready) {
        assert.deepEqual(vectors(), publishedVectors)
        assert.deepEqual(await index.search('user-1', query), hits)
      }
    })
  }

  for (const sourceCount of [1, 8]) {
    it(`bounds length recovery and counts each of ${sourceCount} rejected 18,000-character source(s) once`, async (t) => {
      const corpus: SemanticSources = {
        ...sources,
        async chapter() {
          const [verse] = await sources.chapter('WEB', 'John', 1)
          return [
            ...Array.from({ length: sourceCount }, (_, i) => ({
              ...verse, verse: i + 1, content: 'x'.repeat(18_000)
            })),
            { ...verse, verse: sourceCount + 1, content: 'Good verse.' }
          ]
        }
      }
      let lengthRejections = 0
      const accepted: string[] = []
      const f = await jobFixture(t, (inputs, response) => {
        // Reject every piece of a long source, regardless of its current size.
        if (inputs.some((input) => input.includes('x'))) {
          lengthRejections++
          response.writeHead(422)
          response.end('Embedding input length exceeds maximum of 32 characters')
        } else {
          accepted.push(...inputs)
          sendVectors(response, inputs)
        }
      }, corpus)
      const done = await rebuild(f.service())
      // Each long source starts as two staged chunks (including the locator
      // prefix), hence one initial batch per source. Isolation costs two calls;
      // only the long chunk can branch to four more levels (30 descendant calls).
      // Eight sources would exceed the 200-call recovery budget without a run cap.
      const maxPerSourceRecovery = 2 + (2 ** 5 - 2)
      const recoveryBudget = 200
      assert.equal(lengthRejections, sourceCount + Math.min(sourceCount * maxPerSourceRecovery, recoveryBudget))
      assert.deepEqual(accepted, [`John 1:${sourceCount + 1}\nGood verse.`])
      assert.equal(done.state, 'ready')
      assert.equal(done.lastError, null)
      assert.equal(done.chunkCount, 1)
      assert.deepEqual(done.summary, {
        indexedSourceCount: 1, skippedEmptyCount: 0, skippedTooLongCount: sourceCount,
        splitCount: sourceCount, truncatedCount: 0
      })
      const active = f.active()!
      assert.equal(f.count('semantic_vectors_d2', active), 1)
      assert.deepEqual(f.db.prepare('SELECT status, planned, chunk_count, skipped_too_long_count FROM semantic_index_runs').all(), [
        { status: 'ready', planned: 1, chunk_count: 1, skipped_too_long_count: sourceCount }
      ])
    })
  }

  for (const previous of [false, true]) {
    it(`treats a model-name character limit as fatal ${previous ? 'with a previous ready index' : 'on the first rebuild'}`, async (t) => {
      const first = 'John 1:1\nLove one another.'
      const second = 'John 1:2\nGrace and truth.'
      const last = 'John 1:3\nA lamp in darkness.'
      const message = 'Input validation error: model name must be at most 64 characters'
      const requests: string[][] = []
      let failing = false
      const f = await jobFixture(t, (inputs, response) => {
        requests.push(inputs)
        // Allow the first batch to stage before rejecting the model on the second.
        if (failing && inputs.includes(last)) {
          response.writeHead(422)
          response.end(message)
        } else sendVectors(response, inputs)
      })
      const index = f.service()
      const ready = previous ? await rebuild(index) : null
      if (ready) {
        assert.equal(ready.state, 'ready')
        assert.equal(ready.chunkCount, 3)
      }
      const active = f.active()
      if (previous) assert.ok(active)
      else assert.equal(active, undefined)
      const chunks = () => f.db.prepare('SELECT * FROM semantic_chunks ORDER BY id').all()
      const vectors = () => f.db.prepare('SELECT * FROM semantic_vectors_d2 ORDER BY chunk_id').all()
      const publishedChunks = chunks()
      // The dimension-specific vector table is created by the first accepted batch.
      const publishedVectors = previous ? vectors() : []

      failing = true
      requests.length = 0
      const failed = await rebuild(index)
      assert.deepEqual(requests, [[first, second], [last]])
      assert.equal(failed.state, previous ? 'ready' : 'error')
      assert.equal(failed.lastError, HTTP_REJECTED)
      assert.deepEqual(f.db.prepare("SELECT error_code FROM semantic_index_runs WHERE status = 'failed'").all(), [{ error_code: 'provider_http_422' }])
      assert.equal(failed.job, null)
      assert.equal(f.active(), active)
      assert.deepEqual(chunks(), publishedChunks)
      assert.deepEqual(vectors(), publishedVectors)
      assert.deepEqual(f.db.prepare('SELECT status, chunk_count, skipped_too_long_count FROM semantic_index_runs ORDER BY rowid').all(), [
        ...(previous ? [{ status: 'ready', chunk_count: 3, skipped_too_long_count: 0 }] : []),
        { status: 'failed', chunk_count: 0, skipped_too_long_count: null }
      ])
      if (ready) {
        assert.equal(failed.chunkCount, ready.chunkCount)
        assert.deepEqual(failed.summary, ready.summary)
        failing = false
        assert.deepEqual((await index.search('user-1', { query: 'love', modules: ['WEB'] })).map((hit) => hit.verse).sort(), [1, 2, 3])
      }
    })
  }

  it('halves a provider-rejected singleton and increases the planned count for accepted pieces', async (t) => {
    const content = 'x'.repeat(400) + 'y'.repeat(400)
    const full = 'John 1:2\n' + content
    const first = full.slice(0, Math.floor(full.length / 2))
    const second = full.slice(first.length)
    const good = 'John 1:1\nFirst.'
    const last = 'John 1:3\nLast.'
    const corpus: SemanticSources = {
      ...sources,
      async chapter() {
        return (await sources.chapter('WEB', 'John', 1)).map((verse, i) => ({
          ...verse, content: ['First.', content, 'Last.'][i]
        }))
      }
    }
    const requests: string[][] = []
    const f = await jobFixture(t, (inputs, response) => {
      requests.push(inputs)
      if (inputs.some((input) => input.length > 450)) {
        response.writeHead(422)
        response.end('Input length exceeds maximum of 450 characters')
      } else sendVectors(response, inputs)
    }, corpus)
    const done = await rebuild(f.service())
    assert.deepEqual(requests, [[good, full], [good], [full], [first], [second], [last]])
    assert.equal(done.state, 'ready')
    assert.equal(done.lastError, null)
    assert.equal(done.chunkCount, 4)
    assert.deepEqual(done.summary, {
      indexedSourceCount: 3, skippedEmptyCount: 0, skippedTooLongCount: 0, splitCount: 1, truncatedCount: 0
    })
    assert.deepEqual(f.db.prepare('SELECT planned, chunk_count FROM semantic_index_runs').all(), [
      { planned: 4, chunk_count: 4 }
    ])
    assert.deepEqual(f.db.prepare('SELECT part, content FROM semantic_chunks WHERE verse = 2 ORDER BY part').all(), [
      { part: 0, content: first.slice('John 1:2\n'.length) }, { part: 1, content: second }
    ])
    assert.equal(f.count('semantic_vectors_d2', f.active()!), 4)
  })

  for (const scenario of [
    { name: 'an empty verse', extraVerses: [''], longEntry: false },
    { name: 'a whitespace-only verse', extraVerses: [' \t\n  '], longEntry: false },
    { name: 'a 20,001-character general-book entry', extraVerses: [], longEntry: true },
    { name: 'empty, whitespace-only and long items together', extraVerses: ['', ' \t\n  '], longEntry: true }
  ]) {
    it(`completes a rebuild with ${scenario.name} and reports exact source counts`, async (t) => {
      const longContent = 'x'.repeat(20_000) + 'z'
      const title = 'Long entry'
      const locator = '/Ancient/Long'
      const corpus: SemanticSources = {
        ...sources,
        async installed() {
          const [bible] = await sources.installed()
          return scenario.longEntry
            ? [bible, { ...bible, id: 'Local:Ancient', name: 'Ancient', type: 'GENBOOK', kind: 'general-book', collection: 'ancient-writings' }]
            : [bible]
        },
        async chapter(module, book, chapter) {
          const ordinary = await sources.chapter(module, book, chapter)
          return [...ordinary, ...scenario.extraVerses.map((content, i) => ({
            module, book, bookName: 'John', chapter, verse: 4 + i, content
          }))]
        },
        async generalBookEntries() {
          return [{ key: locator, title, content: longContent }]
        }
      }
      const sent: string[] = []
      const f = await jobFixture(t, (inputs, response) => {
        sent.push(...inputs)
        // Model the provider's strict per-input limit, including the title prefix.
        if (inputs.some((input) => input.length < 1 || input.length > 20_000)) {
          response.writeHead(400)
          response.end('Embedding inputs must contain between 1 and 20,000 characters')
          return
        }
        sendVectors(response, inputs)
      }, corpus)
      const index = f.service()
      const app = await f.routes(index)
      const done = await rebuild(index)
      const expectedChunks = scenario.longEntry ? 5 : 3
      assert.equal(done.state, 'ready')
      assert.equal(done.lastError, null)
      assert.equal(done.job, null)
      assert.equal(done.chunkCount, expectedChunks)
      assert.deepEqual(done.summary, {
        indexedSourceCount: scenario.longEntry ? 4 : 3,
        skippedEmptyCount: scenario.extraVerses.length,
        skippedTooLongCount: 0,
        splitCount: scenario.longEntry ? 1 : 0,
        truncatedCount: 0
      })
      assert.deepEqual(await f.get(app), done)
      assert.equal(sent.length, expectedChunks)
      assert.ok(sent.every((input) => input.length > 0 && input.length <= 20_000))
      assert.deepEqual(sent.filter((input) => input.startsWith('John ')), [
        'John 1:1\nLove one another.', 'John 1:2\nGrace and truth.', 'John 1:3\nA lamp in darkness.'
      ])
      const active = f.active()!
      assert.equal(f.count('semantic_chunks', active), expectedChunks)
      assert.equal(f.count('semantic_vectors_d2', active), expectedChunks)
      assert.deepEqual(f.db.prepare('SELECT status, planned, chunk_count FROM semantic_index_runs').all(), [
        { status: 'ready', planned: expectedChunks, chunk_count: expectedChunks }
      ])
      const parts = f.db.prepare(`
        SELECT part, content, locator, book_name FROM semantic_chunks WHERE run_id = ? AND kind = 'general-book' ORDER BY part
      `).all(active) as { part: number; content: string; locator: string; book_name: string }[]
      if (scenario.longEntry) {
        assert.equal(longContent.length, 20_001)
        assert.deepEqual(parts.map((part) => part.part), [0, 1])
        assert.deepEqual(parts.map((part) => part.locator), [locator, locator])
        assert.deepEqual(parts.map((part) => part.book_name), [title, title])
        assert.equal(parts.map((part) => part.content).join(''), longContent)
        assert.deepEqual(sent.filter((input) => input.startsWith(title + '\n')), parts.map((part) => title + '\n' + part.content))
      } else {
        assert.deepEqual(parts, [])
      }
    })
  }
})

describe('shared semantic rebuild lifecycle', () => {
  it('admits one deployment rebuild and lets member search use its vectors', async (t) => {
    let held: ServerResponse | undefined
    let firstInputs: string[] | undefined
    const sent: string[] = []
    const f = await jobFixture(t, (inputs, response) => {
      sent.push(...inputs)
      if (!held) {
        held = response
        firstInputs = inputs
        return
      }
      sendVectors(response, inputs)
    })
    const secrets = new SecretStore(f.db, randomBytes(32))
    const { migrateSharedEmbeddingProvider } = await import('../src/shared-embedding-provider.ts')
    migrateSharedEmbeddingProvider(f.db, secrets)
    const { SharedEmbeddingProviderService } = await import('../src/semantic.ts')
    const providers = new SharedEmbeddingProviderService(f.db, secrets)
    let catalog = await sources.installed()
    const index = new SemanticIndexService(f.db, providers, { ...sources, installed: async () => catalog })
    const app = Fastify()
    t.after(async () => { await index.stop(); await app.close() })
    f.db.exec(`
      INSERT INTO users (id,username,username_normalized,password_hash,role,created_at)
        VALUES ('admin-2','Operator','operator','unused','admin',2),
               ('member-1','Member','member','unused','member',3);
    `)
    app.addHook('onRequest', async (request) => {
      const id = request.headers['x-fixture-account'] === 'alternate' ? 'admin-2'
        : request.headers['x-fixture-account'] === 'member' ? 'member-1' : 'user-1'
      request.authUser = { id, username: id, role: id === 'member-1' ? 'member' : 'admin',
        mustChangePassword: false, setupCompleted: true }
    })
    await registerSemantic(app, providers, index)
    const path = '/api/semantic-index/rebuild'
    assert.equal((await app.inject({ method: 'POST', url: path })).statusCode, 202)
    await until(() => held !== undefined, 'provider did not receive the first shared batch')
    try {
      const member = { 'x-fixture-account': 'member' }
      const state = await app.inject({ url: '/api/semantic-index', headers: member })
      assert.equal(state.json().index.state, 'building', 'deployment build must be visible to members')
      assert.equal(state.json().index.model, null)
      const otherWorker = new SemanticIndexService(f.db, providers, sources)
      await assert.rejects(otherWorker.rebuild('admin-2'), /already running/)
      await assert.rejects(otherWorker.cancel('admin-2'), /No index rebuild is running/)
      assert.equal((await app.inject({
        method: 'POST', url: path, headers: { 'x-fixture-account': 'alternate' }
      })).statusCode, 409, 'a second admin must not start a second deployment rebuild')
      assert.equal((await app.inject({ method: 'POST', url: path, headers: member })).statusCode, 403)
    } finally {
      sendVectors(held!, firstInputs!)
    }
    assert.equal((await waitForTerminal(index, 'member-1')).state, 'ready')
    const response = await app.inject({
      method: 'POST', url: '/api/semantic-search', headers: { 'x-fixture-account': 'member' },
      payload: { query: 'deployment query', modules: ['WEB'] }
    })
    assert.equal(response.statusCode, 200)
    assert.equal(response.json().results.length, 3)
    assert.ok(sent.includes('deployment query'))
    assert.deepEqual(f.db.prepare('SELECT status, chunk_count FROM shared_semantic_index_runs').all(),
      [{ status: 'ready', chunk_count: 3 }])
    assert.deepEqual(f.db.prepare('SELECT COUNT(*) AS count FROM shared_semantic_manual_starts').get(), { count: 1 })
    assert.deepEqual(f.db.prepare('SELECT COUNT(*) AS count FROM semantic_index_runs').get(), { count: 0 })
    assert.equal(f.providers.get('member-1'), null)

    const [original] = catalog
    catalog = [{ ...original, repository: 'Replacement' }]
    assert.equal((await app.inject({ url: '/api/semantic-index' })).json().index.state, 'stale')
    catalog = [original, { ...original, name: 'Additional', id: 'Local:Additional' }]
    assert.equal((await app.inject({ url: '/api/semantic-index' })).json().index.state, 'stale')
    const stale = await app.inject({
      method: 'POST', url: '/api/semantic-search', headers: { 'x-fixture-account': 'member' },
      payload: { query: 'stale shared query', modules: ['WEB', 'Additional'] }
    })
    assert.equal(stale.statusCode, 409)
    assert.ok(!sent.includes('stale shared query'))
  })

  for (const scenario of ['next batch', 'retry'] as const) {
    it(`stops shared rebuild dispatch after source replacement before the ${scenario}`, async (t) => {
      let catalog = await sources.installed()
      const requests: string[][] = []
      let initialResponse: ServerResponse | undefined
      const fixture = await jobFixture(t, (inputs, response) => {
        requests.push(inputs)
        if (requests.length === 1) {
          initialResponse = response
          return
        }
        sendVectors(response, inputs)
      })
      const secrets = new SecretStore(fixture.db, randomBytes(32))
      const { migrateSharedEmbeddingProvider } = await import('../src/shared-embedding-provider.ts')
      migrateSharedEmbeddingProvider(fixture.db, secrets)
      const { SharedEmbeddingProviderService } = await import('../src/semantic.ts')
      const providers = new SharedEmbeddingProviderService(fixture.db, secrets)
      providers.save({ kind: 'local', baseUrl: fixture.upstream.baseUrl, model: 'tiny', batchSize: 2 })
      const index = new SemanticIndexService(fixture.db, providers, {
        ...sources, installed: async () => catalog
      }, { retryBackoffMs: [1] })
      t.after(() => index.stop())

      assert.equal((await index.rebuild('user-1')).state, 'building')
      await until(() => initialResponse !== undefined, 'initial shared rebuild request was not sent')
      catalog = [{ ...catalog[0], repository: 'Replacement' }]
      if (scenario === 'retry') {
        initialResponse!.writeHead(503)
        initialResponse!.end()
      } else {
        sendVectors(initialResponse!, requests[0])
      }

      const status = await waitForTerminal(index, 'user-1')
      assert.equal(status.state, 'error')
      assert.equal(requests.length, 1)
      assert.deepEqual(fixture.db.prepare('SELECT status, error_code FROM shared_semantic_index_runs').all(),
        [{ status: 'failed', error_code: 'rebuild_corpus_changed' }])
      assert.equal(fixture.db.prepare('SELECT run_id FROM shared_semantic_active_index').get(), undefined)
    })
  }

  it('resumes the deployment checkpoint without re-embedding committed chunks', async (t) => {
    const requests: string[][] = []
    let pending: ServerResponse | undefined
    const f = await jobFixture(t, (inputs, response) => {
      requests.push(inputs)
      if (requests.length === 2) {
        pending = response
        return
      }
      sendVectors(response, inputs)
    })
    const secrets = new SecretStore(f.db, randomBytes(32))
    const { migrateSharedEmbeddingProvider } = await import('../src/shared-embedding-provider.ts')
    migrateSharedEmbeddingProvider(f.db, secrets)
    const { SharedEmbeddingProviderService } = await import('../src/semantic.ts')
    const providers = new SharedEmbeddingProviderService(f.db, secrets)
    providers.save({ kind: 'local', baseUrl: f.upstream.baseUrl, model: 'tiny', batchSize: 2 })
    const initial = new SemanticIndexService(f.db, providers, sources)
    const resumed = new SemanticIndexService(f.db, providers, sources)
    try {
      assert.equal((await initial.rebuild('user-1')).state, 'building')
      await until(() => pending !== undefined, 'second batch was not reached')
      const paused = f.db.prepare('SELECT id, chunk_count FROM shared_semantic_index_runs WHERE status = ?')
        .get('building') as { id: string; chunk_count: number }
      assert.equal(paused.chunk_count, 2)
      await initial.stop()
      resumed.startInterruptedJobs()
      const status = await waitForTerminal(resumed, 'member-1')
      assert.equal(status.state, 'ready')
      assert.equal(status.chunkCount, 3)
      assert.equal(requests.length, 3)
      assert.deepEqual(requests[2], requests[1])
      const ready = f.db.prepare('SELECT id, status, restarted, restart_status FROM shared_semantic_index_runs').all()
      assert.deepEqual(ready, [{ id: paused.id, status: 'ready', restarted: 1, restart_status: 'resumed' }])
      assert.deepEqual(f.db.prepare('SELECT COUNT(*) AS count FROM shared_semantic_manual_starts').get(), { count: 1 })
      assert.deepEqual(f.db.prepare('SELECT COUNT(*) AS count FROM semantic_index_runs').get(), { count: 0 })
    } finally {
      await initial.stop()
      await resumed.stop()
    }
  })
})

describe('shared promoted semantic search', () => {
  async function sharedQueryFixture(
    t: TestContext, handler: (inputs: string[], response: ServerResponse) => void, restrictedExtra = false
  ) {
    const fixture = await jobFixture(t, handler)
    const index = fixture.service()
    assert.equal((await rebuild(index)).state, 'ready')
    const previous = fixture.active()
    assert.ok(previous)
    const [web] = await sources.installed()
    const installed: RepoModuleInfo[] = [web, {
      ...web, id: 'Local:Extra', name: 'Extra',
      aiEligibility: restrictedExtra ? 'review-required' : web.aiEligibility
    }]
    let catalog = installed
    const secrets = new SecretStore(fixture.db, randomBytes(32))
    const { migrateSharedEmbeddingProvider } = await import('../src/shared-embedding-provider.ts')
    const { verifyLegacyEmbeddingSource } = await import('../src/shared-embedding-source-check.ts')
    assert.equal(await verifyLegacyEmbeddingSource(fixture.db, previous, installed, { chapter: sources.chapter }), true)
    migrateSharedEmbeddingProvider(fixture.db, secrets, { modules: installed, verifiedRunId: previous })
    assert.deepEqual(fixture.db.prepare('SELECT run_id FROM shared_semantic_active_index').get(), { run_id: previous })
    fixture.db.exec(`
      INSERT INTO users (id,username,username_normalized,password_hash,role,created_at)
        VALUES ('member-1','Reader 1','reader 1','unused','member',2),
               ('member-2','Reader 2','reader 2','unused','member',3);
      DELETE FROM semantic_active_indexes;
    `)
    const { SharedEmbeddingProviderService, SharedSemanticIndexSearch } = await import('../src/semantic.ts')
    const providers = new SharedEmbeddingProviderService(fixture.db, secrets)
    const search = new SharedSemanticIndexSearch(fixture.db, providers, { installed: async () => catalog })
    const app = Fastify()
    t.after(() => app.close())
    let member = 'member-1'
    app.addHook('onRequest', async (request) => {
      request.authUser = { id: member, username: member, role: 'member', mustChangePassword: false, setupCompleted: true }
    })
    const sharedIndex = new SemanticIndexService(fixture.db, providers, { ...sources, installed: async () => catalog })
    t.after(() => sharedIndex.stop())
    await registerSemantic(app, providers, sharedIndex, search)
    return {
      fixture, providers, app,
      selectMember(id: string) { member = id },
      installAnother() {
        catalog = [...catalog, { ...web, id: 'Local:New', name: 'New' }]
      },
      reimportWithSameMetadata() {
        new SharedSemanticCorpus(fixture.db).invalidateModuleSource('WEB')
      },
      async enableUnindexed() {
        const extra = catalog.find(module => module.name === 'Extra')!
        await sharedIndex.writeCorpusPreference('user-1', {
          module: 'Extra', enabled: true, licenseAcknowledged: true, sourceIdentity: corpusSourceIdentity(extra)
        })
      },
      replaceWeb() {
        catalog = installed.map((module) =>
          module.name === 'WEB' ? { ...module, repository: 'Replacement' } : module)
      },
      restrictWeb() {
        catalog = installed.map((module) =>
          module.name === 'WEB' ? { ...module, aiEligibility: 'review-required' } : module)
      }
    }
  }

  it('queries a promoted index once per request for two members with no personal provider', async (t) => {
    const sent: string[] = []
    const { fixture, app, selectMember } = await sharedQueryFixture(t, (inputs, response) => {
      sent.push(...inputs)
      sendVectors(response, inputs)
    })
    for (const id of ['member-1', 'member-2']) {
      selectMember(id)
      assert.equal(fixture.providers.get(id), null)
      const response = await app.inject({
        method: 'POST', url: '/api/semantic-search', payload: { query: 'shared query', modules: ['WEB', 'Extra'] }
      })
      assert.equal(response.statusCode, 200, 'a member must be able to query the promoted index')
      const results = response.json().results as Array<{ module: string; verse: number }>
      assert.deepEqual([...new Set(results.map((hit) => hit.module))], ['WEB'])
      assert.deepEqual(results.map((hit) => hit.verse).sort(), [1, 2, 3])
    }
    const notIndexed = await app.inject({
      method: 'POST', url: '/api/semantic-search', payload: { query: 'unindexed query', modules: ['Extra'] }
    })
    assert.equal(notIndexed.statusCode, 200)
    assert.deepEqual(notIndexed.json(), { results: [] })
    assert.equal(sent.filter((input) => input === 'shared query').length, 2)
    assert.ok(!sent.includes('unindexed query'))
    assert.deepEqual(fixture.db.prepare('SELECT COUNT(*) AS count FROM shared_semantic_index_runs').get(), { count: 1 })
    assert.deepEqual(fixture.db.prepare('SELECT COUNT(*) AS count FROM semantic_active_indexes').get(), { count: 0 })
  })

  for (const change of ['installation', 'opt-in', 'same-metadata re-import'] as const) {
    it('marks an otherwise reusable promoted subset stale after ' + change, async (t) => {
      const sent: string[] = []
      const { app, installAnother, reimportWithSameMetadata, enableUnindexed } = await sharedQueryFixture(t, (inputs, response) => {
        sent.push(...inputs)
        sendVectors(response, inputs)
      }, change === 'opt-in')
      assert.equal((await app.inject({ url: '/api/semantic-index' })).json().index.state, 'ready')
      if (change === 'installation') installAnother()
      else if (change === 'same-metadata re-import') reimportWithSameMetadata()
      else await enableUnindexed()

      const status = await app.inject({ url: '/api/semantic-index' })
      assert.equal(status.json().index.state, 'stale')
      assert.equal(status.json().index.staleReason, 'library changed')
      assert.equal((await app.inject({
        method: 'POST', url: '/api/semantic-search',
        payload: { query: 'after addition', modules: ['WEB'] }
      })).statusCode, 409)
      assert.ok(!sent.includes('after addition'))
    })
  }

  for (const change of ['provider', 'corpus eligibility', 'same-version repository'] as const) {
    it('refuses promoted results after a change to ' + change, async (t) => {
      const sent: string[] = []
      let held: ServerResponse | undefined
      const { fixture, providers, app, replaceWeb, restrictWeb } = await sharedQueryFixture(t, (inputs, response) => {
        sent.push(...inputs)
        if (inputs.includes('pending shared query')) held = response
        else sendVectors(response, inputs)
      })
      const search = app.inject({
        method: 'POST', url: '/api/semantic-search', payload: { query: 'pending shared query', modules: ['WEB'] }
      })
      await until(() => held !== undefined, 'shared query never reached the provider')
      if (change === 'provider') {
        providers.save({ kind: 'local', baseUrl: fixture.upstream.baseUrl, model: 'replacement' })
      } else if (change === 'corpus eligibility') {
        restrictWeb()
      } else {
        replaceWeb()
      }
      sendVectors(held!, ['pending shared query'])
      const interrupted = await search
      assert.equal(interrupted.statusCode, 409)
      assert.equal(interrupted.json().results, undefined)

      const next = await app.inject({
        method: 'POST', url: '/api/semantic-search', payload: { query: 'later shared query', modules: ['WEB'] }
      })
      assert.equal(next.statusCode, 409)
      assert.ok(!sent.includes('later shared query'))
    })
  }
})

describe('durable rebuild regressions', () => {
  it('ranks an in-flight search against a compatible replacement run, preserving account, module and book filters', async (t) => {
    let content = 'Other account'
    let held: ServerResponse | undefined
    const corpus: SemanticSources = {
      ...sources,
      async installed() {
        const [bible] = await sources.installed()
        return [bible,
          { ...bible, id: 'Local:KJV', name: 'KJV' },
          { ...bible, id: 'Local:Ancient', name: 'Ancient', type: 'GENBOOK', kind: 'general-book', collection: 'ancient-writings' }]
      },
      async books() {
        return [{ code: 'John', name: 'John', section: 'nt', chapters: 1 }, { code: 'Tob', name: 'Tobit', section: 'apocrypha', chapters: 1 }]
      },
      async chapter(module, book) {
        return [{ module, book, bookName: book, chapter: 1, verse: 1, content: `${content} ${module} ${book}` }]
      },
      async generalBookEntries() { return [{ key: 'Entry', title: 'Entry', content: `${content} Ancient` }] }
    }
    const fixture = await jobFixture(t, (inputs, response) => {
      if (inputs.length === 1 && inputs[0] === 'held query') held = response
      else sendVectors(response, inputs)
    }, corpus)
    fixture.db.prepare(`INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
      VALUES ('user-2', 'Reader', 'reader', 'hash', 'member', 1)`).run()
    fixture.providers.save('user-2', { kind: 'local', baseUrl: fixture.upstream.baseUrl, model: 'tiny' })
    const index = fixture.service()
    assert.equal((await rebuild(index, 'user-2')).state, 'ready')
    content = 'Original generation'
    assert.equal((await rebuild(index)).state, 'ready')
    const old = fixture.active()!
    const searching = index.search('user-1', { query: 'held query', modules: ['WEB', 'Ancient'], scope: 'apocrypha' })
    await until(() => held !== undefined, 'query embedding was not requested')

    content = 'Replacement generation'
    assert.equal((await rebuild(index)).state, 'ready')
    assert.notEqual(fixture.active(), old)
    assert.equal(fixture.count('semantic_vectors_d2', old), 0)
    sendVectors(held!, ['held query'])

    const hits = await searching
    assert.equal(hits.length, 1)
    assert.equal(hits[0].module, 'WEB')
    assert.equal(hits[0].kind, 'scripture')
    if (hits[0].kind === 'scripture') assert.equal(hits[0].book, 'Tob')
    assert.equal(hits[0].content, 'Replacement generation WEB Tob')
  })

  for (const change of ['provider', 'corpus', 'dimension'] as const) {
    it(`rejects an in-flight query when the active replacement changes ${change}`, async (t) => {
      let version = '1'
      let dimension = 2
      let held: ServerResponse | undefined
      const fixture = await jobFixture(t, (inputs, response) => {
        if (inputs.length === 1 && inputs[0] === 'held query') held = response
        else sendEmbeddingData(response, inputs.map((_input, index) => ({ index, embedding: Array(dimension).fill(1) })))
      }, { ...sources, async installed() { return (await sources.installed()).map((module) => ({ ...module, version })) } })
      const index = fixture.service()
      assert.equal((await rebuild(index)).state, 'ready')
      const old = fixture.active()!
      const searching = index.search('user-1', { query: 'held query', modules: ['WEB'] })
      await until(() => held !== undefined, 'query embedding was not requested')

      if (change === 'provider') fixture.providers.save('user-1', { kind: 'local', baseUrl: fixture.upstream.baseUrl, model: 'changed' })
      if (change === 'corpus') version = '2'
      if (change === 'dimension') dimension = 3
      assert.equal((await rebuild(index)).state, 'ready')
      assert.notEqual(fixture.active(), old)
      const rejection = assert.rejects(searching, /stale|dimension changed|retry|try again/i)
      sendVectors(held!, ['held query'])
      await rejection
    })
  }

  for (const change of ['provider disconnect', 'corpus revocation'] as const) {
    it('rechecks ' + change + ' after catalog enumeration before sending a query', async (t) => {
      let pauseCatalog = false
      let catalogWaiting = false
      let releaseCatalog!: () => void
      const catalogGate = new Promise<void>((resolve) => { releaseCatalog = resolve })
      const sent: string[] = []
      const fixture = await jobFixture(t, (inputs, response) => {
        sent.push(...inputs)
        sendVectors(response, inputs)
      }, {
        ...sources,
        async installed() {
          const installed = await sources.installed()
          if (pauseCatalog) {
            catalogWaiting = true
            await catalogGate
          }
          return change === 'corpus revocation'
            ? installed.map((module) => ({ ...module, aiEligibility: 'review-required' }))
            : installed
        }
      })
      const index = fixture.service()
      const app = await fixture.routes(index)
      if (change === 'corpus revocation') {
        index.setCorpusPreference('user-1', { module: 'WEB', enabled: true, licenseAcknowledged: true })
      }
      assert.equal((await rebuild(index)).state, 'ready')
      const query = 'query during catalog enumeration'
      pauseCatalog = true
      const searching = app.inject({ method: 'POST', url: '/api/semantic-search', payload: { query, modules: ['WEB'] } })
      try {
        await until(() => catalogWaiting, 'search did not request the installed catalog')
        if (change === 'provider disconnect') fixture.providers.remove('user-1')
        else index.setCorpusPreference('user-1', { module: 'WEB', enabled: false })
      } finally {
        releaseCatalog()
      }
      const response = await searching
      assert.equal(response.statusCode, 409)
      assert.ok(!sent.includes(query), 'the query reached the provider after the configuration was revoked')
    })
  }

  for (const change of ['provider disconnect before retry', 'corpus revocation before next batch'] as const) {
    it('stops a rebuild on ' + change, async (t) => {
      let recordRequests = false
      let held: ServerResponse | undefined
      const issued: string[][] = []
      const fixture = await jobFixture(t, (inputs, response) => {
        if (recordRequests) {
          issued.push(inputs)
          if (issued.length === 1) {
            held = response
            return
          }
        }
        sendVectors(response, inputs)
      }, {
        ...sources,
        async installed() {
          return (await sources.installed()).map((module) => ({ ...module, aiEligibility: 'review-required' }))
        }
      })
      const index = fixture.service()
      const app = await fixture.routes(index)
      index.setCorpusPreference('user-1', { module: 'WEB', enabled: true, licenseAcknowledged: true })
      assert.equal((await rebuild(index)).state, 'ready')
      const previous = fixture.active()
      assert.ok(previous)
      recordRequests = true
      const response = await app.inject({ method: 'POST', url: '/api/semantic-index/rebuild' })
      assert.equal(response.statusCode, 202)
      await until(() => held !== undefined, 'rebuild did not send its first batch')
      if (change === 'provider disconnect before retry') {
        fixture.providers.remove('user-1')
        held!.writeHead(503)
        held!.end('temporary failure')
      } else {
        index.setCorpusPreference('user-1', { module: 'WEB', enabled: false })
        sendVectors(held!, issued[0])
      }

      await waitForTerminal(index)
      assert.equal(issued.length, 1, 'the rebuild sent more text after authorization was revoked')
      assert.equal(fixture.active(), previous)
      assert.equal(fixture.count('semantic_chunks', previous), 3)
      assert.deepEqual(fixture.db.prepare(
        'SELECT status, chunk_count FROM semantic_index_runs WHERE id <> ?'
      ).all(previous), [{ status: 'failed', chunk_count: 0 }])
      const status = await fixture.get(app)
      assert.match(status.lastError ?? '', /provider was removed|corpus permissions changed/)
    })
  }

  it('R1/R9 accepts over HTTP before embeddings finish, survives socket close and exposes exact progress', async (t) => {
    const requests: { inputs: string[]; response: ServerResponse }[] = []
    const f = await jobFixture(t, (inputs, response) => { requests.push({ inputs, response }) })
    const index = f.service()
    const app = await f.routes(index)
    const url = await app.listen({ host: '127.0.0.1', port: 0 })
    const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest(url + '/api/semantic-index/rebuild', { method: 'POST', agent: false }, (response) => {
        let body = ''
        response.on('data', (chunk) => { body += chunk })
        response.on('end', () => {
          response.socket?.destroy()
          req.destroy()
          resolve({ status: response.statusCode!, body })
        })
      })
      req.setTimeout(2000, () => req.destroy(new Error('202 must arrive before the held provider finishes')))
      req.on('error', reject)
      req.end()
    })
    assert.equal(result.status, 202)
    assert.equal(JSON.parse(result.body).index.state, 'building')
    await until(() => requests.length === 1, 'first provider request missing')
    const initial = await f.get(app)
    assert.deepEqual([initial.job?.planned, initial.job?.processed, initial.job?.percent], [3, 0, 0])
    sendVectors(requests[0].response, requests[0].inputs)
    await until(() => requests.length === 2, 'second batch missing after socket destruction')
    const progress = await f.get(app)
    assert.deepEqual([progress.job?.planned, progress.job?.processed, progress.job?.percent], [3, 2, 66])
    sendVectors(requests[1].response, requests[1].inputs)
    const done = await waitForTerminal(index)
    assert.equal(done.state, 'ready')
    assert.equal(done.chunkCount, 3)
    assert.equal(done.job, null)
    assert.deepEqual(f.db.prepare('SELECT status FROM semantic_index_runs').all(), [{ status: 'ready' }])
  })

  for (const scenario of [{ status: 401, errors: 1, attempts: 1 }, { status: 503, errors: 4, attempts: 4 }, { status: 503, errors: 2, attempts: 3 }]) {
    it(`R2/R3 provider ${scenario.status} x${scenario.errors} uses exactly ${scenario.attempts} attempts`, async (t) => {
      let attempts = 0
      let success: { inputs: string[]; response: ServerResponse } | undefined
      const f = await jobFixture(t, (inputs, response) => {
        if (++attempts <= scenario.errors || scenario.errors !== 2) {
          response.writeHead(scenario.status)
          response.end('provider diagnostic')
        } else success = { inputs, response }
      }, generatedSources(2))
      const index = f.service()
      const app = await f.routes(index)
      assert.equal((await app.inject({ method: 'POST', url: '/api/semantic-index/rebuild' })).statusCode, 202)
      if (scenario.errors === 2) {
        await until(() => success !== undefined, 'recoverable batch never retried')
        assert.equal((await f.get(app)).job?.retries, 2)
        sendVectors(success!.response, success!.inputs)
      }
      await waitForTerminal(index)
      const status = await f.get(app)
      assert.equal(attempts, scenario.attempts)
      if (scenario.errors === 2) {
        assert.equal(status.state, 'ready')
        assert.equal(status.chunkCount, 2)
      } else {
        assert.equal(status.state, 'error')
        assert.equal(status.lastError, expectedHttpFailure(scenario.status))
        assert.deepEqual(f.db.prepare("SELECT error_code FROM semantic_index_runs WHERE status = 'failed'").all(), [{ error_code: `provider_http_${scenario.status}` }])
        assert.ok(status.lastErrorAt)
      }
    })
  }

  it('R4 preserves newly promoted vectors and searchable content after a one-shot post-promotion lookup error', async (t) => {
    let changed = false
    let rejected = false
    const f = await jobFixture(t, (inputs, response) => sendVectors(response, inputs), {
      ...sources,
      async installed() {
        if (changed && !rejected && f.active() !== old) {
          rejected = true
          throw new Error('one-shot after promotion')
        }
        return sources.installed()
      },
      async chapter(module, book, chapter) {
        return (await sources.chapter(module, book, chapter)).map((verse) => ({ ...verse, content: changed ? 'New ' + verse.content : verse.content }))
      }
    })
    const index = f.service()
    await rebuild(index)
    const old = f.active()
    assert.ok(old)
    changed = true
    await index.rebuild('user-1')
    await until(() => rejected && f.log.length > 0, 'post-promotion failure not exercised')
    const status = await index.status('user-1')
    assert.equal(status.state, 'ready')
    const active = f.active()
    assert.ok(active && active !== old)
    assert.equal(f.count('semantic_vectors_d2', active), 3)
    assert.equal(f.count('semantic_chunks', active), 3)
    assert.equal(f.db.prepare('SELECT id FROM semantic_index_runs WHERE id = ?').get(old), undefined)
    const hits = await index.search('user-1', { query: 'love', modules: ['WEB'] })
    assert.equal(hits.length, 3)
    assert.ok(hits.every((hit) => hit.content.startsWith('New ')))
  })

  for (const outcome of ['ready', 'provider-changed', 'modules-changed', 'legacy', 'corpus-changed', 'vectors-missing', 'corrupt-checkpoint', 'unconfigured', 'error'] as const) {
    it(`R5 resumes a committed batch or discards incompatible work, terminal ${outcome}`, async (t) => {
      const held: { inputs: string[]; response: ServerResponse }[] = []
      let eligible = true
      let version = '1'
      let changedContent = false
      const f = await jobFixture(t, (inputs, response) => {
        if (held.length === 0) { held.push({ inputs, response }); sendVectors(response, inputs) }
        else held.push({ inputs, response })
      }, {
        ...sources,
        async installed() { return eligible ? (await sources.installed()).map(module => ({ ...module, version })) : [] },
        async chapter(module, book, chapter) {
          return (await sources.chapter(module, book, chapter)).map(verse => ({
            ...verse, content: changedContent ? 'Changed ' + verse.content : verse.content
          }))
        }
      })
      const original = f.service()
      await original.rebuild('user-1')
      await until(() => held.length === 2, 'partial second batch not reached')
      const partial = f.building()
      const committed = f.db.prepare('SELECT * FROM semantic_chunks WHERE run_id = ? ORDER BY id').all(partial)
      assert.equal(f.count('semantic_chunks', partial), 2)
      assert.equal(f.count('semantic_vectors_d2', partial), 2)
      await original.stop()
      assert.equal(f.building(), partial, 'shutdown must leave durable building row')
      if (outcome === 'unconfigured') f.providers.remove('user-1')
      if (outcome === 'error') eligible = false
      if (outcome === 'provider-changed') f.providers.save('user-1', { kind: 'local', baseUrl: f.upstream.baseUrl, model: 'new', batchSize: 2 })
      if (outcome === 'modules-changed') version = '2'
      if (outcome === 'corpus-changed') changedContent = true
      if (outcome === 'legacy') f.db.prepare('UPDATE semantic_index_runs SET checkpoint_json = NULL WHERE id = ?').run(partial)
      if (outcome === 'vectors-missing') {
        const chunk = committed[0] as { id: number }
        f.db.prepare('DELETE FROM semantic_vectors_d2 WHERE chunk_id = ?').run(BigInt(chunk.id))
      }
      if (outcome === 'corrupt-checkpoint') f.db.prepare('UPDATE semantic_index_runs SET checkpoint_json = ? WHERE id = ?').run('{broken', partial)
      const restarted = f.service()
      restarted.startInterruptedJobs()
      const app = await f.routes(restarted)
      if (outcome === 'ready') {
        await until(() => held.length === 3, 'resume did not issue outstanding batch')
        const status = await f.get(app)
        assert.equal(status.state, 'building')
        assert.equal(status.job?.restarted, true)
        assert.equal(status.job?.restartStatus, 'resumed')
        assert.equal(status.job?.processed, 2)
        assert.equal(status.job?.planned, 3)
        assert.deepEqual(f.db.prepare('SELECT * FROM semantic_chunks WHERE run_id = ? ORDER BY id').all(partial), committed)
        assert.equal(f.count('semantic_vectors_d2', partial), 2)
        assert.deepEqual(held[2].inputs, held[1].inputs, 'committed verses must not be sent again')
        held[2].response.writeHead(503)
        held[2].response.end('temporary failure')
        await until(() => held.length === 4, 'resume did not retry transient provider failure')
        assert.deepEqual(held[3].inputs, held[1].inputs)
        assert.equal((await f.get(app)).job?.retries, 1)
        sendVectors(held[3].response, held[3].inputs)
      } else if (outcome !== 'unconfigured' && outcome !== 'error') {
        await until(() => held.length === 3, 'fallback did not issue a fresh first batch')
        const status = await f.get(app)
        assert.equal(status.state, 'building')
        assert.equal(status.job?.restarted, true)
        assert.equal(status.job?.restartStatus, outcome === 'provider-changed' || outcome === 'modules-changed' ? outcome : 'checkpoint-invalid')
        assert.equal(status.job?.processed, 0)
        assert.equal(status.job?.planned, 3)
        assert.equal(f.count('semantic_chunks', partial), 0)
        assert.equal(f.count('semantic_vectors_d2', partial), 0)
        assert.deepEqual(held[2].inputs, outcome === 'corpus-changed' ? [
          'John 1:1\nChanged Love one another.', 'John 1:2\nChanged Grace and truth.'
        ] : held[0].inputs)
        sendVectors(held[2].response, held[2].inputs)
        await until(() => held.length === 4, 'fallback did not issue second batch')
        sendVectors(held[3].response, held[3].inputs)
      }
      await waitForTerminal(restarted)
      const done = await f.get(app)
      assert.equal(done.state, outcome === 'unconfigured' || outcome === 'error' ? outcome : 'ready')
      assert.equal(done.job, null)
      assert.deepEqual(f.db.prepare('SELECT count(*) AS n FROM semantic_manual_starts').get(), { n: 1 })
      assert.equal(done.nextManualRebuildAt, null)
      if (done.state === 'ready') {
        assert.equal(done.chunkCount, 3)
        assert.equal(done.lastError, null)
        assert.deepEqual(done.summary, {
          indexedSourceCount: 3, skippedEmptyCount: 0, skippedTooLongCount: 0, splitCount: 0, truncatedCount: 0
        })
        assert.equal(f.count('semantic_chunks', partial), 3)
        assert.equal(f.count('semantic_vectors_d2', partial), 3)
        assert.deepEqual(f.db.prepare('SELECT status, checkpoint_json FROM semantic_index_runs').all(), [{ status: 'ready', checkpoint_json: null }])
      } else {
        if (outcome === 'unconfigured') {
          assert.equal(done.lastError, 'Rebuild stopped: the embedding provider was removed. Add one above to rebuild.')
          assert.deepEqual(f.db.prepare('SELECT error FROM semantic_index_runs WHERE id = ?').get(partial), { error: done.lastError })
          const manual = await app.inject({ method: 'POST', url: '/api/semantic-index/rebuild' })
          assert.equal(manual.statusCode, 409)
          assert.deepEqual(manual.json(), { error: 'Configure an embedding provider in Settings first' })
        } else {
          assert.match(done.lastError ?? '', /Install a public-domain corpus/)
        }
        assert.deepEqual(f.db.prepare('SELECT status FROM semantic_index_runs').all(), [{ status: 'failed' }])
        assert.equal(f.count('semantic_chunks', partial), 0)
        assert.equal(f.count('semantic_vectors_d2', partial), 0)
      }
    })
  }

  it('R5 resumes across split parts of one verse and retains summary and contiguous parts', async (t) => {
    const requests: string[][] = []
    let hold = true
    const f = await jobFixture(t, (inputs, response) => {
      requests.push(inputs)
      if (inputs.some(input => input.length > 10_000)) {
        response.writeHead(413)
        response.end('Input is too large')
        return
      }
      if (hold && requests.length === 4) return
      sendVectors(response, inputs)
    }, {
      ...sources,
      async chapter(module, book, chapter) {
        return [
          { module, book, bookName: 'John', chapter, verse: 1, content: 'A'.repeat(20_500) },
          { module, book, bookName: 'John', chapter, verse: 2, content: 'Second.' }
        ]
      }
    })
    f.providers.save('user-1', { kind: 'local', baseUrl: f.upstream.baseUrl, model: 'tiny', batchSize: 1 })
    const first = f.service()
    await first.rebuild('user-1')
    await until(() => requests.length === 4, 'second staged part not reached after adaptive split')
    const runId = f.building()
    assert.equal(f.count('semantic_chunks', runId), 2)
    await first.stop()
    hold = false
    const next = f.service()
    next.startInterruptedJobs()
    const done = await waitForTerminal(next)
    assert.equal(done.state, 'ready')
    assert.deepEqual(requests.slice(4), [requests[3], ['John 1:2\nSecond.']])
    assert.deepEqual(done.summary, {
      indexedSourceCount: 2, skippedEmptyCount: 0, skippedTooLongCount: 0, splitCount: 1, truncatedCount: 0
    })
    assert.deepEqual(f.db.prepare('SELECT verse, part FROM semantic_chunks WHERE run_id = ? ORDER BY verse, part').all(runId), [
      { verse: 1, part: 0 }, { verse: 1, part: 1 }, { verse: 1, part: 2 }, { verse: 2, part: 0 }
    ])
    assert.equal(f.count('semantic_vectors_d2', runId), 4)
  })

  it('R5 resumes after an entire skipped batch without retrying the skipped source', async (t) => {
    const requests: string[][] = []
    let hold = true
    const f = await jobFixture(t, (inputs, response) => {
      requests.push(inputs)
      if (inputs[0].includes('Love one another')) {
        response.writeHead(413)
        response.end('Input is too large')
      } else if (!hold || requests.length !== 2) sendVectors(response, inputs)
    })
    f.providers.save('user-1', { kind: 'local', baseUrl: f.upstream.baseUrl, model: 'tiny', batchSize: 1 })
    const original = f.service()
    await original.rebuild('user-1')
    await until(() => requests.length === 2, 'batch after skipped source not reached')
    const id = f.building()
    assert.equal(f.count('semantic_chunks', id), 0)
    assert.equal((await original.status('user-1')).job?.planned, 2)
    await original.stop()
    hold = false
    const resumed = f.service()
    resumed.startInterruptedJobs()
    const done = await waitForTerminal(resumed)
    assert.equal(done.state, 'ready')
    assert.deepEqual(requests.slice(2), [requests[1], ['John 1:3\nA lamp in darkness.']])
    assert.deepEqual(done.summary, { indexedSourceCount: 2, skippedEmptyCount: 0, skippedTooLongCount: 1, splitCount: 0, truncatedCount: 0 })
    assert.equal(f.count('semantic_chunks', id), 2)
  })

  it('R5 continues committed batches across a real database close and reopen', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'semantic-resume-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const filename = join(dir, 'test.sqlite')
    const key = randomBytes(32)
    const requests: string[][] = []
    let hold = true
    const upstream = await listen(async (request, response) => {
      const inputs = (await requestBody(request)).input
      requests.push(inputs)
      if (!hold || requests.length === 1) sendVectors(response, inputs)
    })
    t.after(() => upstream.close())
    let db = openDatabase(filename)
    let providers = new EmbeddingProviderService(db, new SecretStore(db, key))
    seedUser(db)
    providers.save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny', batchSize: 2 })
    let index = new SemanticIndexService(db, providers, sources)
    try {
      await index.rebuild('user-1')
      await until(() => requests.length === 2, 'partial job did not reach second batch')
      const committed = db.prepare('SELECT id, content FROM semantic_chunks ORDER BY id').all()
      assert.equal(committed.length, 2)
      await index.stop()
      db.close()
      db = openDatabase(filename)
      providers = new EmbeddingProviderService(db, new SecretStore(db, key))
      index = new SemanticIndexService(db, providers, sources)
      hold = false
      index.startInterruptedJobs()
      const done = await waitForTerminal(index)
      assert.equal(done.state, 'ready')
      assert.equal(done.chunkCount, 3)
      assert.deepEqual(requests.slice(2), [requests[1]])
      assert.deepEqual(db.prepare('SELECT id, content FROM semantic_chunks ORDER BY id LIMIT 2').all(), committed)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    } finally {
      await index.stop()
      db.close()
    }
  })

  for (const previous of [true, false]) {
    it(`R6 cancellation discards staged data, previous index: ${previous}`, async (t) => {
      let hold = false
      let calls = 0
      let closed = false
      const f = await jobFixture(t, (inputs, response) => {
        if (hold && ++calls === 2) response.once('close', () => { closed = true })
        else sendVectors(response, inputs)
      })
      const index = f.service()
      const app = await f.routes(index)
      if (previous) await rebuild(index)
      const active = f.active()
      hold = true
      assert.equal((await app.inject({ method: 'POST', url: '/api/semantic-index/rebuild' })).statusCode, 202)
      await until(() => calls === 2, 'cancel fixture did not reach second batch')
      const staged = f.building()
      assert.equal(f.count('semantic_chunks', staged), 2)
      const cancel = await app.inject({ method: 'POST', url: '/api/semantic-index/cancel' })
      assert.equal(cancel.statusCode, 200)
      await until(() => closed, 'cancel did not abort upstream')
      const done = await f.get(app)
      assert.equal(done.state, previous ? 'ready' : 'error')
      assert.equal(done.lastError, previous ? 'Cancelled. The previous index is still in use.' : 'Cancelled. No index has been built yet.')
      assert.equal(f.active(), active)
      assert.equal(f.count('semantic_chunks', staged), 0)
      assert.equal(f.count('semantic_vectors_d2', staged), 0)
      if (active) {
        assert.equal(f.count('semantic_vectors_d2', active), 3)
        assert.equal((await index.search('user-1', { query: 'love', modules: ['WEB'] })).length, 3)
      }
      assert.equal((await app.inject({ method: 'POST', url: '/api/semantic-index/cancel' })).statusCode, 409)
    })
  }

  for (const recovery of ['rebuild', 'capped rebuild', 'cancel'] as const) {
    it(`R-orphan recovers a faulted failure handler via ${recovery} and preserves the ready index`, async (t) => {
      let hold = false
      let batches = 0
      const f = await jobFixture(t, (inputs, response) => {
        if (!hold || ++batches === 1) sendVectors(response, inputs)
      })
      const index = f.service()
      const app = await f.routes(index)
      const start = () => app.inject({ method: 'POST', url: '/api/semantic-index/rebuild' })
      const cancel = () => app.inject({ method: 'POST', url: '/api/semantic-index/cancel' })
      const search = async () => {
        const response = await app.inject({
          method: 'POST', url: '/api/semantic-search', payload: { query: 'love', modules: ['WEB'] }
        })
        assert.equal(response.statusCode, 200, response.body)
        const results = response.json().results as { content: string; distance: number }[]
        return results.sort((a, b) => a.content.localeCompare(b.content))
      }
      assert.equal((await start()).statusCode, 202)
      assert.equal((await waitForTerminal(index)).state, 'ready')
      const active = f.active()
      assert.ok(active)
      assert.equal(f.count('semantic_chunks', active), 3)
      assert.equal(f.count('semantic_vectors_d2', active), 3)
      const previous = await search()
      assert.equal(previous.length, 3)
      const snapshot = () => ({
        run: f.db.prepare('SELECT * FROM semantic_index_runs WHERE id = ?').get(active),
        chunks: f.db.prepare('SELECT * FROM semantic_chunks WHERE run_id = ? ORDER BY id').all(active),
        vectors: f.db.prepare('SELECT * FROM semantic_vectors_d2 WHERE run_id = ? ORDER BY chunk_id').all(active)
      })
      const ready = snapshot()
      const assertReadyPreserved = () => {
        assert.equal(f.active(), active, 'previous ready run must remain active')
        assert.deepEqual(snapshot(), ready, 'previous ready run, chunks and vectors must remain unchanged')
      }

      hold = true
      assert.equal((await start()).statusCode, 202)
      await until(() => batches === 2, 'partial rebuild did not reach its held second batch')
      const orphan = f.building()
      assert.notEqual(orphan, active)
      assert.equal(f.count('semantic_chunks', orphan), 2)
      assert.equal(f.count('semantic_vectors_d2', orphan), 2)
      const duplicate = await start()
      assert.equal(duplicate.statusCode, 409)
      assert.equal(duplicate.json().error, 'An index rebuild is already running')

      // Simulate a transient database fault inside the failure handler, after
      // the first batch committed. The cleanup transaction must roll back.
      f.db.exec(`
        CREATE TRIGGER fail_status_update BEFORE UPDATE OF status ON semantic_index_runs
        WHEN NEW.status = 'failed'
        BEGIN SELECT RAISE(ABORT, 'injected failure-handler fault'); END
      `)
      const interrupted = await cancel()
      assert.equal(interrupted.statusCode, 200)
      assert.equal(f.log.length, 1)
      assert.match(String(f.log[0]), /injected failure-handler fault/)
      f.db.exec('DROP TRIGGER fail_status_update')
      const faulted = await f.get(app)
      assert.equal(faulted.state, 'building')
      assert.equal(f.building(), orphan)
      assert.equal(f.count('semantic_chunks', orphan), 2)
      assert.equal(f.count('semantic_vectors_d2', orphan), 2)
      assertReadyPreserved()
      const cap = faulted.nextManualRebuildAt
      assert.ok(cap)

      if (recovery === 'rebuild') {
        // Free exactly one slot without changing the orphan or the ready run.
        f.db.prepare('UPDATE semantic_manual_starts SET started_at = ? WHERE run_id = ?')
          .run(Date.now() - 3600001, active)
        const restarted = await start()
        assert.equal(restarted.statusCode, 202, restarted.body)
        assert.equal(restarted.json().index.state, 'building')
        assert.notEqual(f.building(), orphan)
        await until(() => batches === 3, 'replacement rebuild did not reach its held first batch')
      } else if (recovery === 'capped rebuild') {
        const limited = await start()
        assert.equal(limited.statusCode, 429, limited.body)
        assert.equal(limited.json().nextAllowedAt, cap)
      } else {
        const recovered = await cancel()
        assert.equal(recovered.statusCode, 200, recovered.body)
        assert.equal(recovered.json().index.state, 'ready')
        assert.equal(recovered.json().index.job, null)
        assert.equal(recovered.json().index.lastError, 'Index rebuild stopped unexpectedly')
      }
      assert.deepEqual(f.db.prepare('SELECT status, chunk_count, error FROM semantic_index_runs WHERE id = ?').get(orphan), {
        status: 'failed', chunk_count: 0, error: 'Index rebuild stopped unexpectedly'
      })
      assert.equal(f.count('semantic_chunks', orphan), 0)
      assert.equal(f.count('semantic_vectors_d2', orphan), 0)
      assertReadyPreserved()
      assert.deepEqual(f.db.prepare('SELECT count(*) AS n FROM semantic_manual_starts').get(), { n: 2 })

      if (recovery === 'rebuild') {
        assert.equal((await cancel()).statusCode, 200)
      } else {
        const status = await f.get(app)
        assert.equal(status.lastError, 'Index rebuild stopped unexpectedly')
        assert.equal(status.nextManualRebuildAt, cap)
      }
      const done = await f.get(app)
      assert.equal(done.state, 'ready')
      assert.equal(done.job, null)
      assert.equal(done.chunkCount, 3)
      assertReadyPreserved()
      hold = false
      assert.deepEqual(await search(), previous)
      const idle = await cancel()
      assert.equal(idle.statusCode, 409)
      assert.equal(idle.json().error, 'No index rebuild is running')
    })
  }

  it('R7 only accepted manual starts count; restart, retries, 409 and cancel do not consume slots', async (t) => {
    let hold = true
    let requests = 0
    let retry = false
    const f = await jobFixture(t, (inputs, response) => {
      requests++
      if (hold) return
      if (retry) {
        retry = false
        response.writeHead(503)
        response.end('retryable')
      } else sendVectors(response, inputs)
    })
    const initial = f.service()
    const app = await f.routes(initial)
    const start = () => app.inject({ method: 'POST', url: '/api/semantic-index/rebuild' })
    assert.equal((await start()).statusCode, 202)
    await until(() => requests === 1, 'first request missing')
    const older = (await f.get(app)).job!.startedAt
    assert.equal((await start()).statusCode, 409)
    await initial.stop()
    const index = f.service()
    index.startInterruptedJobs()
    const restartedApp = await f.routes(index)
    await until(() => requests === 2, 'restart request missing')
    assert.equal((await f.get(restartedApp)).nextManualRebuildAt, null)
    assert.equal((await restartedApp.inject({ method: 'POST', url: '/api/semantic-index/cancel' })).statusCode, 200)
    hold = false
    retry = true
    const manual = () => restartedApp.inject({ method: 'POST', url: '/api/semantic-index/rebuild' })
    assert.equal((await manual()).statusCode, 202, 'second manual start must be allowed')
    assert.equal((await waitForTerminal(index)).state, 'ready')
    assert.equal(requests, 5)
    const cap = await manual()
    assert.equal(cap.statusCode, 429)
    assert.equal(cap.json().nextAllowedAt, older + 3600000)
    assert.equal((await f.get(restartedApp)).nextManualRebuildAt, older + 3600000)
    f.db.prepare('UPDATE semantic_manual_starts SET started_at = ?').run(Date.now() - 3600001)
    assert.equal((await manual()).statusCode, 202)
    assert.equal((await waitForTerminal(index)).state, 'ready')
  })

  it('R8 library/provider stale reasons, newer failed rebuild while stale, then ready', async (t) => {
    let version = '1'
    let failing = false
    const f = await jobFixture(t, (inputs, response) => {
      if (failing) { response.writeHead(401); response.end('provider diagnostic') }
      else sendVectors(response, inputs)
    }, { ...sources, async installed() { return (await sources.installed()).map((module) => ({ ...module, version })) } })
    const index = f.service()
    assert.equal((await rebuild(index)).state, 'ready')
    version = '2'
    assert.equal((await index.status('user-1')).staleReason, 'library changed')
    assert.equal((await index.status('user-1')).state, 'stale')
    f.providers.save('user-1', { kind: 'local', baseUrl: f.upstream.baseUrl, model: 'other' })
    assert.equal((await index.status('user-1')).staleReason, 'embedding provider changed')
    failing = true
    const failed = await rebuild(index)
    assert.equal(failed.state, 'stale')
    assert.equal(failed.lastError, HTTP_CREDENTIALS)
    assert.deepEqual(f.db.prepare("SELECT error_code FROM semantic_index_runs WHERE status = 'failed'").all(), [{ error_code: 'provider_http_401' }])
    assert.ok(failed.lastErrorAt! >= failed.updatedAt!)
    f.db.prepare('UPDATE semantic_manual_starts SET started_at = ?').run(Date.now() - 3600001)
    failing = false
    const ready = await rebuild(index)
    assert.equal(ready.state, 'ready')
    assert.equal(ready.staleReason, null)
    assert.equal(ready.lastError, null)
  })
})

it('migrates a v13 published meaning index without deleting its active pointer, chunks or vectors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'machaira-meaning-v13-'))
  const filename = join(dir, 'index.sqlite')
  const upstream = await listen(async (request, response) => sendVectors(response, (await requestBody(request)).input))
  const key = randomBytes(32)
  let db = openDatabase(filename)
  let index = new SemanticIndexService(db, new EmbeddingProviderService(db, new SecretStore(db, key)), sources)
  const snapshot = () => ({
    active: db.prepare('SELECT * FROM semantic_active_indexes').all(),
    chunks: db.prepare('SELECT * FROM semantic_chunks ORDER BY id').all(),
    vectors: db.prepare('SELECT * FROM semantic_vectors_d2 ORDER BY chunk_id').all()
  })
  try {
    seedUser(db)
    new EmbeddingProviderService(db, new SecretStore(db, key)).save('user-1', { kind: 'local', baseUrl: upstream.baseUrl, model: 'tiny' })
    assert.equal((await rebuild(index)).state, 'ready')
    await index.stop()
    const previous = snapshot()
    assert.equal(previous.active.length, 1)
    assert.equal(previous.chunks.length, 3)
    assert.equal(previous.vectors.length, 3)
    rollbackSemanticV15(db)
    db.exec(`
      DROP TABLE semantic_manual_starts;
      ALTER TABLE semantic_index_runs DROP COLUMN planned;
      ALTER TABLE semantic_index_runs DROP COLUMN restarted;
      ALTER TABLE semantic_index_runs DROP COLUMN retries;
      ALTER TABLE semantic_index_runs DROP COLUMN trigger;
      DELETE FROM schema_migrations WHERE version = 14;
    `)
    db.close()
    db = openDatabase(filename)
    index = new SemanticIndexService(db, new EmbeddingProviderService(db, new SecretStore(db, key)), sources)
    assert.deepEqual(db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get(), { version: 21 })
    assert.deepEqual(snapshot(), previous)
    assert.equal((await index.status('user-1')).summary, null)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    assert.equal((await index.status('user-1')).state, 'ready')
    assert.equal((await index.search('user-1', { query: 'love', modules: ['WEB'] })).length, 3)
  } finally {
    await index.stop()
    db.close()
    await upstream.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('restricts embedding provider and index model metadata to administrators', async (t) => {
  const db = openDatabase(':memory:')
  seedUser(db)
  const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
  const provider = {
    kind: 'openai-compatible', baseUrl: 'https://embedding.example.invalid/v1',
    model: 'private-embedding-model', batchSize: 2, apiKey: 'private-embedding-key'
  }
  providers.save('user-1', provider)
  db.exec(`
    INSERT INTO semantic_index_runs
      (id,user_id,provider_signature,module_signature,dimension,status,chunk_count,created_at,completed_at)
      VALUES ('fixture','user-1','old-provider','old-module',2,'ready',1,1,2);
    INSERT INTO semantic_active_indexes (user_id,run_id) VALUES ('user-1','fixture');
  `)
  const index = new SemanticIndexService(db, providers, sources)
  const app = Fastify()
  let role: 'admin' | 'member' = 'member'
  app.addHook('onRequest', async (request) => {
    request.authUser = { id: 'user-1', username: 'Reader', role, mustChangePassword: false, setupCompleted: true }
  })
  t.after(async () => {
    await app.close()
    await index.stop()
    db.close()
  })
  await registerSemantic(app, providers, index)

  const [memberProvider, memberIndex] = await Promise.all([
    app.inject('/api/embeddings/provider'), app.inject('/api/semantic-index')
  ])
  assert.equal(memberProvider.statusCode, 200)
  assert.deepEqual(memberProvider.json(), { provider: null })
  assert.equal(memberIndex.statusCode, 200)
  assert.equal(memberIndex.json().index.model, null)
  assert.equal(memberIndex.json().index.state, 'stale')
  assert.equal(memberIndex.json().index.chunkCount, 1)
  for (const secret of [provider.baseUrl, provider.model, provider.apiKey]) {
    assert.ok(!memberIndex.body.includes(secret))
  }

  role = 'admin'
  const [adminProvider, adminIndex] = await Promise.all([
    app.inject('/api/embeddings/provider'), app.inject('/api/semantic-index')
  ])
  assert.equal(adminProvider.statusCode, 200)
  assert.equal(adminProvider.json().provider.baseUrl, provider.baseUrl)
  assert.equal(adminProvider.json().provider.model, provider.model)
  assert.ok(!adminProvider.body.includes(provider.apiKey))
  assert.equal(adminIndex.statusCode, 200)
  assert.equal(adminIndex.json().index.model, provider.model)
})

it('restricts index rebuild and cancel to administrators before invoking the service', async (t) => {
  const db = openDatabase(':memory:')
  seedUser(db)
  const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
  const index = new SemanticIndexService(db, providers, sources)
  const rebuild = t.mock.method(index, 'rebuild', () => index.status('user-1'))
  const cancel = t.mock.method(index, 'cancel', () => index.status('user-1'))
  const app = Fastify()
  let role: 'admin' | 'member' = 'member'
  app.addHook('onRequest', async (request) => {
    request.authUser = { id: 'user-1', username: 'Reader', role, mustChangePassword: false, setupCompleted: true }
  })
  t.after(async () => {
    await app.close()
    await index.stop()
    db.close()
  })
  await registerSemantic(app, providers, index)

  const request = (action: 'rebuild' | 'cancel') => app.inject({
    method: 'POST', url: '/api/semantic-index/' + action
  })
  assert.equal((await request('rebuild')).statusCode, 403)
  assert.equal((await request('cancel')).statusCode, 403)
  assert.equal(rebuild.mock.callCount(), 0)
  assert.equal(cancel.mock.callCount(), 0)
  assert.equal((await app.inject('/api/semantic-index')).statusCode, 200)

  role = 'admin'
  assert.equal((await request('rebuild')).statusCode, 202)
  assert.equal((await request('cancel')).statusCode, 200)
  assert.equal(rebuild.mock.callCount(), 1)
  assert.equal(cancel.mock.callCount(), 1)
})

it('restricts embedding provider and corpus mutations to administrators', async (t) => {
  const db = openDatabase(':memory:')
  seedUser(db)
  const providers = new EmbeddingProviderService(db, new SecretStore(db, randomBytes(32)))
  const index = new SemanticIndexService(db, providers, sources)
  const save = t.mock.method(providers, 'save')
  const remove = t.mock.method(providers, 'remove')
  const setPreference = t.mock.method(index, 'setCorpusPreference')
  const app = Fastify()
  let role: 'admin' | 'member' = 'member'
  app.addHook('onRequest', async (request) => {
    request.authUser = { id: 'user-1', username: 'Reader', role, mustChangePassword: false, setupCompleted: true }
  })
  t.after(async () => {
    await app.close()
    await index.stop()
    db.close()
  })
  await registerSemantic(app, providers, index)

  const provider = {
    kind: 'openai-compatible', baseUrl: 'https://embedding.example.invalid/v1',
    model: 'fixture-model', batchSize: 2, apiKey: 'fixture-private-key'
  }
  const saveProvider = () => app.inject({ method: 'PUT', url: '/api/embeddings/provider', payload: provider })
  const removeProvider = () => app.inject({ method: 'DELETE', url: '/api/embeddings/provider' })
  const enableCorpus = () => app.inject({
    method: 'PUT', url: '/api/corpus/preferences',
    payload: { module: 'WEB', enabled: true, licenseAcknowledged: true }
  })

  const denials = []
  for (const request of [saveProvider, removeProvider, enableCorpus]) {
    denials.push((await request()).statusCode)
  }
  assert.deepEqual(denials, [403, 403, 403])
  assert.deepEqual([save.mock.callCount(), remove.mock.callCount(), setPreference.mock.callCount()], [0, 0, 0])
  assert.equal(providers.get('user-1'), null)
  assert.deepEqual(index.corpusPreferences('user-1'), {})

  role = 'admin'
  const saved = await saveProvider()
  assert.equal(saved.statusCode, 200)
  assert.equal(saved.json().provider.model, provider.model)
  assert.ok(!saved.body.includes(provider.apiKey))
  assert.equal((await removeProvider()).statusCode, 204)
  assert.equal((await enableCorpus()).statusCode, 200)
  assert.deepEqual([save.mock.callCount(), remove.mock.callCount(), setPreference.mock.callCount()], [1, 1, 1])
  assert.deepEqual(index.corpusPreferences('user-1'), { WEB: true })
})
