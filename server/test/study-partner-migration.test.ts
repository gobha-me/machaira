import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { AiProviderService } from '../src/ai.ts'
import { openDatabase } from '../src/database.ts'
import { SecretStore } from '../src/secrets.ts'
import { migrateStudyPartnerProvider, STUDY_PARTNER_KEY } from '../src/study-partner-provider.ts'

const LEGACY_KEY = 'ai-provider-api-key'
const SECRET_KEY = Buffer.alloc(32, 12)

function fixture(t: TestContext, filename = ':memory:') {
  const db = openDatabase(filename)
  t.after(() => { if (db.open) db.close() })
  const secrets = new SecretStore(db, SECRET_KEY)

  function addUser(id: string, role: 'admin' | 'member', createdAt: number, withConfig = true) {
    db.prepare(`
      INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
      VALUES (?, ?, ?, 'unused-test-hash', ?, ?)
    `).run(id, id, id, role, createdAt)
    if (withConfig) {
      db.prepare(`
        INSERT INTO ai_provider_configs (user_id, kind, base_url, model, updated_at)
        VALUES (?, 'openai-compatible', ?, ?, 1)
      `).run(id, `https://${id}.example.invalid/v1`, id)
      secrets.set(id, LEGACY_KEY, `synthetic-${id}`)
    }
  }

  return { db, secrets, addUser }
}

test('v19 carry-over copies the earliest configured admin and retains every legacy row', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'machaira-study-partner-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const filename = join(dir, 'db.sqlite')
  const { db, addUser } = fixture(t, filename)
  addUser('member', 'member', 1)
  addUser('unconfigured', 'admin', 2, false)
  addUser('later', 'admin', 4)
  addUser('earliest', 'admin', 3)
  const configs = db.prepare('SELECT * FROM ai_provider_configs ORDER BY user_id').all()
  const keys = db.prepare('SELECT * FROM user_secrets ORDER BY user_id').all()
  db.exec(`
    DROP TABLE shared_semantic_active_index;
    DROP TABLE shared_semantic_chunks;
    DROP TABLE shared_semantic_index_runs;
    DROP TABLE shared_semantic_manual_starts;
    DROP TABLE shared_corpus_module_preferences;
    DROP TABLE shared_embedding_provider;
    DROP TABLE study_partner_provider;
    DROP TABLE deployment_secrets;
    DELETE FROM schema_migrations WHERE version >= 20;
  `)
  db.close()

  const upgraded = openDatabase(filename)
  t.after(() => upgraded.close())
  const secrets = new SecretStore(upgraded, SECRET_KEY)
  migrateStudyPartnerProvider(upgraded, secrets)

  assert.deepEqual(upgraded.prepare('SELECT kind, base_url, model FROM study_partner_provider').get(), {
    kind: 'openai-compatible', base_url: 'https://earliest.example.invalid/v1', model: 'earliest'
  })
  const provider = new AiProviderService(upgraded, secrets)
  assert.deepEqual(provider.credentials(), {
    config: {
      kind: 'openai-compatible', baseUrl: 'https://earliest.example.invalid/v1', model: 'earliest', hasApiKey: true
    },
    apiKey: 'synthetic-earliest'
  })
  const row = upgraded.prepare('SELECT ciphertext FROM deployment_secrets').get() as { ciphertext: Buffer }
  assert.notDeepEqual(row.ciphertext, Buffer.from('synthetic-earliest'))
  assert.deepEqual(upgraded.prepare('SELECT * FROM ai_provider_configs ORDER BY user_id').all(), configs)
  assert.deepEqual(upgraded.prepare('SELECT * FROM user_secrets ORDER BY user_id').all(), keys)
})

test('member-only config leaves deployment unconfigured and the receipt prevents later promotion', (t) => {
  const { db, secrets, addUser } = fixture(t)
  addUser('member', 'member', 1)
  addUser('unconfigured', 'admin', 2, false)
  migrateStudyPartnerProvider(db, secrets)
  assert.deepEqual(db.prepare('SELECT * FROM study_partner_provider').get(), {
    id: 1, kind: null, base_url: null, model: null
  })
  assert.equal(secrets.getDeployment(STUDY_PARTNER_KEY), null)
  assert.equal(secrets.get('member', LEGACY_KEY), 'synthetic-member')

  addUser('late-admin', 'admin', 3)
  migrateStudyPartnerProvider(db, secrets)
  assert.equal(secrets.getDeployment(STUDY_PARTNER_KEY), null)
  assert.deepEqual(db.prepare('SELECT model FROM study_partner_provider').get(), { model: null })
})

test('carry-over is idempotent and remains deployment-owned after removing the source admin', (t) => {
  const { db, secrets, addUser } = fixture(t)
  addUser('first', 'admin', 1)
  addUser('later', 'admin', 2)
  migrateStudyPartnerProvider(db, secrets)
  const before = db.prepare('SELECT * FROM deployment_secrets').all()
  db.prepare("DELETE FROM users WHERE id = 'first'").run()
  migrateStudyPartnerProvider(db, secrets)
  assert.equal(secrets.getDeployment(STUDY_PARTNER_KEY), 'synthetic-first')
  assert.deepEqual(db.prepare('SELECT * FROM deployment_secrets').all(), before)
})

test('a failed credential write rolls back the shared provider and can retry', (t) => {
  const { db, secrets, addUser } = fixture(t)
  addUser('first', 'admin', 1)
  db.exec(`
    CREATE TRIGGER fail_secret_insert BEFORE INSERT ON deployment_secrets
    BEGIN
      SELECT RAISE(ABORT, 'synthetic write failure');
    END
  `)
  assert.throws(() => migrateStudyPartnerProvider(db, secrets), /synthetic write failure/)
  assert.deepEqual(db.prepare('SELECT * FROM study_partner_provider').all(), [])
  assert.equal(secrets.getDeployment(STUDY_PARTNER_KEY), null)
  assert.equal(secrets.get('first', LEGACY_KEY), 'synthetic-first')
  db.exec('DROP TRIGGER fail_secret_insert')
  migrateStudyPartnerProvider(db, secrets)
  assert.equal(secrets.getDeployment(STUDY_PARTNER_KEY), 'synthetic-first')
})

test('disconnect prevents the old admin configuration from returning after restart', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'machaira-study-partner-disconnect-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const filename = join(dir, 'db.sqlite')
  const { db, secrets, addUser } = fixture(t, filename)
  addUser('first', 'admin', 1)
  migrateStudyPartnerProvider(db, secrets)
  new AiProviderService(db, secrets).remove()
  db.close()

  const restarted = openDatabase(filename)
  t.after(() => restarted.close())
  const restartedSecrets = new SecretStore(restarted, SECRET_KEY)
  migrateStudyPartnerProvider(restarted, restartedSecrets)
  assert.equal(new AiProviderService(restarted, restartedSecrets).get(), null)
  assert.equal(restartedSecrets.getDeployment(STUDY_PARTNER_KEY), null)
  assert.equal(restartedSecrets.get('first', LEGACY_KEY), 'synthetic-first')
})
