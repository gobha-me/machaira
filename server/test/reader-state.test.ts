import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'
import { buildApp } from '../src/app.ts'
import { openDatabase } from '../src/database.ts'
import { rollbackSemanticV15 } from './fixtures/semantic-schema.ts'

const cursor = { moduleName: 'WEB', book: 'Gen', chapter: 2, updated_at: 100 }
const legacyPrefs = {
  theme: 'ink', followAlong: false, studyPartnerOpen: true, textScale: 0.9, extraSpacing: true
}
const typography = { lineHeight: 2.2, maxLineWidth: 280, verseLayout: 'verse-per-line' }
const prefs = {
  preferences: { ...legacyPrefs, ...typography },
  updated_at: 100
}
const legacyPreferencesUrl = '/api/me/preferences'
const typographyPreferencesUrl = '/api/me/preferences?readerTypography=1'

it('isolates both reader resources, authenticates every method, and keeps newer writes including ties', async () => {
  const app = await buildApp({ databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false })
  try {
    const owner = await app.inject({ method: 'POST', url: '/api/auth/bootstrap', payload: { username: 'Owner', password: 'correct horse battery staple' } })
    const ownerCookie = String(owner.headers['set-cookie']).split(';')[0]
    await app.inject({ method: 'POST', url: '/api/users', headers: { cookie: ownerCookie }, payload: { username: 'Reader', password: 'reader secure password', role: 'member' } })
    const member = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'Reader', password: 'reader secure password' } })
    const changed = await app.inject({
      method: 'POST', url: '/api/auth/password',
      headers: { cookie: String(member.headers['set-cookie']).split(';')[0] },
      payload: { currentPassword: 'reader secure password', newPassword: 'reader permanent password' }
    })
    assert.equal(changed.statusCode, 204)
    const memberCookie = String(changed.headers['set-cookie']).split(';')[0]
    for (const [url, value, changed] of [
      ['/api/me/reading-cursor', cursor, { ...cursor, chapter: 3 }],
      [typographyPreferencesUrl, prefs, {
        ...prefs, preferences: { theme: 'paper', textScale: 1.4, extraSpacing: false, lineHeight: 1.5, maxLineWidth: 760, verseLayout: 'paragraph' }
      }]
    ] as const) {
      for (const method of ['GET', 'PUT'] as const) {
        assert.equal((await app.inject({ method, url, ...(method === 'PUT' ? { payload: value } : {}) })).statusCode, 401)
      }
      const put = (cookie: string, payload: object) => app.inject({ method: 'PUT', url, headers: { cookie }, payload })
      assert.equal((await app.inject({ url, headers: { cookie: ownerCookie } })).body, 'null')
      assert.deepEqual((await put(ownerCookie, value)).json(), value)
      assert.equal((await app.inject({ url, headers: { cookie: memberCookie } })).body, 'null')
      assert.deepEqual((await put(memberCookie, { ...changed, updated_at: 101 })).json(), { ...changed, updated_at: 101 })
      assert.deepEqual((await app.inject({ url, headers: { cookie: ownerCookie } })).json(), value)
      for (const updated_at of [99, 100]) {
        const stale = await put(ownerCookie, { ...changed, updated_at })
        assert.equal(stale.statusCode, 200)
        assert.deepEqual(stale.json(), value)
      }
      assert.deepEqual((await put(ownerCookie, { ...changed, updated_at: 102 })).json(), { ...changed, updated_at: 102 })
      assert.deepEqual((await app.inject({ url, headers: { cookie: memberCookie } })).json(), { ...changed, updated_at: 101 })
    }

    const url = '/api/me/preferences'
    const accountTints = [
      { cookie: ownerCookie, saved: { preferences: { theme: 'cream', simpleMode: true }, updated_at: 103 } },
      { cookie: memberCookie, saved: { preferences: { theme: 'softBlue', simpleMode: false }, updated_at: 103 } }
    ]
    for (const { cookie, saved } of accountTints) {
      const response = await app.inject({ method: 'PUT', url, headers: { cookie }, payload: saved })
      assert.equal(response.statusCode, 200)
      assert.deepEqual(response.json(), saved)
    }
    for (const { cookie, saved } of accountTints) {
      const response = await app.inject({ url, headers: { cookie } })
      assert.equal(response.statusCode, 200)
      assert.deepEqual(response.json(), saved)
    }
    // Old clients omitting this preference preserve it; explicit false switches it off.
    const older = await app.inject({ method: 'PUT', url, headers: { cookie: ownerCookie },
      payload: { preferences: { theme: 'paper' }, updated_at: 104 } })
    assert.deepEqual(older.json(), { preferences: { theme: 'paper', simpleMode: true }, updated_at: 104 })
    const off = await app.inject({ method: 'PUT', url, headers: { cookie: ownerCookie },
      payload: { preferences: { simpleMode: false }, updated_at: 105 } })
    assert.deepEqual(off.json(), { preferences: { simpleMode: false }, updated_at: 105 })

    const eink = { preferences: { theme: 'eink', accent: '#3B5280' }, updated_at: 106 }
    const response = await app.inject({ method: 'PUT', url, headers: { cookie: ownerCookie }, payload: eink })
    assert.equal(response.statusCode, 200)
    assert.deepEqual((await app.inject({ url, headers: { cookie: ownerCookie } })).json(), {
      ...eink, preferences: { ...eink.preferences, simpleMode: false }
    })
    assert.deepEqual((await app.inject({ url, headers: { cookie: memberCookie } })).json(), accountTints[1]!.saved)
  } finally { await app.close() }
})

it('rejects malformed, oversized and coercible inputs without changing stored data; drops unknown preference keys', async () => {
  const app = await buildApp({ databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false })
  try {
    const login = await app.inject({ method: 'POST', url: '/api/auth/bootstrap', payload: { username: 'Owner', password: 'correct horse battery staple' } })
    const headers = { cookie: String(login.headers['set-cookie']).split(';')[0] }
    const put = (url: string, payload: unknown) => app.inject({ method: 'PUT', url, headers: { ...headers, 'content-type': 'application/json' }, payload: JSON.stringify(payload) })
    for (const [url, value, invalid] of [
      ['/api/me/reading-cursor', cursor, [
        { moduleName: '../WEB' }, { moduleName: 'WEB/KJV' }, { moduleName: 'x'.repeat(129) }, { moduleName: 1 },
        { book: '' }, { book: {} }, { book: 'x'.repeat(33) }, { chapter: 0 }, { chapter: -1 }, { chapter: 1.5 }, { chapter: '2' },
        { chapter: Number.MAX_SAFE_INTEGER + 1 }, { updated_at: -1 }, { updated_at: 1.1 }, { updated_at: '101' },
        { updated_at: Number.MAX_SAFE_INTEGER + 1 }, { user_id: 'another-user' }
      ]],
      [typographyPreferencesUrl, prefs, [
        { preferences: null }, { preferences: [] }, { preferences: { theme: 'sepia' } },
        { preferences: { followAlong: 'false' } },
        ...['false', 0, 1, null, [], {}].map((simpleMode) => ({ preferences: { simpleMode } })), { preferences: { textScale: 0.89 } }, { preferences: { textScale: 1.41 } },
        { preferences: { ...prefs.preferences, lineHeight: '2.2' }, updated_at: 101 },
        { preferences: { ...prefs.preferences, maxLineWidth: 761 }, updated_at: 101 },
        { preferences: { ...prefs.preferences, verseLayout: 'poetry' }, updated_at: 101 },
        ...['false', 0, 1, null, [], {}].map((studyPartnerOpen) => ({ preferences: { studyPartnerOpen } })),
        { preferences: { accent: 'red' } }, { preferences: { defaultModuleName: '../WEB' } },
        { preferences: { compareModuleNames: ['WEB', 1] } }, { preferences: { compareModuleNames: Array(129).fill('WEB') } },
        { preferences: { commentaryModuleName: {} } }, { updated_at: null }, { updated_at: -1 }, { user_id: 'another-user' }
      ]]
    ] as const) {
      assert.equal((await put(url, value)).statusCode, 200)
      for (const payload of [null, [], 'value', {}, ...invalid.map((patch) => ({ ...value, ...patch }))]) {
        assert.equal((await put(url, payload)).statusCode, 400, JSON.stringify(payload))
      }
      assert.equal((await put(url, { ...value, padding: 'x'.repeat(16 * 1024) })).statusCode, 413)
      assert.deepEqual((await app.inject({ url, headers })).json(), value)
    }
    assert.deepEqual((await put(typographyPreferencesUrl, { preferences: { theme: 'ink', unknown: true, user_id: 'other' }, updated_at: 101 })).json(), {
      preferences: { theme: 'ink', ...typography }, updated_at: 101
    })
    const prototypeKey = await app.inject({ method: 'PUT', url: typographyPreferencesUrl, headers: { ...headers, 'content-type': 'application/json' }, payload: '{"preferences":{"__proto__":{"polluted":true}},"updated_at":102}' })
    assert.equal(prototypeKey.statusCode, 400)
  } finally { await app.close() }
})

it('preserves stored typography when a legacy client writes preferences', async () => {
  const app = await buildApp({ databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false })
  try {
    const login = await app.inject({ method: 'POST', url: '/api/auth/bootstrap', payload: { username: 'Owner', password: 'correct horse battery staple' } })
    const headers = { cookie: String(login.headers['set-cookie']).split(';')[0] }
    const seeded = await app.inject({ method: 'PUT', url: typographyPreferencesUrl, headers, payload: prefs })
    assert.equal(seeded.statusCode, 200)
    assert.deepEqual(seeded.json(), prefs)

    const read = await app.inject({ url: legacyPreferencesUrl, headers })
    assert.equal(read.statusCode, 200)
    const legacy = read.json<{ preferences: typeof legacyPrefs, updated_at: number }>()
    assert.deepEqual(legacy, { preferences: legacyPrefs, updated_at: 100 })
    const payload = { preferences: { ...legacy.preferences, theme: 'paper' }, updated_at: 101 }
    const written = await app.inject({ method: 'PUT', url: legacyPreferencesUrl, headers, payload })
    assert.equal(written.statusCode, 200)
    assert.deepEqual(written.json(), payload)

    const restored = await app.inject({ url: typographyPreferencesUrl, headers })
    assert.equal(restored.statusCode, 200)
    assert.deepEqual(restored.json(), { preferences: { ...payload.preferences, ...typography }, updated_at: 101 })
  } finally { await app.close() }
})

it('migrates an existing v10 database without losing users and persists reader state across reopen', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'reader-state-'))
  const filename = join(dir, 'test.sqlite')
  try {
    const initial = openDatabase(filename)
    rollbackSemanticV15(initial)
    initial.exec(`
      INSERT INTO users (id, username, username_normalized, password_hash, role, disabled_at, created_at)
        VALUES ('reader', 'Reader', 'reader', 'hash', 'member', NULL, 1);
      DROP TABLE reading_cursors;
      DROP TABLE user_preferences;
      DROP TABLE embedding_provider_opt_outs;
      ALTER TABLE users DROP COLUMN must_change_password;
      ALTER TABLE users DROP COLUMN setup_completed_at;
      DROP TABLE semantic_manual_starts;
      ALTER TABLE semantic_index_runs DROP COLUMN planned;
      ALTER TABLE semantic_index_runs DROP COLUMN restarted;
      ALTER TABLE semantic_index_runs DROP COLUMN retries;
      ALTER TABLE semantic_index_runs DROP COLUMN trigger;
      DELETE FROM schema_migrations WHERE version >= 11;
    `)
    initial.close()
    const migrated = openDatabase(filename)
    assert.equal((migrated.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number }).version, 19)
    migrated.prepare('INSERT INTO reading_cursors VALUES (?, ?, ?, ?, ?)').run('reader', 'WEB', 'Gen', 2, 100)
    migrated.prepare('INSERT INTO user_preferences VALUES (?, ?, ?)').run('reader', '{"theme":"ink"}', 100)
    migrated.close()
    const reopened = openDatabase(filename)
    assert.equal((reopened.prepare('SELECT chapter FROM reading_cursors').get() as { chapter: number }).chapter, 2)
    assert.equal((reopened.prepare('SELECT preferences_json FROM user_preferences').get() as { preferences_json: string }).preferences_json, '{"theme":"ink"}')
    reopened.exec("DELETE FROM users WHERE id = 'reader'")
    assert.equal(reopened.prepare('SELECT * FROM reading_cursors').all().length, 0)
    assert.equal(reopened.prepare('SELECT * FROM user_preferences').all().length, 0)
    reopened.close()
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('round-trips an optional browser voice and rejects malformed writes without replacing it', async (t) => {
  const app = await buildApp({ databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false })
  t.after(() => app.close())
  const login = await app.inject({
    method: 'POST', url: '/api/auth/bootstrap',
    payload: { username: 'Owner', password: 'owner bootstrap password' }
  })
  assert.equal(login.statusCode, 201)
  const headers = { cookie: String(login.headers['set-cookie']).split(';')[0] }
  const put = (browserVoiceURI: unknown, updated_at: number) => app.inject({
    method: 'PUT', url: typographyPreferencesUrl, headers,
    payload: { preferences: { theme: 'ink', browserVoiceURI }, updated_at }
  })
  const initial = await app.inject({
    method: 'PUT', url: typographyPreferencesUrl, headers,
    payload: { preferences: { theme: 'ink' }, updated_at: 100 }
  })
  assert.equal(initial.statusCode, 200)
  assert.deepEqual(initial.json(), { preferences: { theme: 'ink' }, updated_at: 100 })
  const voice = { preferences: { theme: 'ink', browserVoiceURI: 'device:English Voice' }, updated_at: 101 }
  const saved = await put(voice.preferences.browserVoiceURI, voice.updated_at)
  assert.equal(saved.statusCode, 200)
  assert.deepEqual(saved.json(), voice)
  for (const invalid of ['', ' device:English Voice', 'x'.repeat(513), 10, {}]) {
    const rejected = await put(invalid, 102)
    assert.equal(rejected.statusCode, 400)
    assert.deepEqual(rejected.json(), { error: 'Invalid preferences' })
  }
  const read = await app.inject({ url: typographyPreferencesUrl, headers })
  assert.equal(read.statusCode, 200)
  assert.deepEqual(read.json(), voice)
})

it('keeps reader font choices per account, preserves them through older writes, and accepts an explicit reset', async (t) => {
  const app = await buildApp({ databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false })
  t.after(() => app.close())
  const owner = await app.inject({ method: 'POST', url: '/api/auth/bootstrap', payload: { username: 'Owner', password: 'owner bootstrap password' } })
  const ownerCookie = String(owner.headers['set-cookie']).split(';')[0]
  const created = await app.inject({ method: 'POST', url: '/api/users', headers: { cookie: ownerCookie }, payload: { username: 'Reader', password: 'reader temporary password', role: 'member' } })
  assert.equal(created.statusCode, 201)
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'Reader', password: 'reader temporary password' } })
  const changed = await app.inject({ method: 'POST', url: '/api/auth/password', headers: { cookie: String(login.headers['set-cookie']).split(';')[0] }, payload: { currentPassword: 'reader temporary password', newPassword: 'reader permanent password' } })
  assert.equal(changed.statusCode, 204)
  const memberCookie = String(changed.headers['set-cookie']).split(';')[0]
  const put = (cookie: string, preferences: object, updated_at: number, url = typographyPreferencesUrl) => app.inject({ method: 'PUT', url, headers: { cookie }, payload: { preferences, updated_at } })
  const get = (cookie: string, url = typographyPreferencesUrl) => app.inject({ url, headers: { cookie } })
  for (const [cookie, readerFont] of [[ownerCookie, 'atkinson'], [memberCookie, 'opendyslexic']] as const) {
    const response = await put(cookie, { readerFont }, 100)
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.json(), { preferences: { readerFont }, updated_at: 100 })
  }
  assert.deepEqual((await get(ownerCookie)).json(), { preferences: { readerFont: 'atkinson' }, updated_at: 100 })
  assert.deepEqual((await get(memberCookie)).json(), { preferences: { readerFont: 'opendyslexic' }, updated_at: 100 })
  assert.equal((await put(ownerCookie, { readerFont: 'not-a-font' }, 101)).statusCode, 400)
  assert.deepEqual((await get(ownerCookie)).json(), { preferences: { readerFont: 'atkinson' }, updated_at: 100 })
  const legacy = await get(ownerCookie, legacyPreferencesUrl)
  assert.deepEqual(legacy.json(), { preferences: {}, updated_at: 100 })
  assert.equal((await put(ownerCookie, { theme: 'ink' }, 102, legacyPreferencesUrl)).statusCode, 200)
  assert.deepEqual((await get(ownerCookie)).json(), { preferences: { theme: 'ink', readerFont: 'atkinson' }, updated_at: 102 })
  assert.equal((await put(ownerCookie, { theme: 'ink', readerFont: 'lexend' }, 103)).statusCode, 200)
  assert.deepEqual((await get(ownerCookie)).json(), { preferences: { theme: 'ink', readerFont: 'lexend' }, updated_at: 103 })
  assert.equal((await put(ownerCookie, { theme: 'ink', readerFont: null }, 104)).statusCode, 200)
  assert.deepEqual((await get(ownerCookie)).json(), { preferences: { theme: 'ink', readerFont: null }, updated_at: 104 })
  assert.deepEqual((await get(memberCookie)).json(), { preferences: { readerFont: 'opendyslexic' }, updated_at: 100 })
})


it('round-trips the preset snapshot, preserves compatible legacy writes and clears manual overrides', async (t) => {
  const app = await buildApp({ databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false })
  t.after(() => app.close())
  const owner = await app.inject({ method: 'POST', url: '/api/auth/bootstrap', payload: { username: 'Owner', password: 'owner bootstrap password' } })
  const ownerCookie = String(owner.headers['set-cookie']).split(';')[0]
  const created = await app.inject({ method: 'POST', url: '/api/users', headers: { cookie: ownerCookie }, payload: { username: 'Reader', password: 'reader temporary password', role: 'member' } })
  assert.equal(created.statusCode, 201)
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'Reader', password: 'reader temporary password' } })
  const changed = await app.inject({ method: 'POST', url: '/api/auth/password', headers: { cookie: String(login.headers['set-cookie']).split(';')[0] }, payload: { currentPassword: 'reader temporary password', newPassword: 'reader permanent password' } })
  assert.equal(changed.statusCode, 204)
  const memberCookie = String(changed.headers['set-cookie']).split(';')[0]
  const snapshot = { theme: 'softBlue', extraSpacing: false, lineHeight: 1.7, readerFont: 'lexend' }
  const applied = { theme: 'cream', extraSpacing: true, lineHeight: 2, readerFont: 'atkinson', dyslexiaPresetSnapshot: snapshot }
  const put = (preferences: object, updated_at: number, url = typographyPreferencesUrl) => app.inject({
    method: 'PUT', url, headers: { cookie: ownerCookie }, payload: { preferences, updated_at }
  })
  const read = (cookie = ownerCookie) => app.inject({ url: typographyPreferencesUrl, headers: { cookie } })
  assert.deepEqual((await put(applied, 100)).json(), { preferences: applied, updated_at: 100 })
  assert.equal((await read(memberCookie)).body, 'null')
  assert.equal((await put({ ...applied, dyslexiaPresetSnapshot: { ...snapshot, lineHeight: 99 } }, 101)).statusCode, 400)
  assert.deepEqual((await read()).json(), { preferences: applied, updated_at: 100 })
  const legacy = { theme: 'cream', extraSpacing: true, followAlong: false }
  const saved = await put(legacy, 102, legacyPreferencesUrl)
  assert.deepEqual(saved.json(), { preferences: legacy, updated_at: 102 })
  assert.deepEqual((await read()).json(), { preferences: { ...applied, ...legacy }, updated_at: 102 })
  const manual = { theme: 'ink', extraSpacing: true, followAlong: false }
  assert.equal((await put(manual, 103, legacyPreferencesUrl)).statusCode, 200)
  assert.deepEqual((await read()).json(), { preferences: { ...applied, ...manual, dyslexiaPresetSnapshot: null }, updated_at: 103 })
  assert.deepEqual((await put({ ...snapshot, dyslexiaPresetSnapshot: null }, 104)).json(), {
    preferences: { ...snapshot, dyslexiaPresetSnapshot: null }, updated_at: 104
  })
})

it('clears the preset snapshot after an isolated typography change without a snapshot', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dyslexia-preset-'))
  const databasePath = join(dir, 'test.sqlite')
  const app = await buildApp({ databasePath, secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false })
  const db = openDatabase(databasePath)
  t.after(async () => {
    db.close()
    await app.close()
    await rm(dir, { recursive: true, force: true })
  })
  const owner = await app.inject({ method: 'POST', url: '/api/auth/bootstrap', payload: { username: 'Owner', password: 'owner bootstrap password' } })
  assert.equal(owner.statusCode, 201)
  const headers = { cookie: String(owner.headers['set-cookie']).split(';')[0] }
  const put = (url: string, preferences: object, updated_at: number) => app.inject({
    method: 'PUT', url, headers, payload: { preferences, updated_at }
  })
  const snapshot = { theme: 'paper', extraSpacing: false, readerFont: 'lexend', lineHeight: 1.7 }
  const preset = { theme: 'cream', extraSpacing: true, readerFont: 'atkinson', lineHeight: 2 }
  const setStoredPreferences = db.prepare('UPDATE user_preferences SET preferences_json = ?')
  let updatedAt = 100
  const assertStored = async (preferences: object) => {
    const stored = await app.inject({ url: typographyPreferencesUrl, headers })
    assert.equal(stored.statusCode, 200)
    assert.deepEqual(stored.json(), { preferences, updated_at: updatedAt })
  }

  for (const [field, patch] of [
    ['readerFont', { readerFont: 'lexend' }],
    ['lineHeight', { lineHeight: 1.7 }]
  ] as const) {
    await t.test(`${field} only via the typography URL`, async () => {
      const applied = { ...preset, dyslexiaPresetSnapshot: snapshot }
      const seeded = await put(typographyPreferencesUrl, applied, ++updatedAt)
      assert.equal(seeded.statusCode, 200)
      assert.deepEqual(seeded.json(), { preferences: applied, updated_at: updatedAt })

      const unchanged = await put(typographyPreferencesUrl, preset, ++updatedAt)
      assert.equal(unchanged.statusCode, 200)
      assert.deepEqual(unchanged.json(), { preferences: applied, updated_at: updatedAt })

      const changed = { ...preset, ...patch }
      const saved = await put(typographyPreferencesUrl, changed, ++updatedAt)
      assert.equal(saved.statusCode, 200)
      await assertStored({ ...changed, dyslexiaPresetSnapshot: null })
    })

    await t.test(`stored ${field} mismatch via the legacy URL`, async () => {
      const changed = { ...preset, ...patch }
      // Legacy writes omit typography. Seed an inconsistent stored snapshot
      // to exercise the fallback to the saved font or line height.
      assert.equal(setStoredPreferences.run(JSON.stringify({ ...changed, dyslexiaPresetSnapshot: snapshot })).changes, 1)
      const legacy = { theme: preset.theme, extraSpacing: preset.extraSpacing }
      const saved = await put(legacyPreferencesUrl, legacy, ++updatedAt)
      assert.equal(saved.statusCode, 200)
      assert.deepEqual(saved.json(), { preferences: legacy, updated_at: updatedAt })
      await assertStored({ ...changed, dyslexiaPresetSnapshot: null })
    })
  }
})

it('keeps the reading mode when older clients omit it and lets members switch back to scroll', async () => {
  const app = await buildApp({ databasePath: ':memory:', secretKey: randomBytes(32), logger: false, registerFeatureRoutes: false })
  try {
    const login = await app.inject({ method: 'POST', url: '/api/auth/bootstrap', payload: { username: 'Owner', password: 'correct horse battery staple' } })
    const headers = { cookie: String(login.headers['set-cookie']).split(';')[0] }
    const write = (url: string, preferences: object, updated_at: number) =>
      app.inject({ method: 'PUT', url, headers, payload: { preferences, updated_at } })
    const read = () => app.inject({ url: typographyPreferencesUrl, headers })
    assert.equal((await write(typographyPreferencesUrl, { readingMode: 'pages' }, 100)).json().preferences.readingMode, 'pages')
    const legacyRead = await app.inject({ url: legacyPreferencesUrl, headers })
    assert.deepEqual(legacyRead.json(), { preferences: {}, updated_at: 100 })
    const legacyWrite = await write(legacyPreferencesUrl, { theme: 'ink', readingMode: 'scroll' }, 101)
    assert.equal(legacyWrite.statusCode, 200)
    assert.deepEqual(legacyWrite.json(), { preferences: { theme: 'ink' }, updated_at: 101 })
    assert.equal((await read()).json().preferences.readingMode, 'pages')
    assert.equal((await write(typographyPreferencesUrl, { readingMode: 'page' }, 102)).statusCode, 400)
    assert.equal((await write(typographyPreferencesUrl, { readingMode: 'scroll' }, 103)).json().preferences.readingMode, 'scroll')
  } finally { await app.close() }
})
