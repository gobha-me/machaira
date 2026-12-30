import Database from 'better-sqlite3'
import * as sqliteVec from 'sqlite-vec'
import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { storedFailure } from './semantic-errors.js'

const SCHEMA_VERSION = 21

export type MachairaDatabase = Database.Database

export function openDatabase(filename: string): MachairaDatabase {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 })

  const db = new Database(filename)
  sqliteVec.load(db)
  if (filename !== ':memory:') chmodSync(filename, 0o600)
  db.pragma('foreign_keys = ON')
  if (filename !== ':memory:') db.pragma('journal_mode = WAL')

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `)

  const current = db.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations')
    .get() as { version: number }

  if (current.version < 1) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL,
          username_normalized TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
          disabled_at INTEGER,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );

        CREATE INDEX sessions_by_user ON sessions(user_id);
        CREATE INDEX sessions_by_expiry ON sessions(expires_at);

        CREATE TABLE user_secrets (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          ciphertext BLOB NOT NULL,
          iv BLOB NOT NULL,
          auth_tag BLOB NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, name)
        );
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(1, Date.now())
    })()
  }

  if (current.version < 2) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE notes (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          tags_json TEXT NOT NULL,
          refs_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, id)
        );

        CREATE INDEX notes_by_user_updated ON notes(user_id, updated_at DESC);

        CREATE TABLE highlights (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          key TEXT NOT NULL,
          color TEXT NOT NULL,
          PRIMARY KEY (user_id, key)
        );
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(2, Date.now())
    })()
  }

  if (current.version < 3) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE ai_provider_configs (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('openai-compatible', 'anthropic', 'local')),
          base_url TEXT NOT NULL,
          model TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(3, Date.now())
    })()
  }

  if (current.version < 4) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE embedding_provider_configs (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('openai-compatible', 'local')),
          base_url TEXT NOT NULL,
          model TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE semantic_index_runs (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          provider_signature TEXT NOT NULL,
          module_signature TEXT NOT NULL,
          dimension INTEGER,
          status TEXT NOT NULL CHECK (status IN ('building', 'ready', 'failed')),
          chunk_count INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          completed_at INTEGER,
          error TEXT
        );

        CREATE INDEX semantic_runs_by_user_created
          ON semantic_index_runs(user_id, created_at DESC);

        CREATE TABLE semantic_active_indexes (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          run_id TEXT NOT NULL UNIQUE REFERENCES semantic_index_runs(id) ON DELETE CASCADE
        );

        CREATE TABLE semantic_chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES semantic_index_runs(id) ON DELETE CASCADE,
          module TEXT NOT NULL,
          book TEXT NOT NULL,
          book_name TEXT NOT NULL,
          chapter INTEGER NOT NULL,
          verse INTEGER NOT NULL,
          content TEXT NOT NULL,
          UNIQUE (run_id, module, book, chapter, verse)
        );

        CREATE INDEX semantic_chunks_by_run ON semantic_chunks(run_id);
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(4, Date.now())
    })()
  }

  if (current.version < 5) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE embedding_provider_configs
          ADD COLUMN batch_size INTEGER NOT NULL DEFAULT 32
          CHECK (batch_size BETWEEN 1 AND 64);
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(5, Date.now())
    })()
  }

  if (current.version < 6) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE tts_configs (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          provider_order_json TEXT NOT NULL,
          local_provider TEXT CHECK (local_provider IN ('openai-compatible')),
          local_base_url TEXT,
          local_model TEXT,
          local_voice TEXT,
          cloud_provider TEXT CHECK (cloud_provider IN ('openai-compatible', 'venice')),
          cloud_base_url TEXT,
          cloud_model TEXT,
          cloud_voice TEXT,
          updated_at INTEGER NOT NULL
        );
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(6, Date.now())
    })()
  }

  if (current.version < 7) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE stt_configs (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          provider_order_json TEXT NOT NULL,
          local_provider TEXT CHECK (local_provider IN ('openai-compatible')),
          local_base_url TEXT,
          local_model TEXT,
          cloud_provider TEXT CHECK (cloud_provider IN ('openai-compatible', 'venice')),
          cloud_base_url TEXT,
          cloud_model TEXT,
          updated_at INTEGER NOT NULL
        );
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(7, Date.now())
    })()
  }

  if (current.version < 8) {
    db.transaction(() => {
      const semanticTable = db.prepare(`
        SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'semantic_chunks'
      `).get()
      if (semanticTable) {
        const columns = new Set((db.prepare('PRAGMA table_info(semantic_chunks)').all() as Array<{ name: string }>).map((column) => column.name))
        if (!columns.has('kind')) db.exec(`ALTER TABLE semantic_chunks ADD COLUMN kind TEXT NOT NULL DEFAULT 'scripture' CHECK (kind IN ('scripture', 'general-book'))`)
        if (!columns.has('locator')) db.exec('ALTER TABLE semantic_chunks ADD COLUMN locator TEXT')
      }
      db.exec(`CREATE TABLE corpus_module_preferences (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          module TEXT NOT NULL,
          ai_enabled INTEGER NOT NULL CHECK (ai_enabled IN (0, 1)),
          license_acknowledged_at INTEGER,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, module)
        )`)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(8, Date.now())
    })()
  }

  if (current.version < 9) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE chat_conversations (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX chat_conversations_by_user_updated
          ON chat_conversations(user_id, updated_at DESC, id);

        CREATE TABLE chat_messages (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
          sequence INTEGER NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
          content TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('streaming', 'completed', 'interrupted', 'failed')),
          reply_to_message_id TEXT REFERENCES chat_messages(id),
          passage_reference TEXT,
          passage_module TEXT,
          passage_content TEXT,
          error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (conversation_id, sequence)
        );

        CREATE INDEX chat_messages_by_conversation_sequence
          ON chat_messages(conversation_id, sequence);
        CREATE INDEX chat_messages_by_reply
          ON chat_messages(reply_to_message_id);
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(9, Date.now())
    })()
  }

  if (current.version < 10) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE tts_configs
          ADD COLUMN remote_audio_cache_size INTEGER NOT NULL DEFAULT 4
          CHECK (remote_audio_cache_size BETWEEN 3 AND 8);
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(10, Date.now())
    })()
  }

  if (current.version < 11) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE reading_cursors (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          module_name TEXT NOT NULL,
          book TEXT NOT NULL,
          chapter INTEGER NOT NULL CHECK (chapter >= 1),
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE user_preferences (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          preferences_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(11, Date.now())
    })()
  }

  if (current.version < 12) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE embedding_provider_opt_outs (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
        );
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(12, Date.now())
    })()
  }

  if (current.version < 13) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE users ADD COLUMN setup_completed_at INTEGER;
        UPDATE users SET setup_completed_at = created_at;
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(13, Date.now())
    })()
  }

  if (current.version < 14) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE semantic_index_runs ADD COLUMN planned INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE semantic_index_runs ADD COLUMN restarted INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE semantic_index_runs ADD COLUMN retries INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE semantic_index_runs ADD COLUMN trigger TEXT CHECK (trigger IN ('manual', 'restart'));
        CREATE TABLE semantic_manual_starts (
          run_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          started_at INTEGER NOT NULL
        );
        CREATE INDEX semantic_manual_starts_by_user ON semantic_manual_starts(user_id, started_at);
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(14, Date.now())
    })()
  }

  if (current.version < 15) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE semantic_index_runs ADD COLUMN indexed_source_count INTEGER;
        ALTER TABLE semantic_index_runs ADD COLUMN skipped_empty_count INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE semantic_index_runs ADD COLUMN split_count INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE semantic_index_runs ADD COLUMN truncated_count INTEGER NOT NULL DEFAULT 0;
      `)
      // Preserve existing chunk IDs: the vector tables refer to them directly.
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'semantic_chunks'").get()) {
        db.exec(`
          CREATE TABLE semantic_chunks_v15 (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            run_id TEXT NOT NULL REFERENCES semantic_index_runs(id) ON DELETE CASCADE,
            module TEXT NOT NULL,
            book TEXT NOT NULL,
            book_name TEXT NOT NULL,
            chapter INTEGER NOT NULL,
            verse INTEGER NOT NULL,
            content TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'scripture' CHECK (kind IN ('scripture', 'general-book')),
            locator TEXT,
            part INTEGER NOT NULL DEFAULT 0,
            UNIQUE (run_id, module, book, chapter, verse, part)
          );
          INSERT INTO semantic_chunks_v15 (id, run_id, module, book, book_name, chapter, verse, content, kind, locator)
            SELECT id, run_id, module, book, book_name, chapter, verse, content, kind, locator FROM semantic_chunks;
          UPDATE sqlite_sequence SET seq = MAX(seq, COALESCE(
            (SELECT seq FROM sqlite_sequence WHERE name = 'semantic_chunks'), 0))
            WHERE name = 'semantic_chunks_v15';
          DROP TABLE semantic_chunks;
          ALTER TABLE semantic_chunks_v15 RENAME TO semantic_chunks;
          CREATE INDEX semantic_chunks_by_run ON semantic_chunks(run_id);
        `)
      }
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(15, Date.now())
    })()
  }

  if (current.version < 16) {
    db.transaction(() => {
      // Older indexes have no measurement of provider-side length skips.
      db.exec('ALTER TABLE semantic_index_runs ADD COLUMN skipped_too_long_count INTEGER')
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(16, Date.now())
    })()
  }

  if (current.version < 17) {
    db.transaction(() => {
      db.exec('ALTER TABLE semantic_index_runs ADD COLUMN error_code TEXT')
      const runs = db.prepare("SELECT id, error FROM semantic_index_runs WHERE status = 'failed'").all() as { id: string; error: string | null }[]
      const update = db.prepare('UPDATE semantic_index_runs SET error = ?, error_code = ? WHERE id = ?')
      for (const run of runs) {
        const failure = storedFailure(null, run.error)
        update.run(failure.message, failure.code, run.id)
      }
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(17, Date.now())
    })()
  }

  if (current.version < 18) {
    db.transaction(() => {
      // Old building runs have no checkpoint and retain restart-from-scratch
      // behavior. Existing ready runs and their vector tables remain unchanged.
      db.exec(`
        ALTER TABLE semantic_index_runs ADD COLUMN checkpoint_json TEXT;
        ALTER TABLE semantic_index_runs ADD COLUMN restart_status TEXT
          CHECK (restart_status IN ('resumed', 'provider-changed', 'modules-changed', 'checkpoint-invalid'));
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(18, Date.now())
    })()
  }

  if (current.version < 19) {
    db.transaction(() => {
      // Visibility defaults to all installed scripture for existing and new
      // accounts. Empty metadata tables require no data or file changes.
      db.exec(`
        CREATE TABLE hidden_scripture_translations (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          module TEXT NOT NULL,
          PRIMARY KEY (user_id, module)
        );
        CREATE TABLE pinned_scripture_translations (
          module TEXT PRIMARY KEY NOT NULL
        );
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(19, Date.now())
    })()
  }

  if (current.version < 20) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE study_partner_provider (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          kind TEXT,
          base_url TEXT,
          model TEXT,
          CHECK (
            (kind IS NULL AND base_url IS NULL AND model IS NULL)
            OR (kind IS NOT NULL AND base_url IS NOT NULL AND model IS NOT NULL)
          )
        );
        CREATE TABLE deployment_secrets (
          name TEXT PRIMARY KEY NOT NULL,
          ciphertext BLOB NOT NULL,
          iv BLOB NOT NULL,
          auth_tag BLOB NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(20, Date.now())
    })()
  }

  if (current.version < 21) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE shared_embedding_provider (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          kind TEXT CHECK (kind IN ('openai-compatible', 'local')),
          base_url TEXT,
          model TEXT,
          batch_size INTEGER CHECK (batch_size BETWEEN 1 AND 64),
          use_default INTEGER NOT NULL DEFAULT 1 CHECK (use_default IN (0, 1)),
          CHECK (
            (kind IS NULL AND base_url IS NULL AND model IS NULL AND batch_size IS NULL)
            OR (kind IS NOT NULL AND base_url IS NOT NULL AND model IS NOT NULL AND batch_size IS NOT NULL)
          )
        );
        CREATE TABLE shared_corpus_module_preferences (
          module TEXT PRIMARY KEY NOT NULL,
          ai_enabled INTEGER NOT NULL CHECK (ai_enabled IN (0, 1)),
          license_acknowledged_at INTEGER,
          source_identity TEXT,
          source_epoch INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL,
          CHECK (ai_enabled = 0 OR license_acknowledged_at IS NOT NULL)
        );
        CREATE TABLE shared_semantic_index_runs (
          id TEXT PRIMARY KEY NOT NULL,
          deployment_id INTEGER NOT NULL DEFAULT 1 CHECK (deployment_id = 1),
          provider_signature TEXT NOT NULL,
          module_signature TEXT NOT NULL,
          dimension INTEGER,
          status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('building', 'ready', 'failed')),
          chunk_count INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          completed_at INTEGER,
          error TEXT,
          error_code TEXT,
          planned INTEGER NOT NULL DEFAULT 0,
          restarted INTEGER NOT NULL DEFAULT 0,
          retries INTEGER NOT NULL DEFAULT 0,
          trigger TEXT CHECK (trigger IN ('manual', 'restart')),
          indexed_source_count INTEGER,
          skipped_empty_count INTEGER NOT NULL DEFAULT 0,
          skipped_too_long_count INTEGER,
          split_count INTEGER NOT NULL DEFAULT 0,
          truncated_count INTEGER NOT NULL DEFAULT 0,
          checkpoint_json TEXT,
          restart_status TEXT,
          CHECK ((status = 'building' AND completed_at IS NULL)
              OR (status != 'building' AND completed_at IS NOT NULL))
        );
        CREATE UNIQUE INDEX shared_semantic_one_build
          ON shared_semantic_index_runs(deployment_id) WHERE status = 'building';
        CREATE TABLE shared_semantic_manual_starts (
          run_id TEXT PRIMARY KEY NOT NULL,
          deployment_id INTEGER NOT NULL DEFAULT 1 CHECK (deployment_id = 1),
          started_at INTEGER NOT NULL
        );
        CREATE INDEX shared_semantic_manual_start_times ON shared_semantic_manual_starts(started_at);
        CREATE TABLE shared_semantic_chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL REFERENCES shared_semantic_index_runs(id) ON DELETE CASCADE,
          module TEXT NOT NULL,
          book TEXT NOT NULL,
          book_name TEXT NOT NULL,
          chapter INTEGER NOT NULL,
          verse INTEGER NOT NULL,
          content TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('scripture', 'general-book')),
          locator TEXT,
          part INTEGER NOT NULL DEFAULT 0,
          UNIQUE (run_id, module, book, chapter, verse, part)
        );
        CREATE TABLE shared_semantic_active_index (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          run_id TEXT NOT NULL REFERENCES shared_semantic_index_runs(id) ON DELETE CASCADE
        );
      `)
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(21, Date.now())
    })()
  }

  if (current.version > SCHEMA_VERSION) {
    db.close()
    throw new Error(`Database schema ${current.version} is newer than supported ${SCHEMA_VERSION}`)
  }

  return db
}
