import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'
import Database from 'better-sqlite3'
import { openDatabase } from '../src/database.ts'
import { rollbackSemanticV15 } from './fixtures/semantic-schema.ts'

it('upgrades v11 reader data to v12 and persists account-scoped opt-outs with foreign-key enforcement', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'provider-migration-'))
  const filename = join(dir, 'test.sqlite')
  try {
    const initial = openDatabase(filename)
    try {
      rollbackSemanticV15(initial)
      initial.exec(`
        INSERT INTO users (id, username, username_normalized, password_hash, role, disabled_at, created_at) VALUES ('owner', 'Owner', 'owner', 'hash', 'admin', NULL, 1);
        INSERT INTO users (id, username, username_normalized, password_hash, role, disabled_at, created_at) VALUES ('reader', 'Reader', 'reader', 'hash', 'member', NULL, 1);
        INSERT INTO reading_cursors VALUES ('reader', 'WEB', 'Gen', 2, 100);
        INSERT INTO user_preferences VALUES ('reader', '{"theme":"ink","followAlong":false}', 101);
        DROP TABLE embedding_provider_opt_outs;
        ALTER TABLE users DROP COLUMN must_change_password;
        ALTER TABLE users DROP COLUMN setup_completed_at;
        DROP TABLE semantic_manual_starts;
        ALTER TABLE semantic_index_runs DROP COLUMN planned;
        ALTER TABLE semantic_index_runs DROP COLUMN restarted;
        ALTER TABLE semantic_index_runs DROP COLUMN retries;
        ALTER TABLE semantic_index_runs DROP COLUMN trigger;
        DELETE FROM schema_migrations WHERE version >= 12;
      `)
    } finally { initial.close() }

    const migrated = openDatabase(filename)
    try {
      assert.deepEqual(migrated.prepare('SELECT version FROM schema_migrations WHERE version >= 11 ORDER BY version').all(), [
        { version: 11 }, { version: 12 }, { version: 13 }, { version: 14 }, { version: 15 }, { version: 16 }, { version: 17 }, { version: 18 }, { version: 19 }, { version: 20 }
      ])
      assert.deepEqual(migrated.prepare('SELECT * FROM reading_cursors').all(), [{
        user_id: 'reader', module_name: 'WEB', book: 'Gen', chapter: 2, updated_at: 100
      }])
      assert.deepEqual(migrated.prepare('SELECT * FROM user_preferences').all(), [{
        user_id: 'reader', preferences_json: '{"theme":"ink","followAlong":false}', updated_at: 101
      }])
      const optOut = migrated.prepare('INSERT INTO embedding_provider_opt_outs VALUES (?)')
      assert.throws(() => optOut.run('missing-user'), /FOREIGN KEY constraint failed/)
      optOut.run('reader')
      assert.throws(() => optOut.run('reader'), /UNIQUE constraint failed/)
      assert.equal(migrated.prepare('SELECT 1 FROM embedding_provider_opt_outs WHERE user_id = ?').get('owner'), undefined)
    } finally { migrated.close() }

    const reopened = openDatabase(filename)
    try {
      assert.deepEqual(reopened.prepare('SELECT * FROM embedding_provider_opt_outs').all(), [{ user_id: 'reader' }])
      assert.deepEqual(reopened.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 12').get(), { count: 1 })
      reopened.prepare('DELETE FROM users WHERE id = ?').run('reader')
      for (const table of ['reading_cursors', 'user_preferences', 'embedding_provider_opt_outs']) {
        assert.deepEqual(reopened.prepare(`SELECT * FROM ${table}`).all(), [])
      }
      assert.deepEqual(reopened.prepare('SELECT id FROM users').all(), [{ id: 'owner' }])
    } finally { reopened.close() }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('does not record a failed v12 migration and can retry without losing v11 reader state', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'provider-migration-failure-'))
  const filename = join(dir, 'test.sqlite')
  try {
    const initial = openDatabase(filename)
    try {
      rollbackSemanticV15(initial)
      initial.exec(`
        INSERT INTO users (id, username, username_normalized, password_hash, role, disabled_at, created_at) VALUES ('reader', 'Reader', 'reader', 'hash', 'member', NULL, 1);
        INSERT INTO reading_cursors VALUES ('reader', 'WEB', 'Gen', 2, 100);
        DROP TABLE embedding_provider_opt_outs;
        ALTER TABLE users DROP COLUMN must_change_password;
        ALTER TABLE users DROP COLUMN setup_completed_at;
        DROP TABLE semantic_manual_starts;
        ALTER TABLE semantic_index_runs DROP COLUMN planned;
        ALTER TABLE semantic_index_runs DROP COLUMN restarted;
        ALTER TABLE semantic_index_runs DROP COLUMN retries;
        ALTER TABLE semantic_index_runs DROP COLUMN trigger;
        DELETE FROM schema_migrations WHERE version >= 12;
        CREATE VIEW embedding_provider_opt_outs AS SELECT id AS user_id FROM users;
      `)
    } finally { initial.close() }

    assert.throws(() => openDatabase(filename), /already exists/)
    const repair = new Database(filename)
    try {
      assert.deepEqual(repair.prepare('SELECT MAX(version) AS version FROM schema_migrations').get(), { version: 11 })
      assert.deepEqual(repair.prepare('SELECT chapter FROM reading_cursors').get(), { chapter: 2 })
      repair.exec('DROP VIEW embedding_provider_opt_outs')
    } finally { repair.close() }

    const retried = openDatabase(filename)
    try {
      assert.deepEqual(retried.prepare('SELECT MAX(version) AS version FROM schema_migrations').get(), { version: 20 })
      assert.deepEqual(retried.prepare('SELECT chapter FROM reading_cursors').get(), { chapter: 2 })
      assert.deepEqual(retried.prepare('SELECT * FROM embedding_provider_opt_outs').all(), [])
    } finally { retried.close() }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

it('upgrades v12 accounts without forcing password changes or setup and preserves their data', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'first-sign-in-migration-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const filename = join(dir, 'test.sqlite')
  const initial = openDatabase(filename)
  try {
    rollbackSemanticV15(initial)
    initial.exec(`
      ALTER TABLE users DROP COLUMN must_change_password;
      ALTER TABLE users DROP COLUMN setup_completed_at;
      DROP TABLE semantic_manual_starts;
      ALTER TABLE semantic_index_runs DROP COLUMN planned;
      ALTER TABLE semantic_index_runs DROP COLUMN restarted;
      ALTER TABLE semantic_index_runs DROP COLUMN retries;
      ALTER TABLE semantic_index_runs DROP COLUMN trigger;
      DELETE FROM schema_migrations WHERE version >= 13;
      INSERT INTO users VALUES ('owner', 'Owner', 'owner', 'owner-hash', 'admin', NULL, 10);
      INSERT INTO users VALUES ('reader', 'Reader', 'reader', 'reader-hash', 'member', 30, 20);
      INSERT INTO reading_cursors VALUES ('reader', 'WEB', 'Gen', 2, 100);
      INSERT INTO user_preferences VALUES ('reader', '{"theme":"ink"}', 101);
      INSERT INTO embedding_provider_opt_outs VALUES ('reader');
    `)
    assert.deepEqual(initial.prepare('SELECT MAX(version) AS version FROM schema_migrations').get(), { version: 12 })
  } finally { initial.close() }

  const migrated = openDatabase(filename)
  try {
    assert.deepEqual(migrated.prepare('SELECT version FROM schema_migrations WHERE version >= 12 ORDER BY version').all(), [
      { version: 12 }, { version: 13 }, { version: 14 }, { version: 15 }, { version: 16 }, { version: 17 }, { version: 18 }, { version: 19 }, { version: 20 }
    ])
    assert.deepEqual(migrated.prepare('SELECT * FROM users ORDER BY id').all(), [
      {
        id: 'owner', username: 'Owner', username_normalized: 'owner', password_hash: 'owner-hash',
        role: 'admin', disabled_at: null, created_at: 10, must_change_password: 0, setup_completed_at: 10
      },
      {
        id: 'reader', username: 'Reader', username_normalized: 'reader', password_hash: 'reader-hash',
        role: 'member', disabled_at: 30, created_at: 20, must_change_password: 0, setup_completed_at: 20
      }
    ])
    assert.deepEqual(migrated.prepare('SELECT * FROM reading_cursors').all(), [{
      user_id: 'reader', module_name: 'WEB', book: 'Gen', chapter: 2, updated_at: 100
    }])
    assert.deepEqual(migrated.prepare('SELECT * FROM user_preferences').all(), [{
      user_id: 'reader', preferences_json: '{"theme":"ink"}', updated_at: 101
    }])
    assert.deepEqual(migrated.prepare('SELECT * FROM embedding_provider_opt_outs').all(), [{ user_id: 'reader' }])
    assert.deepEqual(migrated.pragma('foreign_key_check'), [])
  } finally { migrated.close() }
})

it('adds nullable batch checkpoints to v17 without changing ready or interrupted semantic rows', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'semantic-checkpoint-migration-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const filename = join(dir, 'test.sqlite')
  const initial = openDatabase(filename)
  let previous: unknown
  try {
    initial.exec(`
      INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
        VALUES ('reader', 'Reader', 'reader', 'hash', 'member', 1);
      DROP TABLE reading_plans; DROP TABLE hidden_scripture_translations;
      DROP TABLE pinned_scripture_translations;
      ALTER TABLE semantic_index_runs DROP COLUMN checkpoint_json;
      ALTER TABLE semantic_index_runs DROP COLUMN restart_status;
      DELETE FROM schema_migrations WHERE version >= 18;
      INSERT INTO semantic_index_runs
        (id, user_id, provider_signature, module_signature, dimension, status, chunk_count, planned, created_at, completed_at)
        VALUES ('ready', 'reader', 'provider', 'modules', 2, 'ready', 1, 1, 1, 2),
               ('interrupted', 'reader', 'provider', 'modules', 2, 'building', 1, 2, 3, NULL);
      INSERT INTO semantic_active_indexes VALUES ('reader', 'ready');
      INSERT INTO semantic_chunks (run_id, module, book, book_name, chapter, verse, content)
        VALUES ('ready', 'WEB', 'John', 'John', 1, 1, 'Ready text'),
               ('interrupted', 'WEB', 'John', 'John', 1, 1, 'Partial text');
      CREATE VIRTUAL TABLE semantic_vectors_d2 USING vec0(
        chunk_id INTEGER PRIMARY KEY, embedding FLOAT[2] distance_metric=cosine,
        run_id TEXT PARTITION KEY, module TEXT
      );
    `)
    const chunks = initial.prepare('SELECT id, run_id FROM semantic_chunks').all() as { id: number; run_id: string }[]
    for (const chunk of chunks) initial.prepare('INSERT INTO semantic_vectors_d2 VALUES (?, ?, ?, ?)')
      .run(BigInt(chunk.id), Buffer.from(new Float32Array([1, 0]).buffer), chunk.run_id, 'WEB')
    previous = {
      runs: initial.prepare('SELECT * FROM semantic_index_runs ORDER BY id').all(),
      active: initial.prepare('SELECT * FROM semantic_active_indexes').all(),
      chunks: initial.prepare('SELECT * FROM semantic_chunks ORDER BY id').all(),
      vectors: initial.prepare('SELECT * FROM semantic_vectors_d2 ORDER BY chunk_id').all()
    }
  } finally { initial.close() }

  const migrated = openDatabase(filename)
  try {
    assert.deepEqual(migrated.prepare('SELECT MAX(version) AS version FROM schema_migrations').get(), { version: 20 })
    const rows = migrated.prepare('SELECT * FROM semantic_index_runs ORDER BY id').all() as Array<Record<string, unknown>>
    assert.deepEqual(rows.map(({ checkpoint_json, restart_status }) => ({ checkpoint_json, restart_status })), [
      { checkpoint_json: null, restart_status: null }, { checkpoint_json: null, restart_status: null }
    ])
    assert.deepEqual({
      runs: rows.map(({ checkpoint_json, restart_status, ...run }) => run),
      active: migrated.prepare('SELECT * FROM semantic_active_indexes').all(),
      chunks: migrated.prepare('SELECT * FROM semantic_chunks ORDER BY id').all(),
      vectors: migrated.prepare('SELECT * FROM semantic_vectors_d2 ORDER BY chunk_id').all()
    }, previous)
    assert.deepEqual(migrated.prepare('PRAGMA foreign_key_check').all(), [])
  } finally { migrated.close() }
})


it('adds visibility metadata to v18 without changing existing accounts or preferences', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'translation-visibility-migration-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const filename = join(dir, 'test.sqlite')
  const initial = openDatabase(filename)
  try {
    initial.exec(`
      DROP TABLE reading_plans; DROP TABLE hidden_scripture_translations;
      DROP TABLE pinned_scripture_translations;
      DELETE FROM schema_migrations WHERE version >= 19;
      INSERT INTO users (id, username, username_normalized, password_hash, role, created_at)
        VALUES ('reader', 'Reader', 'reader', 'hash', 'member', 1);
      INSERT INTO user_preferences VALUES ('reader', '{"defaultModuleName":"WEB"}', 100);
    `)
  } finally { initial.close() }
  const migrated = openDatabase(filename)
  try {
    assert.deepEqual(migrated.prepare('SELECT MAX(version) AS version FROM schema_migrations').get(), { version: 20 })
    assert.deepEqual(migrated.prepare('SELECT * FROM hidden_scripture_translations').all(), [])
    assert.deepEqual(migrated.prepare('SELECT * FROM pinned_scripture_translations').all(), [])
    assert.deepEqual(migrated.prepare('SELECT * FROM user_preferences').all(), [
      { user_id: 'reader', preferences_json: '{"defaultModuleName":"WEB"}', updated_at: 100 }
    ])
    migrated.prepare('INSERT INTO hidden_scripture_translations VALUES (?, ?)').run('reader', 'WEB')
    assert.throws(() => migrated.prepare('INSERT INTO hidden_scripture_translations VALUES (?, ?)').run('missing', 'WEB'), /FOREIGN KEY/)
    migrated.prepare('DELETE FROM users WHERE id = ?').run('reader')
    assert.deepEqual(migrated.prepare('SELECT * FROM hidden_scripture_translations').all(), [])
    assert.deepEqual(migrated.prepare('PRAGMA foreign_key_check').all(), [])
  } finally { migrated.close() }
})

it('adds empty account plans to v19 without altering personal data', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'plans-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'db')
  const initial = openDatabase(file)
  initial.exec(`
    DROP TABLE reading_plans;
    DELETE FROM schema_migrations WHERE version = 20;
    INSERT INTO users (id,username,username_normalized,password_hash,role,created_at)
      VALUES ('a','A','a','hash','admin',1), ('b','B','b','hash','member',2);
    INSERT INTO notes VALUES ('a','n','Title','Body','[]','[]',1,1);
    INSERT INTO highlights VALUES ('b','Gen/1/1','red');
    INSERT INTO reading_cursors VALUES ('a','WEB','Gen',2,1);
    INSERT INTO user_preferences VALUES ('b','{}',1);
  `)
  const snapshot = (db: typeof initial) => ['users', 'notes', 'highlights', 'reading_cursors', 'user_preferences']
    .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all())
  const before = snapshot(initial)
  initial.close()
  const db = openDatabase(file)
  t.after(() => db.close())
  assert.deepEqual(snapshot(db), before)
  assert.deepEqual(db.prepare('SELECT * FROM reading_plans').all(), [])
  const insert = db.prepare("INSERT INTO reading_plans(user_id,plan_id,progress_json,updated_at) VALUES (?, 'bible-year', ?, 1)")
  const progress = JSON.stringify({ marked: [], unmarked: {} })
  insert.run('a', progress)
  insert.run('b', progress)
  assert.throws(() => insert.run('a', progress), /UNIQUE/)
  db.exec("DELETE FROM users WHERE id = 'a'")
  assert.deepEqual(db.prepare('SELECT user_id FROM reading_plans').all(), [{ user_id: 'b' }])
})
