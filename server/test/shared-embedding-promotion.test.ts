import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { openDatabase } from '../src/database.ts'
import { SecretStore } from '../src/secrets.ts'
import { migrateSharedEmbeddingProvider, needsSharedEmbeddingCatalog } from '../src/shared-embedding-provider.ts'

const signature = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const moduleAt = (name: string, version: string, aiEligibility: 'public-domain' | 'review-required' = 'public-domain') => ({
  name, version, kind: 'scripture' as const, locked: false, aiEligibility
})
const a = moduleAt('A', '1')
const b = moduleAt('B', '1')
const restrictedB = { ...b, aiEligibility: 'review-required' as const, repository: 'current', distributionLicense: 'Restricted' }
const c = moduleAt('C', '1')

function fixture(t: TestContext) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  db.exec(`
    INSERT INTO users (id,username,username_normalized,password_hash,role,created_at)
      VALUES ('admin','admin','admin','unused','admin',1), ('member','member','member','unused','member',2);
    INSERT INTO embedding_provider_configs (user_id,kind,base_url,model,batch_size,updated_at)
      VALUES ('admin','local','http://example.invalid/v1','tiny',16,1);
    INSERT INTO corpus_module_preferences (user_id,module,ai_enabled,license_acknowledged_at,updated_at)
      VALUES ('admin','B',1,1,1);
    CREATE VIRTUAL TABLE semantic_vectors_d2 USING vec0(
      chunk_id INTEGER PRIMARY KEY, embedding FLOAT[2] distance_metric=cosine,
      run_id TEXT PARTITION KEY, module TEXT
    );
  `)
  const provider = signature({ kind: 'local', baseUrl: 'http://example.invalid/v1', model: 'tiny' })
  const modules = signature([a, b].map(({ name, version, kind }) => ({ name, version, kind })))
  db.prepare(`
    INSERT INTO semantic_index_runs
      (id,user_id,provider_signature,module_signature,dimension,status,chunk_count,created_at,completed_at)
      VALUES ('legacy','admin',?,?,2,'ready',2,1,2)
  `).run(provider, modules)
  db.exec(`
    INSERT INTO semantic_active_indexes (user_id,run_id) VALUES ('admin','legacy');
    INSERT INTO semantic_chunks (run_id,module,book,book_name,chapter,verse,content)
      VALUES ('legacy','A','Gen','Genesis',1,1,'A text'),
             ('legacy','B','Gen','Genesis',1,2,'B text');
  `)
  const writeVector = db.prepare("INSERT INTO semantic_vectors_d2 VALUES (?, ?, 'legacy', ?)")
  writeVector.run(1n, Buffer.from(new Float32Array([1, 0]).buffer), 'A')
  writeVector.run(2n, Buffer.from(new Float32Array([0, 1]).buffer), 'B')
  const secrets = new SecretStore(db, Buffer.alloc(32, 43))
  return { db, secrets }
}

test('promotion copies a proven compatible subset into shared storage independent of the original admin', (t) => {
  const { db, secrets } = fixture(t)
  migrateSharedEmbeddingProvider(db, secrets, { verifiedRunId: 'legacy', modules: [c, b, a] })
  assert.deepEqual(db.prepare('SELECT run_id FROM shared_semantic_active_index').get(), { run_id: 'legacy' })
  assert.deepEqual(db.prepare('SELECT module, content FROM shared_semantic_chunks ORDER BY id').all(), [
    { module: 'A', content: 'A text' }, { module: 'B', content: 'B text' }
  ])
  assert.deepEqual(db.prepare('SELECT chunk_id, module FROM shared_semantic_vectors_d2 ORDER BY chunk_id').all(), [
    { chunk_id: 1, module: 'A' }, { chunk_id: 2, module: 'B' }
  ])
  assert.deepEqual(db.prepare('SELECT COUNT(*) AS count FROM semantic_chunks').get(), { count: 2 })
  db.exec("DELETE FROM users WHERE id = 'admin'")
  migrateSharedEmbeddingProvider(db, secrets, { verifiedRunId: 'legacy', modules: [a, b] })
  assert.deepEqual(db.prepare('SELECT run_id FROM shared_semantic_active_index').get(), { run_id: 'legacy' })
  assert.deepEqual(db.prepare('SELECT COUNT(*) AS count FROM shared_semantic_chunks').get(), { count: 2 })
})

test('unlicensed, stale, incompatible or incomplete ready runs stay legacy-only', async (t) => {
  for (const reason of ['license', 'version', 'provider', 'vector', 'vector-module']) {
    await t.test(reason, (child) => {
      const { db, secrets } = fixture(child)
      if (reason === 'license') db.exec("UPDATE corpus_module_preferences SET license_acknowledged_at = NULL WHERE module = 'B'")
      if (reason === 'provider') db.exec("UPDATE embedding_provider_configs SET model = 'different'")
      if (reason === 'vector') db.exec('DELETE FROM semantic_vectors_d2 WHERE chunk_id = 2')
      if (reason === 'vector-module') db.exec("UPDATE semantic_vectors_d2 SET module = 'A' WHERE chunk_id = 2")
      migrateSharedEmbeddingProvider(db, secrets, { verifiedRunId: 'legacy', modules: [a, reason === 'version' ? { ...b, version: '2' } : reason === 'license' ? restrictedB : b] })
      assert.equal(db.prepare('SELECT run_id FROM shared_semantic_active_index').get(), undefined)
      assert.deepEqual(db.prepare('SELECT COUNT(*) AS count FROM semantic_chunks').get(), { count: 2 })
    })
  }
})

test('a failed promotion leaves no shared run, chunks, or carry-over receipt', (t) => {
  const { db, secrets } = fixture(t)
  db.exec(`
    CREATE TRIGGER reject_promotion BEFORE INSERT ON shared_semantic_active_index
      BEGIN SELECT RAISE(ABORT, 'fixture promotion failure'); END;
  `)
  assert.throws(() => migrateSharedEmbeddingProvider(db, secrets, { verifiedRunId: 'legacy', modules: [a, b] }), /fixture promotion failure/)
  assert.equal(db.prepare('SELECT id FROM shared_embedding_provider').get(), undefined)
  assert.equal(db.prepare('SELECT id FROM shared_semantic_index_runs').get(), undefined)
  assert.equal(db.prepare('SELECT id FROM shared_semantic_chunks').get(), undefined)
  assert.deepEqual(db.prepare('SELECT COUNT(*) AS count FROM semantic_chunks').get(), { count: 2 })
})

test('a keyless deployment default can carry over the earliest admin index without storing a provider', (t) => {
  const { db, secrets } = fixture(t)
  db.exec("DELETE FROM embedding_provider_configs WHERE user_id = 'admin'")
  assert.equal(needsSharedEmbeddingCatalog(db), true)
  migrateSharedEmbeddingProvider(db, secrets, {
    verifiedRunId: 'legacy', modules: [a, b],
    defaultProvider: { kind: 'local', baseUrl: 'http://example.invalid/v1', model: 'tiny' }
  })
  assert.equal(needsSharedEmbeddingCatalog(db), false)
  assert.deepEqual(db.prepare('SELECT kind FROM shared_embedding_provider').get(), { kind: null })
  assert.deepEqual(db.prepare('SELECT run_id FROM shared_semantic_active_index').get(), { run_id: 'legacy' })
})

test('recorded module names alone cannot verify a legacy index with missing version metadata', (t) => {
  const { db, secrets } = fixture(t)
  const unknown = { ...b, version: undefined }
  const unversioned = signature([a, unknown].map(({ name, version, kind }) => ({ name, version: version ?? null, kind })))
  db.prepare("UPDATE semantic_index_runs SET module_signature = ? WHERE id = 'legacy'").run(unversioned)
  migrateSharedEmbeddingProvider(db, secrets, { verifiedRunId: 'legacy', modules: [a, unknown] })
  assert.equal(db.prepare('SELECT run_id FROM shared_semantic_active_index').get(), undefined)
  assert.deepEqual(db.prepare('SELECT COUNT(*) AS count FROM semantic_chunks').get(), { count: 2 })
})

test('an explicitly disconnected legacy provider does not promote its retained index', (t) => {
  const { db, secrets } = fixture(t)
  db.exec(`DELETE FROM embedding_provider_configs WHERE user_id = 'admin';
    INSERT INTO embedding_provider_opt_outs (user_id) VALUES ('admin');`)
  assert.equal(needsSharedEmbeddingCatalog(db), true, 'acknowledged consent still needs the installed catalog')

  migrateSharedEmbeddingProvider(db, secrets, {
    verifiedRunId: 'legacy', modules: [a, b],
    defaultProvider: { kind: 'local', baseUrl: 'http://example.invalid/v1', model: 'tiny' }
  })
  assert.deepEqual(db.prepare('SELECT kind FROM shared_embedding_provider').get(), { kind: null })
  assert.equal(db.prepare('SELECT run_id FROM shared_semantic_active_index').get(), undefined)
  assert.deepEqual(db.prepare("SELECT run_id FROM semantic_active_indexes WHERE user_id = 'admin'").get(), { run_id: 'legacy' })
})

test('historical administrator consent is bound to an installed source before index promotion', (t) => {
  const { db, secrets } = fixture(t)
  migrateSharedEmbeddingProvider(db, secrets, { verifiedRunId: 'legacy', modules: [a, restrictedB] })
  assert.deepEqual(db.prepare("SELECT license_acknowledged_at, source_identity FROM shared_corpus_module_preferences WHERE module = 'B'").get(),
    { license_acknowledged_at: 1, source_identity: JSON.stringify(['current', 'B', '1', 'scripture', 'Restricted']) })
  assert.deepEqual(db.prepare('SELECT run_id FROM shared_semantic_active_index').get(), { run_id: 'legacy' })
  assert.deepEqual(db.prepare('SELECT module FROM shared_semantic_chunks ORDER BY id').all(), [{ module: 'A' }, { module: 'B' }])
  assert.deepEqual(db.prepare('SELECT COUNT(*) AS count FROM semantic_chunks').get(), { count: 2 })
})

test('a compatible legacy run stays private when its current source cannot be verified', (t) => {
  const { db, secrets } = fixture(t)
  migrateSharedEmbeddingProvider(db, secrets, { modules: [a, b] })
  assert.equal(db.prepare('SELECT run_id FROM shared_semantic_active_index').get(), undefined)
  assert.deepEqual(db.prepare("SELECT run_id FROM semantic_active_indexes WHERE user_id = 'admin'").get(), { run_id: 'legacy' })
  assert.deepEqual(db.prepare('SELECT COUNT(*) AS count FROM semantic_chunks').get(), { count: 2 })
})

test('withholds consent for a changed cached module while retaining unaffected acknowledged consent', (t) => {
  const { db, secrets } = fixture(t)
  db.prepare(`
    INSERT INTO corpus_module_preferences (user_id, module, ai_enabled, license_acknowledged_at, updated_at)
    VALUES ('admin', 'A', 1, 1, 1)
  `).run()
  const verifiedA = { ...restrictedB, name: 'A' }
  migrateSharedEmbeddingProvider(db, secrets, {
    modules: [verifiedA, restrictedB], unverifiedConsentModules: new Set(['B'])
  })
  assert.deepEqual(db.prepare('SELECT module FROM shared_corpus_module_preferences').all(), [{ module: 'A' }])
  assert.deepEqual(db.prepare("SELECT module FROM corpus_module_preferences ORDER BY module").all(), [{ module: 'A' }, { module: 'B' }])
  assert.equal(db.prepare('SELECT run_id FROM shared_semantic_active_index').get(), undefined)
})
