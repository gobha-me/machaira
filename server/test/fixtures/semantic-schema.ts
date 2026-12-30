import type { MachairaDatabase } from '../../src/database.ts'

// These migration fixtures start with openDatabase's latest schema. Restore
// the real pre-v15 schema (including the original uniqueness constraint)
// before removing newer migration records.
export function rollbackSemanticV15(db: MachairaDatabase): void {
  db.transaction(() => {
    db.exec(`
      DROP TABLE hidden_scripture_translations;
      DROP TABLE pinned_scripture_translations;
      ALTER TABLE semantic_index_runs DROP COLUMN checkpoint_json;
      ALTER TABLE semantic_index_runs DROP COLUMN restart_status;
      ALTER TABLE semantic_index_runs DROP COLUMN error_code;
      ALTER TABLE semantic_index_runs DROP COLUMN indexed_source_count;
      ALTER TABLE semantic_index_runs DROP COLUMN skipped_empty_count;
      ALTER TABLE semantic_index_runs DROP COLUMN skipped_too_long_count;
      ALTER TABLE semantic_index_runs DROP COLUMN split_count;
      ALTER TABLE semantic_index_runs DROP COLUMN truncated_count;
      CREATE TABLE semantic_chunks_v14 (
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
        UNIQUE (run_id, module, book, chapter, verse)
      );
      INSERT INTO semantic_chunks_v14 (id, run_id, module, book, book_name, chapter, verse, content, kind, locator)
        SELECT id, run_id, module, book, book_name, chapter, verse, content, kind, locator FROM semantic_chunks;
      DROP TABLE semantic_chunks;
      ALTER TABLE semantic_chunks_v14 RENAME TO semantic_chunks;
      CREATE INDEX semantic_chunks_by_run ON semantic_chunks(run_id);
      DROP TABLE shared_semantic_active_index;
      DROP TABLE shared_semantic_chunks;
      DROP TABLE shared_semantic_index_runs;
      DROP TABLE shared_semantic_manual_starts;
      DROP TABLE shared_corpus_module_preferences;
      DROP TABLE shared_embedding_provider;
      DROP TABLE study_partner_provider;
      DROP TABLE deployment_secrets;
      DELETE FROM schema_migrations WHERE version >= 15;
    `)
  })()
}
