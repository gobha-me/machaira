import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { openDatabase } from '../src/database.ts'
import { SecretStore } from '../src/secrets.ts'
import { migrateSharedEmbeddingProvider, SHARED_EMBEDDING_KEY } from '../src/shared-embedding-provider.ts'

const legacyKey = 'embedding-provider-api-key'
const key = Buffer.alloc(32, 21)

function version20(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'machaira-shared-embedding-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'db.sqlite')
  const db = openDatabase(file)
  t.after(() => { if (db.open) db.close() })
  db.exec(`
    DROP TABLE IF EXISTS shared_semantic_active_index;
    DROP TABLE IF EXISTS shared_semantic_chunks;
    DROP TABLE IF EXISTS shared_semantic_index_runs;
    DROP TABLE IF EXISTS shared_semantic_manual_starts;
    DROP TABLE IF EXISTS shared_corpus_module_preferences;
    DROP TABLE IF EXISTS shared_embedding_provider;
    DELETE FROM schema_migrations WHERE version = 21;
  `)
  const secrets = new SecretStore(db, key)
  const addUser = (id: string, role: 'admin' | 'member', createdAt: number, configured = true) => {
    db.prepare(`
      INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
      VALUES (?, ?, ?, 'unused-test-hash', ?, ?)
    `).run(id, id, id, role, createdAt)
    if (configured) {
      db.prepare(`
        INSERT INTO embedding_provider_configs (user_id, kind, base_url, model, batch_size, updated_at)
        VALUES (?, 'openai-compatible', ?, ?, 16, 1)
      `).run(id, `https://${id}.example.invalid/v1`, id)
      secrets.set(id, legacyKey, `synthetic-${id}`)
    }
  }
  const addPreference = (user: string, module: string, enabled: boolean, acknowledgedAt: number | null) => {
    db.prepare(`
      INSERT INTO corpus_module_preferences (user_id, module, ai_enabled, license_acknowledged_at, updated_at)
      VALUES (?, ?, ?, ?, 1)
    `).run(user, module, Number(enabled), acknowledgedAt)
  }
  return { db, file, addUser, addPreference }
}

test('v20 upgrade selects the configured admin by creation and ID and retains legacy rows', (t) => {
  const { db, file, addUser, addPreference } = version20(t)
  addUser('member', 'member', 1)
  addUser('old-admin', 'admin', 2, false)
  addUser('beta-admin', 'admin', 3)
  addUser('alpha-admin', 'admin', 3)
  addPreference('member', 'member-module', true, 10)
  addPreference('old-admin', 'old-admin-module', true, 20)
  addPreference('alpha-admin', 'chosen-module', true, 30)
  addPreference('alpha-admin', 'unacknowledged-module', true, null)
  const legacyConfigs = db.prepare('SELECT * FROM embedding_provider_configs ORDER BY user_id').all()
  const legacyPrefs = db.prepare('SELECT * FROM corpus_module_preferences ORDER BY user_id, module').all()
  const legacySecrets = db.prepare('SELECT * FROM user_secrets ORDER BY user_id, name').all()
  db.close()

  const upgraded = openDatabase(file)
  t.after(() => upgraded.close())
  assert.deepEqual(upgraded.prepare('SELECT MAX(version) AS version FROM schema_migrations').get(), { version: 21 })
  const secrets = new SecretStore(upgraded, key)
  migrateSharedEmbeddingProvider(upgraded, secrets)

  assert.deepEqual(upgraded.prepare('SELECT kind, base_url, model, batch_size FROM shared_embedding_provider').get(), {
    kind: 'openai-compatible', base_url: 'https://alpha-admin.example.invalid/v1', model: 'alpha-admin', batch_size: 16
  })
  assert.equal(secrets.getDeployment(SHARED_EMBEDDING_KEY), 'synthetic-alpha-admin')
  assert.deepEqual(upgraded.prepare(`
    SELECT module, ai_enabled, license_acknowledged_at FROM shared_corpus_module_preferences ORDER BY module
  `).all(), [
    { module: 'chosen-module', ai_enabled: 1, license_acknowledged_at: 30 },
    { module: 'unacknowledged-module', ai_enabled: 0, license_acknowledged_at: null }
  ])
  assert.deepEqual(upgraded.prepare('SELECT * FROM embedding_provider_configs ORDER BY user_id').all(), legacyConfigs)
  assert.deepEqual(upgraded.prepare('SELECT * FROM corpus_module_preferences ORDER BY user_id, module').all(), legacyPrefs)
  assert.deepEqual(upgraded.prepare('SELECT * FROM user_secrets ORDER BY user_id, name').all(), legacySecrets)
})

test('member config cannot seed the shared provider and startup never carries later admin changes', (t) => {
  const { db, file, addUser, addPreference } = version20(t)
  addUser('member', 'member', 1)
  addUser('first-admin', 'admin', 2, false)
  addUser('second-admin', 'admin', 3, false)
  addPreference('first-admin', 'first-module', true, 14)
  addPreference('second-admin', 'second-module', true, 16)
  db.close()

  const upgraded = openDatabase(file)
  t.after(() => upgraded.close())
  assert.deepEqual(upgraded.prepare('SELECT MAX(version) AS version FROM schema_migrations').get(), { version: 21 })
  const secrets = new SecretStore(upgraded, key)
  migrateSharedEmbeddingProvider(upgraded, secrets)
  upgraded.prepare('DELETE FROM users WHERE id = ?').run('first-admin')
  upgraded.prepare(`
    INSERT INTO embedding_provider_configs (user_id, kind, base_url, model, batch_size, updated_at)
    VALUES ('second-admin', 'local', 'http://localhost:1234', 'later-model', 16, 1)
  `).run()
  migrateSharedEmbeddingProvider(upgraded, secrets)

  assert.deepEqual(upgraded.prepare('SELECT kind, base_url, model, batch_size FROM shared_embedding_provider').get(), {
    kind: null, base_url: null, model: null, batch_size: null
  })
  assert.equal(secrets.getDeployment(SHARED_EMBEDDING_KEY), null)
  assert.deepEqual(upgraded.prepare('SELECT module FROM shared_corpus_module_preferences').all(), [{ module: 'first-module' }])
})

test('shared preference failure rolls back the copied provider and key before retry', (t) => {
  const { db, file, addUser, addPreference } = version20(t)
  addUser('admin', 'admin', 1)
  addPreference('admin', 'licensed-module', true, 24)
  db.close()

  const upgraded = openDatabase(file)
  t.after(() => upgraded.close())
  const secrets = new SecretStore(upgraded, key)
  upgraded.exec(`
    CREATE TRIGGER fail_shared_preference BEFORE INSERT ON shared_corpus_module_preferences
      BEGIN SELECT RAISE(ABORT, 'fixture preference failure'); END;
  `)

  assert.throws(() => migrateSharedEmbeddingProvider(upgraded, secrets), /fixture preference failure/)
  assert.equal(upgraded.prepare('SELECT id FROM shared_embedding_provider').get(), undefined)
  assert.equal(secrets.getDeployment(SHARED_EMBEDDING_KEY), null)
  assert.equal(secrets.get('admin', legacyKey), 'synthetic-admin')

  upgraded.exec('DROP TRIGGER fail_shared_preference')
  migrateSharedEmbeddingProvider(upgraded, secrets)
  assert.equal(secrets.getDeployment(SHARED_EMBEDDING_KEY), 'synthetic-admin')
  assert.deepEqual(upgraded.prepare('SELECT ai_enabled FROM shared_corpus_module_preferences').get(), { ai_enabled: 1 })
})
