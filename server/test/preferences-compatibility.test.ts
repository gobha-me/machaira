import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import Fastify from 'fastify'
import type { AuthUser } from '../src/auth.ts'
import { openDatabase } from '../src/database.ts'
import { registerReaderState } from '../src/routes/reader-state.ts'
import { registerTts } from '../src/routes/tts.ts'
import { SecretStore } from '../src/secrets.ts'
import { TtsService } from '../src/tts.ts'

const deployment = {
  source: 'external' as const, engine: 'fixture', baseUrl: 'https://speech.example.invalid/v1',
  model: 'fixture-model', voice: 'default-voice', approvedVoices: ['alternate-voice']
}
const local = {
  provider: 'openai-compatible', baseUrl: deployment.baseUrl, model: deployment.model, voice: 'alternate-voice'
}
const cloud = {
  provider: 'venice', baseUrl: 'https://cloud.example.invalid/v1', model: 'fixture-cloud', voice: 'cloud-voice'
}
const preferencesUrl = '/api/me/preferences?readerTypography=1'
const speechText = 'Synthetic playback text'

function fixture(t: TestContext) {
  const db = openDatabase(':memory:')
  const secretKey = Buffer.alloc(32)
  const secrets = new SecretStore(db, secretKey)
  const apps: ReturnType<typeof Fastify>[] = []
  t.after(async () => {
    for (const app of apps) await app.close()
    db.close()
  })
  const insert = db.prepare(`INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
    VALUES (?, ?, ?, 'unused-hash', ?, 1)`)
  for (const role of ['admin', 'member']) insert.run(role, role, role, role)
  const requests: { url: string; authorization: string | null; body: Record<string, unknown> }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push({ url, authorization: new Headers(init.headers).get('authorization'), body: JSON.parse(String(init.body)) })
    return new Response('synthetic audio', { headers: { 'content-type': 'audio/mpeg' } })
  })

  return {
    db, secrets, requests,
    legacy: new TtsService(db, secrets),
    async start(provider = deployment, role: AuthUser['role'] = 'member') {
      const app = Fastify()
      apps.push(app)
      app.addHook('onRequest', async request => {
        request.authUser = { id: role, username: role, role, mustChangePassword: false, setupCompleted: true }
      })
      await registerTts(app, new TtsService(db, new SecretStore(db, secretKey), provider))
      await registerReaderState(app, db)
      return {
        get: (url = '/api/tts/config') => app.inject({ url }),
        put: (payload: object, url = '/api/tts/config') => app.inject({ method: 'PUT', url, payload }),
        speak: () => app.inject({
          method: 'POST', url: '/api/tts/speech', payload: { provider: 'local', text: speechText }
        })
      }
    }
  }
}

describe('Preferences compatibility', () => {
  it('migrates a matching member provider and approved voice without using the saved credential', async t => {
    const f = fixture(t)
    const member = await f.start()
    f.legacy.save('member', {
      order: ['local', 'browser', 'cloud'],
      local: { ...local, apiKey: 'fixture-local-key' }, cloud: { ...cloud, apiKey: 'fixture-cloud-key' }
    })
    const response = await member.get()
    assert.equal(response.statusCode, 200)
    const { localProviderVersion, ...config } = response.json().config
    assert.match(localProviderVersion, /^[A-Za-z0-9_-]{43}$/)
    assert.doesNotMatch(response.body, /baseUrl|fixture-model|example\.invalid|fixture-\w+-key/)
    assert.deepEqual(config, {
      order: ['local', 'browser'], local: null, cloud: null, remoteAudioCacheSize: 4,
      enabledProviders: ['browser', 'local'], personalOrder: true,
      voices: { approved: ['default-voice', 'alternate-voice'], default: 'default-voice', selected: 'alternate-voice' }
    })
    assert.equal((await member.speak()).statusCode, 200)
    assert.deepEqual(f.requests.map(({ url, authorization, body }) => [url, authorization, body.voice, body.input]), [
      [`${deployment.baseUrl}/audio/speech`, null, 'alternate-voice', speechText]
    ])

    f.legacy.save('member', { order: ['local'], local: { ...local, voice: 'unapproved-voice' }, cloud: null })
    assert.equal((await member.get()).json().config.voices.selected, null)
    assert.equal((await member.speak()).statusCode, 200)
    assert.equal(f.requests.at(-1)?.body.voice, 'default-voice')

    f.legacy.save('member', { order: [], local, cloud: null })
    assert.deepEqual((await member.get()).json().config.order, [])
    assert.equal((await member.speak()).statusCode, 400)
    assert.equal(f.requests.length, 2)
  })

  for (const change of [
    { baseUrl: 'https://new-speech.example.invalid/v1' }, { model: 'replacement-model' }
  ]) {
    it(`requires a member to select local again after changing the ${Object.keys(change)[0]}`, async t => {
      const f = fixture(t)
      f.legacy.save('member', { order: ['local', 'browser'], local, cloud: null })
      const original = await f.start()
      const replacement = { ...deployment, ...change }
      const changed = await f.start(replacement)
      const sameDeployment = await f.start()
      const localProviderVersion = (await original.get()).json().config.localProviderVersion
      assert.equal((await sameDeployment.get()).json().config.localProviderVersion, localProviderVersion)

      const rejectsOldProvider = async () => {
        const config = (await changed.get()).json().config
        assert.deepEqual(config.order, ['browser'])
        assert.deepEqual(config.enabledProviders, ['browser', 'local'])
        assert.equal(config.voices.selected, null)
        assert.equal((await changed.speak()).statusCode, 400)
        assert.equal(f.requests.length, 0)
      }
      await rejectsOldProvider()

      f.db.prepare('INSERT INTO user_preferences VALUES (?, ?, 0)').run('member', JSON.stringify({
        ttsPreferences: { order: ['local', 'browser'], voice: 'alternate-voice' }
      }))
      await rejectsOldProvider()
      assert.equal((await original.speak()).statusCode, 400)
      assert.equal((await sameDeployment.put({ order: ['local'], voice: 'alternate-voice', localProviderVersion })).statusCode, 200)
      await rejectsOldProvider()

      const freshView = (await changed.get()).json().config
      assert.notEqual(freshView.localProviderVersion, localProviderVersion)
      for (const payload of [
        { order: ['local'], remoteAudioCacheSize: 7, localProviderVersion },
        { order: ['local'], voice: 'alternate-voice', localProviderVersion },
        { order: ['browser'], voice: 'alternate-voice', localProviderVersion },
        { order: ['local'] },
        { order: ['local'], localProviderVersion: `${'a'.repeat(42)}\n` }
      ]) {
        const rejected = await changed.put(payload)
        assert.equal(rejected.statusCode, 409)
        assert.equal(rejected.json().code, 'TTS_PROVIDER_CHANGED')
        assert.deepEqual(rejected.json().config, freshView)
        await rejectsOldProvider()
      }
      assert.equal((await original.get()).json().config.remoteAudioCacheSize, 4)
      assert.equal((await original.get()).json().config.voices.selected, 'alternate-voice')
      const selected = await changed.put({ order: ['local'], localProviderVersion: freshView.localProviderVersion })
      assert.equal(selected.statusCode, 200)
      assert.deepEqual(selected.json().config.order, ['local'])
      assert.equal(selected.json().config.voices.selected, null)
      assert.equal((await changed.speak()).statusCode, 200)
      assert.deepEqual(f.requests.map(({ url, body }) => [url, body.model, body.voice]), [
        [`${replacement.baseUrl}/audio/speech`, replacement.model, 'default-voice']
      ])
      assert.equal((await changed.put({ order: [] })).statusCode, 200)
      assert.deepEqual((await original.get()).json().config.order, [])
      assert.equal((await changed.speak()).statusCode, 400)
      assert.equal(f.requests.length, 1)
    })
  }

  it('keeps both provider records and write-only credentials on a personal admin save', async t => {
    const f = fixture(t)
    const admin = await f.start(deployment, 'admin')
    const localKey = 'fixture-local-key'
    const cloudKey = 'fixture-cloud-key'
    const adminLocal = { ...local, voice: deployment.voice }
    const configured = await admin.put({
      order: ['local', 'cloud'], local: { ...adminLocal, apiKey: localKey }, cloud: { ...cloud, apiKey: cloudKey }
    })
    assert.equal(configured.statusCode, 200)
    const saved = await admin.put({ order: ['browser'], voice: 'alternate-voice', remoteAudioCacheSize: 6 })
    assert.equal(saved.statusCode, 200)
    assert.deepEqual(saved.json().config, {
      order: ['browser'], local: { ...adminLocal, hasApiKey: true }, cloud: { ...cloud, hasApiKey: true },
      remoteAudioCacheSize: 6,
      voices: { approved: ['default-voice', 'alternate-voice'], default: 'default-voice', selected: 'alternate-voice' }
    })
    assert.ok(f.secrets.get('admin', 'tts-local-api-key') === localKey)
    assert.ok(f.secrets.get('admin', 'tts-cloud-api-key') === cloudKey)
    assert.equal((await admin.speak()).statusCode, 400)
    assert.equal(f.requests.length, 0)

    assert.equal((await admin.put({ order: ['local', 'cloud'] })).statusCode, 200)
    assert.equal((await admin.speak()).statusCode, 200)
    assert.ok(f.requests[0].authorization === `Bearer ${localKey}`)
    assert.equal(f.requests[0].body.voice, 'alternate-voice')

    const removed = await admin.put({ order: ['cloud'], local: null })
    assert.equal(removed.statusCode, 200)
    assert.equal(removed.json().config.local, null)
    assert.deepEqual(removed.json().config.cloud, { ...cloud, hasApiKey: true })
    assert.equal(f.secrets.has('admin', 'tts-local-api-key'), false)
    assert.ok(f.secrets.get('admin', 'tts-cloud-api-key') === cloudKey)
  })

  it('inherits a changed deployment after saving only admin preferences', async t => {
    const f = fixture(t)
    const admin = await f.start(deployment, 'admin')
    const saved = await admin.put({ order: ['browser', 'local'], remoteAudioCacheSize: 6, voice: 'alternate-voice' })
    assert.equal(saved.statusCode, 200)
    assert.equal(saved.json().config.deploymentDefault, true)
    assert.equal(f.db.prepare('SELECT 1 FROM tts_configs WHERE user_id = ?').get('admin'), undefined)

    const replacement = { ...deployment, baseUrl: 'https://replacement.example.invalid/v1', model: 'new-model' }
    const changed = await f.start(replacement, 'admin')
    const config = (await changed.get()).json().config
    assert.equal(config.deploymentDefault, true)
    assert.deepEqual(config.order, ['browser', 'local'])
    assert.equal(config.remoteAudioCacheSize, 6)
    assert.equal(config.voices.selected, 'alternate-voice')
    assert.equal((await changed.speak()).statusCode, 200)
    assert.deepEqual(f.requests.map(({ url, body, authorization }) => [url, body.model, body.voice, authorization]), [
      [`${replacement.baseUrl}/audio/speech`, replacement.model, 'alternate-voice', null]
    ])

    assert.equal((await changed.put({ order: ['browser'], local: null })).statusCode, 200)
    assert.equal((await admin.get()).json().config.local, null)
  })

  it('lets a zero-revision reader migration sync after a TTS-only save', async t => {
    const f = fixture(t)
    const member = await f.start()
    const config = (await member.get()).json().config
    assert.deepEqual(config.order, ['local', 'browser'])
    assert.equal((await member.get(preferencesUrl)).body, 'null')
    assert.equal((await member.put({
      order: ['browser', 'local'], voice: 'alternate-voice', localProviderVersion: config.localProviderVersion
    })).statusCode, 200)
    assert.equal((await member.get('/api/me/preferences')).body, 'null')
    assert.equal((await member.get(preferencesUrl)).body, 'null')

    const migrated = { preferences: { theme: 'ink', tapWordForTools: false }, updated_at: 0 }
    const written = await member.put(migrated, preferencesUrl)
    assert.equal(written.statusCode, 200)
    assert.deepEqual(written.json(), migrated)
    assert.deepEqual((await member.get(preferencesUrl)).json(), migrated)
    assert.deepEqual((await member.put({ ...migrated, preferences: { theme: 'paper' } }, preferencesUrl)).json(), migrated)
    assert.equal((await member.get()).json().config.voices.selected, 'alternate-voice')
    assert.equal((await member.put({ order: [] })).statusCode, 200)
    assert.deepEqual((await member.get('/api/me/preferences')).json(), migrated)
  })
})
