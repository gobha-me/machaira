import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { it } from 'node:test'
import { buildApp } from '../src/app.ts'

it('scopes plans to the session and merges operations across devices until a reset', async t => {
  const app = await buildApp({ databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false })
  t.after(() => app.close())
  const root = '/api/me/reading-plans'
  assert.equal((await app.inject({ url: root })).statusCode, 401)
  const owner = await app.inject({ method: 'POST', url: '/api/auth/bootstrap', payload: { username: 'Owner', password: 'correct horse battery staple' } })
  const cookie = String(owner.headers['set-cookie']).split(';')[0]
  const password = 'reader secure password'
  await app.inject({ method: 'POST', url: '/api/users', headers: { cookie }, payload: { username: 'Reader', password, role: 'member' } })
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'Reader', password } })
  const changed = await app.inject({ method: 'POST', url: '/api/auth/password',
    headers: { cookie: String(login.headers['set-cookie']).split(';')[0] },
    payload: { currentPassword: password, newPassword: 'reader permanent password' } })
  const member = String(changed.headers['set-cookie']).split(';')[0]
  const get = (session = cookie) => app.inject({ url: root, headers: { cookie: session } })
  const write = (path: string, payload: object, version?: number, session = cookie) =>
    app.inject({ method: path.includes('/', 1) || path === '/import' ? 'POST' : 'PUT', url: root + path,
      headers: { cookie: session, ...(version ? { 'if-match': String(version) } : {}) }, payload })
  const plan = '/bible-year'
  const metadata = { enabled: true, startedOn: '2026-03-08' }
  assert.equal((await write(plan, metadata)).json().version, 1)
  assert.equal((await get()).headers.etag, '1')
  assert.equal((await get(member)).body, 'null')
  assert.equal((await write(plan, { enabled: false, startedOn: null }, undefined, member)).statusCode, 200)
  const progress = (op: string, keys: string[]) => write(plan + '/progress', { version: 1, ops: [{ op, keys }] })
  await progress('mark', ['Gen/1'])
  assert.deepEqual((await progress('mark', ['Gen/4'])).json().marked, ['Gen/1', 'Gen/4'])
  await progress('unmark', ['Gen/1'])
  assert.deepEqual((await progress('mark', ['Gen/5'])).json().marked, ['Gen/4', 'Gen/5'])
  const legacy = { enabled: false, startDate: '2026-03-07', completed: ['Gen/6'] }
  const imported = (await write('/import', legacy)).json()
  assert.deepEqual(imported.marked, ['Gen/4', 'Gen/5', 'Gen/6'])
  assert.equal(imported.startedOn, metadata.startedOn)
  assert.deepEqual((await write('/import', legacy)).json(), imported)
  assert.equal((await write('/other', metadata)).statusCode, 404)
  for (const bad of [['Gen/51'], ['Tob/1'], [], ['x'.repeat(70000)]]) {
    assert.equal((await progress('mark', bad)).statusCode, 400)
  }
  assert.equal((await progress('remove', ['Gen/1'])).statusCode, 400)
  assert.equal((await write(plan, { ...metadata, startedOn: '2026-02-29' }, 1)).statusCode, 400)
  assert.equal((await write(plan, { ...metadata, userId: 'other' }, 1)).statusCode, 400)
  assert.deepEqual((await get()).json(), imported)
  const updated = await write(plan, { ...metadata, startedOn: '2026-03-09' }, 1)
  assert.equal(updated.json().version, 2)
  // An offline mark survives a metadata revision but never crosses a reset.
  assert.equal((await progress('mark', ['Gen/1'])).statusCode, 200)
  assert.equal((await write(plan + '/reset', {}, 1)).statusCode, 412)
  const reset = (await write(plan + '/reset', { today: '2026-03-11' }, 2)).json()
  assert.ok(reset.version > 2)
  assert.equal(reset.startedOn, '2026-03-11')
  assert.equal((await progress('mark', ['Gen/1'])).statusCode, 412)
  assert.equal((await write(plan + '/progress', { version: 2, ops: [{ op: 'mark', keys: ['Gen/1'] }] })).statusCode, 412)
  assert.equal((await write(plan, metadata, 1)).statusCode, 412)
  assert.deepEqual((await get()).json().marked, [])
  assert.equal((await get(member)).json().enabled, false)
  assert.deepEqual((await get(member)).json().marked, [])
})
