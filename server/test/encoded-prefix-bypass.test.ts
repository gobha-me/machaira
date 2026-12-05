// Regression coverage for API authentication with percent-encoded prefixes and absolute-form targets.
// Private API paths require a session, and public API paths remain accessible anonymously.
// Requests use loopback, with an in-memory database and a SWORD mock.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import net from 'node:net'
import { register } from 'node:module'
import { after, before, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { SESSION_COOKIE } from '../src/auth.js'

const swordUrl = new URL('../src/sword.ts', import.meta.url).href
const mockSwordUrl = `data:text/javascript,${encodeURIComponent(`
  const calls = (globalThis.__aegisSwordCalls ??= [])
  const rec = (name) => async (...a) => { calls.push(name + ':' + JSON.stringify(a)); return [] }
  export const SWORD_DATA_DIR = ''
  export const compareRange = rec('compareRange'), ensureRepoConfig = rec('ensureRepoConfig'), getGeneralBookEntries = rec('getGeneralBookEntries'),
    getModuleBooks = rec('getModuleBooks'), installModule = rec('installModule'), listAvailableModules = rec('listAvailableModules'),
    listCatalog = rec('listCatalog'), listInstalledModules = rec('listInstalledModules'), listRepositories = rec('listRepositories'),
    lookupStrongs = rec('lookupStrongs'), mapModuleReferences = rec('mapModuleReferences'), readChapter = rec('readChapter'),
    readCommentaryChapter = rec('readCommentaryChapter'), readPlainChapter = rec('readPlainChapter'),
    readPlainChapterWithSummary = rec('readPlainChapterWithSummary'), refreshLocalModules = rec('refreshLocalModules'),
    refreshRepoConfig = rec('refreshRepoConfig'), repositoryDiagnostics = rec('repositoryDiagnostics'), searchModules = rec('searchModules'),
    uninstallModule = rec('uninstallModule')
`)}`
register(`data:text/javascript,${encodeURIComponent(`
  export async function resolve(s, c, n) { const r = await n(s, c); return r.url === ${JSON.stringify(swordUrl)} ? { url: ${JSON.stringify(mockSwordUrl)}, shortCircuit: true } : r }
`)}`)
const swordCalls = (): string[] => (
  (globalThis as typeof globalThis & { __aegisSwordCalls?: string[] }).__aegisSwordCalls ??= []
)
const { buildApp } = await import('../src/app.js')

let app: FastifyInstance
let port = 0
let adminToken = ''

function rawRequest(method: string, target: string, cookie?: string, body = ''): Promise<{ status: number; body: string }> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1')
    let buf = ''
    socket.on('data', (d) => { buf += d.toString() })
    socket.on('close', () => resolve({ status: Number(buf.split(' ')[1] ?? 0), body: buf.split('\r\n\r\n')[1] ?? '' }))
    socket.write(`${method} ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\n${cookie ? `Cookie: ${SESSION_COOKIE}=${cookie}\r\n` : ''}${body ? 'Content-Type: application/json\r\n' : ''}Content-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`)
    setTimeout(() => socket.destroy(), 2500)
  })
}

before(async () => {
  app = await buildApp({ databasePath: ':memory:', secretKey: randomBytes(32), logger: false })
  const boot = await app.inject({ method: 'POST', url: '/api/auth/bootstrap', payload: { username: 'Owner', password: 'fixture owner passphrase' } })
  adminToken = boot.cookies.find((c) => c.name === SESSION_COOKIE)!.value
  await app.listen({ host: '127.0.0.1', port: 0 })
  port = (app.server.address() as net.AddressInfo).port
  swordCalls().length = 0
})
after(async () => { await app.close() })

describe('API authentication across request-target spellings (loopback)', () => {
  it('requires a session for the plain installed sources path', async () => {
    assert.equal((await rawRequest('GET', '/api/sources/installed')).status, 401)
  })
  it('serves installed sources to an admin with either prefix spelling', async () => {
    for (const target of ['/api/sources/installed', '/%61pi/sources/installed']) {
      const r = await rawRequest('GET', target, adminToken)
      assert.equal(r.status, 200, `${target} returned ${r.body}`)
    }
  })
  it('serves health checks anonymously with either prefix spelling', async () => {
    for (const target of ['/api/health', '/%61pi/health']) {
      const r = await rawRequest('GET', target)
      assert.equal(r.status, 200, `${target} returned ${r.body}`)
    }
  })
  for (const [label, target] of [
    ['percent-encoded api prefix', '/%61pi/sources/installed'],
    ['percent-encoded p in the api prefix', '/a%70i/sources/installed'],
    ['percent-encoded i in the api prefix', '/ap%69/sources/installed'],
    ['uppercase hex in sources with an encoded api prefix', '/%61pi/s%6Furces/installed'],
    ['uppercase hex in installed with an encoded api prefix', '/%61pi/sources/insta%6Cled'],
    ['absolute-form request target', 'http://127.0.0.1/api/sources/installed'],
    ['unknown path with an encoded api prefix', '/%61pi/does-not-exist'],
  ] as const) {
    it(`rejects an anonymous request with ${label}`, async () => {
      const r = await rawRequest('GET', target)
      assert.equal(r.status, 401, r.body)
    })
  }
  it('anonymous caller cannot uninstall / install / refresh through the encoded prefix', async () => {
    swordCalls().length = 0
    const results = [
      await rawRequest('DELETE', '/%61pi/sources/WEB'),
      await rawRequest('POST', '/%61pi/sources/install', undefined, JSON.stringify({ repository: 'CrossWire', module: 'WEB' })),
      await rawRequest('POST', '/%61pi/repositories/refresh', undefined, '{}'),
    ]
    assert.deepEqual(results.map((r) => r.status), [401, 401, 401], JSON.stringify(results))
    assert.deepEqual(swordCalls().filter((c) => /^(uninstallModule|installModule|refreshRepoConfig|refreshLocalModules)/.test(c)), [])
  })
})
