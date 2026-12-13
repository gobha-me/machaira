import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { it, type TestContext } from 'node:test'
import { buildApp } from '../src/app.ts'
import { provisionMemberSession } from './fixtures/member-session.ts'

const url = '/api/me/preferences'
const fullUrl = url + '?readerTypography=1'

async function setup(t: TestContext) {
  const app = await buildApp({ databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false })
  t.after(() => app.close())
  const owner = await app.inject({
    method: 'POST', url: '/api/auth/bootstrap',
    payload: { username: 'Owner', password: 'owner bootstrap password' }
  })
  assert.equal(owner.statusCode, 201)
  const cookie = String(owner.headers['set-cookie']).split(';')[0]
  const patch = (payload: object, session = cookie) =>
    app.inject({ method: 'PATCH', url, headers: { cookie: session }, payload })
  const read = async (session = cookie) => (await app.inject({ url: fullUrl, headers: { cookie: session } })).json()
  return { app, cookie, patch, read }
}

it('PATCH preserves the latest choices on other devices and returns the full typography view', async (t) => {
  const { app, cookie, patch, read } = await setup(t)
  const preferences = {
    theme: 'paper', defaultModuleName: 'WEB', compareModuleNames: ['KJV', 'ASV'], commentaryModuleName: null,
    lineHeight: 1.85, maxLineWidth: 620, verseLayout: 'verse-per-line', readerFont: 'lexend',
    browserVoiceURI: 'device:English Voice', readingMode: 'pages', simpleMode: true, followAlong: false
  }
  const seed = await app.inject({ method: 'PUT', url: fullUrl, headers: { cookie }, payload: { preferences, updated_at: 100 } })
  assert.equal(seed.statusCode, 200)
  const desktop = await patch({ set: { defaultModuleName: 'KJV' }, at: 102 })
  assert.equal(desktop.statusCode, 200)
  const phone = await patch({ set: { theme: 'ink' }, at: 103 })
  assert.equal(phone.statusCode, 200)
  const expected = { ...preferences, defaultModuleName: 'KJV', theme: 'ink' }
  assert.deepEqual(phone.json(), { preferences: expected, updated_at: 103 })
  assert.deepEqual(await read(), phone.json())

  const legacy = await app.inject({
    method: 'PUT', url, headers: { cookie }, payload: { preferences: { theme: 'paper', defaultModuleName: 'WEB' }, updated_at: 101 }
  })
  assert.equal(legacy.statusCode, 200)
  assert.deepEqual(await read(), phone.json())

  const clear = await patch({ set: { readerFont: null, browserVoiceURI: null }, at: 104 })
  assert.deepEqual(clear.json(), { preferences: { ...expected, readerFont: null, browserVoiceURI: null }, updated_at: 104 })
  assert.deepEqual(await read(), clear.json())
})

it('ignores a delayed PATCH and keeps the timestamp that guards against stale legacy PUTs', async (t) => {
  const { app, cookie, patch, read } = await setup(t)
  const current = { preferences: { theme: 'ink', defaultModuleName: 'KJV' }, updated_at: 103 }
  assert.equal((await patch({ set: { defaultModuleName: 'KJV' }, at: 102 })).statusCode, 200)
  assert.deepEqual((await patch({ set: { theme: 'ink' }, at: 103 })).json(), current)

  const delayed = await patch({ set: { theme: 'paper', simpleMode: true }, at: 50 })
  assert.equal(delayed.statusCode, 200)
  assert.deepEqual(delayed.json(), current)
  assert.deepEqual(await read(), current)

  const legacy = await app.inject({
    method: 'PUT', url, headers: { cookie },
    payload: { preferences: { theme: 'cream', defaultModuleName: 'WEB' }, updated_at: 60 }
  })
  assert.equal(legacy.statusCode, 200)
  assert.deepEqual(legacy.json(), current)
  assert.deepEqual(await read(), current)
})

it('PATCH rejects the entire request for invalid fields or malformed envelopes', async (t) => {
  const { app, cookie, patch, read } = await setup(t)
  const original = { preferences: { theme: 'ink', simpleMode: true }, updated_at: 100 }
  assert.equal((await app.inject({ method: 'PUT', url: fullUrl, headers: { cookie }, payload: original })).statusCode, 200)
  const set = { theme: 'paper' }
  for (const payload of [
    { at: 101 }, { set }, { set: {}, at: 101 }, { set: [], at: 101 }, { set: null, at: 101 },
    { set, at: 101, user_id: 'other' },
    ...['101', null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1].map(at => ({ set, at })),
    ...[{ unknown: true }, { toString: true }, { simpleMode: 'false' }, { textScale: 1.41 },
      { readerFont: 'unknown' }, { lineHeight: 1.8 }, { dyslexiaPresetSnapshot: {} }
    ].map(invalid => ({ set: { ...set, ...invalid }, at: 101 }))
  ]) {
    const response = await patch(payload)
    assert.equal(response.statusCode, 400, JSON.stringify(payload))
    assert.match(response.json().error, /\S/)
    assert.deepEqual(await read(), original)
  }
})

it('PATCH keeps the preset on unrelated or unchanged values and dismisses it on each manual override', async (t) => {
  const { patch, read } = await setup(t)
  const snapshot = { theme: 'paper', extraSpacing: false, readerFont: null, lineHeight: 1.7 }
  const preset = { theme: 'cream', extraSpacing: true, readerFont: 'atkinson', lineHeight: 2, dyslexiaPresetSnapshot: snapshot }
  let at = 100
  for (const set of [{ theme: 'ink' }, { extraSpacing: false }, { readerFont: null }, { lineHeight: 1.7 }]) {
    assert.equal((await patch({ set: preset, at: ++at })).statusCode, 200)
    const kept = await patch({ set: { simpleMode: true, lineHeight: 2 }, at: ++at })
    assert.deepEqual(kept.json(), { preferences: { ...preset, simpleMode: true }, updated_at: at })
    const changed = await patch({ set, at: ++at })
    assert.deepEqual(changed.json(), {
      preferences: { ...preset, simpleMode: true, ...set, dyslexiaPresetSnapshot: null }, updated_at: at
    })
    assert.deepEqual(await read(), changed.json())
  }
})

it('PATCH requires authentication, creates isolated member rows and lets the later request win on a tie', async (t) => {
  const { app, cookie, patch, read } = await setup(t)
  const a = await provisionMemberSession(app, cookie, 'Alice')
  const b = await provisionMemberSession(app, cookie, 'Bob')
  const payload = { set: { theme: 'ink' }, at: 100 }
  assert.equal((await app.inject({ method: 'PATCH', url, payload })).statusCode, 401)
  const other = { theme: 'cream', readerFont: 'lexend', simpleMode: true }
  assert.equal((await patch({ set: other, at: 100 }, b)).statusCode, 200)
  assert.deepEqual((await patch(payload, a)).json(), { preferences: payload.set, updated_at: 100 })
  assert.equal((await patch({ set: { theme: 'paper' }, at: 100 }, a)).statusCode, 200)
  assert.equal((await read(a)).preferences.theme, 'paper')
  assert.deepEqual(await read(b), { preferences: other, updated_at: 100 })
})
