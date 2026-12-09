import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SESSION_COOKIE } from '../src/auth.ts'
import { installStudySwordFixtures } from './fixtures/study-sword.ts'
import { provisionMemberSession } from './fixtures/member-session.ts'

const repeatedQueries = [
  ['/api/search?q=light&q=dark', 'q'],
  ['/api/search?q=&q=', 'q'],
  ['/api/search?q=%20&q=%09', 'q'],
  ['/api/search?q=light%20%26%20dark&q=light%20%26%20dark', 'q'],
  ['/api/search?q=light&modules=ASV&modules=KJV', 'modules'],
  ['/api/search?q=light&modules=&modules=', 'modules'],
  ['/api/search?q=light&modules=ASV%2CKJV&modules=WEB', 'modules'],
  ['/api/compare/John/3/16?modules=ASV&modules=KJV', 'modules'],
  ['/api/compare/John/3/16?modules=&modules=', 'modules'],
  ['/api/compare/John/3/16?modules=ASV%2CKJV&modules=WEB', 'modules']
] as const

describe('study route query parameters', () => {
  let app: FastifyInstance
  let cookie: string
  let sandbox: string
  let sword: typeof import('../src/sword.ts')

  before(async () => {
    sandbox = await mkdtemp(join(tmpdir(), 'machaira-study-test-'))
    const server = join(sandbox, 'server')
    await mkdir(server)
    await cp(new URL('../src/', import.meta.url), join(server, 'src'), { recursive: true })
    await cp(new URL('../package.json', import.meta.url), join(server, 'package.json'))
    await symlink(await realpath(new URL('../../node_modules', import.meta.url)), join(sandbox, 'node_modules'), 'dir')
    await symlink(fileURLToPath(new URL('../resources/', import.meta.url)), join(server, 'resources'), 'dir')
    const moduleUrl = (name: string) => pathToFileURL(join(server, 'src', name)).href
    const { buildApp } = await import(moduleUrl('app.ts')) as typeof import('../src/app.ts')
    sword = await import(moduleUrl('sword.ts')) as typeof import('../src/sword.ts')
    app = await buildApp({ databasePath: ':memory:', secretKey: randomBytes(32), logger: false })
    const bootstrap = await app.inject({
      method: 'POST', url: '/api/auth/bootstrap',
      payload: { username: 'StudyTester', password: randomBytes(24).toString('hex') }
    })
    assert.equal(bootstrap.statusCode, 201)
    const session = bootstrap.cookies.find(({ name }) => name === SESSION_COOKIE)
    assert.ok(session)
    cookie = `${session.name}=${session.value}`
  })

  after(async () => {
    try { await app?.close() } finally {
      if (sandbox) await rm(sandbox, { recursive: true, force: true })
    }
  })

  const authenticatedGet = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } })

  for (const [url, field] of repeatedQueries) {
    it(`rejects repeated ${field} in ${url}`, async () => {
      const response = await authenticatedGet(url)
      assert.equal(response.statusCode, 400)
      assert.deepEqual(response.json(), { error: `${field} must be a single string` })
    })
  }

  it('requires a session for scalar and repeated queries', async () => {
    for (const url of [
      '/api/search?q=light&modules=ASV',
      '/api/compare/John/3/16?modules=ASV',
      ...repeatedQueries.map(([url]) => url)
    ]) {
      const response = await app.inject(url)
      assert.equal(response.statusCode, 401, url)
      assert.deepEqual(response.json(), { error: 'Authentication required' }, url)
    }
  })

  it('keeps the empty result for missing, empty, and whitespace search terms', async () => {
    for (const url of ['/api/search', '/api/search?q=', '/api/search?q=%20%09']) {
      const response = await authenticatedGet(url)
      assert.equal(response.statusCode, 200, url)
      assert.deepEqual(response.json(), { query: '', results: [] }, url)
    }
  })

  it('rejects an invalid search scope', async () => {
    const response = await authenticatedGet('/api/search?q=light&scope=invalid')
    assert.equal(response.statusCode, 400)
    assert.deepEqual(response.json(), { error: 'Invalid search scope' })
  })

  it('trims scalar search text and accepts both scalar and comma-separated module selections', async (t) => {
    const fixtures = await installStudySwordFixtures(t, sword)
    for (const selection of [fixtures.slice(0, 1), fixtures]) {
      const modules = encodeURIComponent(selection.map(({ module }) => module).join(', '))
      const search = await authenticatedGet(`/api/search?q=%20beginning%20&modules=${modules}`)
      assert.equal(search.statusCode, 200)
      assert.deepEqual(search.json(), {
        query: 'beginning', count: selection.length,
        results: selection.map(({ module, content }) => ({
          kind: 'scripture', module, book: 'John', bookName: 'John', chapter: 1, verse: 1, content
        }))
      })

      const compare = await authenticatedGet(`/api/compare/John/1/1?modules=${modules}`)
      assert.equal(compare.statusCode, 200)
      assert.deepEqual(compare.json(), {
        book: 'John', bookName: 'John', chapter: 1, verseStart: 1, verseEnd: 1,
        translations: selection.map(({ module, license, content }) => ({
          module, hasStrongs: false, license, status: 'same', verses: [{ n: 1, chapter: 1, text: content }]
        }))
      })
    }
  })

  it('keeps translation visibility account-local, counts pins, and never removes the native files', async (t) => {
    const [{ module, content }] = await installStudySwordFixtures(t, sword)
    const a = await provisionMemberSession(app, cookie, 'VisibilityReaderA')
    const b = await provisionMemberSession(app, cookie, 'VisibilityReaderB')
    const path = `/api/sources/${encodeURIComponent(module)}`
    const configuration = join(sword.SWORD_DATA_DIR, 'mods.d', `${module}.conf`)
    const before = await readFile(configuration)
    const installed = async (account: string) => {
      const result = await app.inject({ url: '/api/sources/installed', headers: { cookie: account } })
      assert.equal(result.statusCode, 200)
      const found = result.json().modules.find((row: { name: string }) => row.name === module)
      assert.ok(found)
      return found
    }
    const visibility = (account: string, visible: boolean) => app.inject({
      method: 'PUT', url: path + '/visibility', headers: { cookie: account }, payload: { visible }
    })
    const pin = (account: string, pinned: boolean) => app.inject({
      method: 'PUT', url: path + '/pin', headers: { cookie: account }, payload: { pinned }
    })
    const count = async (visibleAccounts: number, memberPins: number, adminPinned: boolean) => {
      assert.deepEqual((await installed(cookie)).references, {
        visibleAccounts, memberPins, adminPinned, total: visibleAccounts + memberPins + Number(adminPinned)
      })
    }
    assert.equal((await installed(a)).visible, true)
    assert.equal((await installed(b)).visible, true)
    assert.equal((await installed(a)).references, undefined)
    await count(3, 0, false)

    const saved = await app.inject({
      method: 'PUT', url: '/api/me/preferences?readerTypography=1', headers: { cookie: a },
      payload: { preferences: { defaultModuleName: module, compareModuleNames: [module] }, updated_at: 100 }
    })
    assert.equal(saved.statusCode, 200)
    await count(3, 1, false)
    assert.deepEqual((await visibility(a, false)).json(), { visible: false })
    assert.equal((await installed(a)).visible, false)
    assert.equal((await installed(b)).visible, true)
    assert.equal((await installed(cookie)).visible, true)
    await count(2, 1, false)
    const read = await app.inject({ url: `/api/read/${encodeURIComponent(module)}/John/1`, headers: { cookie: b } })
    assert.equal(read.statusCode, 200, read.body)
    assert.equal(read.json().verses[0].text, content)
    assert.deepEqual(await readFile(configuration), before)
    assert.equal((await app.inject({ method: 'DELETE', url: path, headers: { cookie: a } })).statusCode, 403)
    assert.equal((await pin(a, true)).statusCode, 403)
    assert.equal((await pin(cookie, true)).statusCode, 200)
    await count(2, 1, true)
    assert.deepEqual((await visibility(a, true)).json(), { visible: true })
    assert.equal((await installed(a)).visible, true)
    await count(3, 1, true)
    assert.equal((await pin(cookie, false)).statusCode, 200)
    await count(3, 1, false)
    assert.deepEqual(await readFile(configuration), before)
  })

})
