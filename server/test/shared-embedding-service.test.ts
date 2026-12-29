import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { openDatabase } from '../src/database.ts'
import { SecretStore } from '../src/secrets.ts'
import { SharedEmbeddingProviderService } from '../src/semantic.ts'
import { migrateSharedEmbeddingProvider, SHARED_EMBEDDING_KEY } from '../src/shared-embedding-provider.ts'

const hosted = { kind: 'openai-compatible', baseUrl: 'https://first.example.invalid/v1', model: 'example', apiKey: 'synthetic-key' }
const keyless = { source: 'external' as const, engine: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'local', batchSize: 16 }

function fixture(t: TestContext) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const secrets = new SecretStore(db, Buffer.alloc(32, 56))
  migrateSharedEmbeddingProvider(db, secrets)
  return { db, secrets, shared: new SharedEmbeddingProviderService(db, secrets, keyless) }
}

test('redacts the shared key and binds retained credentials to the saved endpoint', (t) => {
  const { db, secrets, shared } = fixture(t)
  const saved = shared.save(hosted)
  assert.equal(saved.hasApiKey, true)
  assert.equal('apiKey' in saved, false)
  assert.equal(secrets.getDeployment(SHARED_EMBEDDING_KEY), hosted.apiKey)
  const row = db.prepare('SELECT ciphertext FROM deployment_secrets WHERE name = ?').get(SHARED_EMBEDDING_KEY) as { ciphertext: Buffer }
  assert.equal(row.ciphertext.equals(Buffer.from(hosted.apiKey)), false)

  const { apiKey, ...unchanged } = hosted
  shared.save({ ...unchanged, model: 'new-model' })
  assert.equal(shared.credentials().apiKey, apiKey)
  assert.throws(() => shared.save({ ...unchanged, baseUrl: 'https://second.example.invalid/v1' }), /API key is required/)
  assert.equal(shared.credentials().config.baseUrl, hosted.baseUrl)
  assert.equal(shared.credentials().apiKey, apiKey)
  shared.save({ ...unchanged, kind: 'local', baseUrl: keyless.baseUrl })
  assert.equal(shared.credentials().apiKey, null)
})

test('keyless deployment default works until disconnect and stays disconnected on reinitialization', (t) => {
  const { db, secrets, shared } = fixture(t)
  assert.deepEqual(shared.credentials(), {
    config: { kind: 'local', baseUrl: keyless.baseUrl, model: keyless.model, batchSize: 16, hasApiKey: false, deploymentDefault: true },
    apiKey: null
  })
  shared.save(hosted)
  shared.remove()
  assert.equal(secrets.getDeployment(SHARED_EMBEDDING_KEY), null)
  migrateSharedEmbeddingProvider(db, secrets)
  const reopened = new SharedEmbeddingProviderService(db, secrets, keyless)
  assert.equal(reopened.get(), null)
  assert.throws(() => reopened.credentials(), /provider/i)
  assert.equal(reopened.save({ kind: 'local', baseUrl: keyless.baseUrl, model: keyless.model }).hasApiKey, false)
})

test('failed credential write preserves shared provider and legacy user data', (t) => {
  const { db, secrets, shared } = fixture(t)
  shared.save(hosted)
  db.exec(`
    INSERT INTO users (id,username,username_normalized,password_hash,role,created_at)
      VALUES ('member','member','member','unused','member',1);
    INSERT INTO embedding_provider_configs (user_id,kind,base_url,model,batch_size,updated_at)
      VALUES ('member','local','http://member.example.invalid/v1','member-model',16,1);
    CREATE TRIGGER reject_shared_key BEFORE UPDATE ON deployment_secrets
      BEGIN SELECT RAISE(ABORT, 'fixture credential write failure'); END;
  `)
  assert.throws(() => shared.save({ ...hosted, model: 'new-model', apiKey: 'new-synthetic-key' }), /fixture credential write failure/)
  assert.equal(shared.credentials().config.model, hosted.model)
  assert.equal(secrets.getDeployment(SHARED_EMBEDDING_KEY), hosted.apiKey)
  assert.deepEqual(db.prepare('SELECT user_id, model FROM embedding_provider_configs').all(), [
    { user_id: 'member', model: 'member-model' }
  ])
})
