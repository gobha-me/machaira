import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { openDatabase } from '../src/database.ts'
import { SecretStore } from '../src/secrets.ts'
import { migrateSharedEmbeddingProvider, needsSharedEmbeddingCatalog, SHARED_EMBEDDING_KEY } from '../src/shared-embedding-provider.ts'
import { SharedSemanticCorpus } from '../src/semantic-corpus.ts'
import type { IndexModule } from '../src/semantic-index-signatures.ts'

const legacyKey = 'embedding-provider-api-key'
const key = Buffer.alloc(32, 21)

const installed = (name: string): IndexModule => ({
  name, kind: 'scripture', version: '1', repository: 'CrossWire',
  distributionLicense: 'GPL', locked: false, aiEligibility: 'review-required'
})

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
  migrateSharedEmbeddingProvider(upgraded, secrets, {
    modules: ['chosen-module', 'unacknowledged-module', 'old-admin-module', 'member-module'].map(installed)
  })

  assert.deepEqual(upgraded.prepare('SELECT kind, base_url, model, batch_size FROM shared_embedding_provider').get(), {
    kind: 'openai-compatible', base_url: 'https://alpha-admin.example.invalid/v1', model: 'alpha-admin', batch_size: 16
  })
  assert.equal(secrets.getDeployment(SHARED_EMBEDDING_KEY), 'synthetic-alpha-admin')
  assert.deepEqual(upgraded.prepare(`
    SELECT module, ai_enabled, license_acknowledged_at FROM shared_corpus_module_preferences ORDER BY module
  `).all(), [
    { module: 'chosen-module', ai_enabled: 1, license_acknowledged_at: 30 }
  ])
  assert.deepEqual(upgraded.prepare('SELECT * FROM embedding_provider_configs ORDER BY user_id').all(), legacyConfigs)
  assert.deepEqual(upgraded.prepare('SELECT * FROM corpus_module_preferences ORDER BY user_id, module').all(), legacyPrefs)
  assert.deepEqual(upgraded.prepare('SELECT * FROM user_secrets ORDER BY user_id, name').all(), legacySecrets)
})

test('loads the catalog for administrator consent even without a ready run', (t) => {
  const { db, file, addUser, addPreference } = version20(t)
  addUser('member', 'member', 1)
  addUser('earliest-admin', 'admin', 2, false)
  addUser('selected-admin', 'admin', 3)
  for (const name of ['chosen', 'unavailable', 'locked', 'ambiguous', 'lexicon']) {
    addPreference('selected-admin', name, true, 24)
  }
  addPreference('selected-admin', 'disabled', false, 25)
  addPreference('selected-admin', 'unacknowledged', true, null)
  addPreference('earliest-admin', 'other-admin', true, 26)
  addPreference('member', 'member-only', true, 27)
  const legacy = db.prepare('SELECT * FROM corpus_module_preferences ORDER BY user_id, module').all()
  db.close()

  const upgraded = openDatabase(file)
  t.after(() => upgraded.close())
  assert.equal(needsSharedEmbeddingCatalog(upgraded), true)
  const chosen = installed('chosen')
  const modules: IndexModule[] = [
    chosen, { ...chosen, name: 'locked', locked: true },
    { ...chosen, name: 'ambiguous' }, { ...chosen, name: 'ambiguous', repository: 'other' },
    { ...chosen, name: 'lexicon', kind: 'lexicon' },
    ...['disabled', 'unacknowledged', 'other-admin', 'member-only'].map(name => ({ ...chosen, name }))
  ]
  migrateSharedEmbeddingProvider(upgraded, new SecretStore(upgraded, key), { modules })
  assert.equal(needsSharedEmbeddingCatalog(upgraded), false)
  assert.deepEqual(new SharedSemanticCorpus(upgraded).eligibleModules(modules), [chosen])
  assert.deepEqual(upgraded.prepare(`
    SELECT module, license_acknowledged_at FROM shared_corpus_module_preferences
  `).all(), [{ module: 'chosen', license_acknowledged_at: 24 }])
  assert.deepEqual(upgraded.prepare('SELECT * FROM corpus_module_preferences ORDER BY user_id, module').all(), legacy)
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
  migrateSharedEmbeddingProvider(upgraded, secrets, { modules: ['first-module', 'second-module'].map(installed) })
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

  const catalog = { modules: [installed('licensed-module')] }
  assert.throws(() => migrateSharedEmbeddingProvider(upgraded, secrets, catalog), /fixture preference failure/)
  assert.equal(upgraded.prepare('SELECT id FROM shared_embedding_provider').get(), undefined)
  assert.equal(secrets.getDeployment(SHARED_EMBEDDING_KEY), null)
  assert.equal(secrets.get('admin', legacyKey), 'synthetic-admin')

  upgraded.exec('DROP TRIGGER fail_shared_preference')
  migrateSharedEmbeddingProvider(upgraded, secrets, catalog)
  assert.equal(secrets.getDeployment(SHARED_EMBEDDING_KEY), 'synthetic-admin')
  assert.deepEqual(upgraded.prepare('SELECT ai_enabled FROM shared_corpus_module_preferences').get(), { ai_enabled: 1 })
})
