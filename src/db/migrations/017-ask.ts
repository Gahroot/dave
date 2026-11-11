import type { Db } from "../index.ts";

/**
 * Ask meetings: the conversational meeting library. Additive only.
 * - meetings gain Fathom's CRM companies and summary (library listings fill them).
 * - meeting_library_state: the separate, all-accessible Fathom listing (own + shared + team), newest first.
 * - ask_chunks (FTS5) / ask_indexed: a local search index over transcripts, rebuilt from meetings when a
 *   transcript hash changes; forgetting a meeting deletes its rows.
 * - ask_threads / ask_messages / ask_collections / ask_findings: chat history, saved filters and saved answers.
 */
export function migrateAsk(db: Db): void {
  db.exec(`
    ALTER TABLE meetings ADD COLUMN companies_json TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE meetings ADD COLUMN fathom_summary TEXT;

    CREATE TABLE meeting_library_state (
      id INTEGER PRIMARY KEY CHECK(id=1),
      cursor TEXT,
      since TEXT,
      started_at TEXT,
      last_success_at TEXT,
      last_run_at TEXT,
      last_error TEXT,
      backfill_done_at TEXT
    );
    INSERT INTO meeting_library_state(id) VALUES(1);

    CREATE VIRTUAL TABLE ask_chunks USING fts5(
      text, speakers, recording_id UNINDEXED, start_s UNINDEXED, end_s UNINDEXED,
      tokenize = 'porter unicode61'
    );
    CREATE TABLE ask_indexed (
      recording_id TEXT PRIMARY KEY,
      transcript_hash TEXT NOT NULL,
      chunks INTEGER NOT NULL,
      indexed_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE ask_threads (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL CHECK(length(title) <= 200),
      filter_json TEXT NOT NULL DEFAULT '{}',
      pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE ask_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES ask_threads(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user','assistant')),
      content TEXT NOT NULL,
      mode TEXT NOT NULL,
      filter_json TEXT NOT NULL DEFAULT '{}',
      sources_json TEXT NOT NULL DEFAULT '[]',
      coverage_json TEXT,
      invalid_refs_json TEXT NOT NULL DEFAULT '[]',
      reconciled INTEGER NOT NULL DEFAULT 0 CHECK(reconciled IN (0,1)),
      status TEXT NOT NULL CHECK(status IN ('complete','error','cancelled')),
      error TEXT,
      elapsed_ms INTEGER,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX ask_messages_thread ON ask_messages(thread_id, seq);
    CREATE TABLE ask_collections (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
      description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 1000),
      filter_json TEXT NOT NULL DEFAULT '{}',
      recording_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE ask_findings (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
      body TEXT NOT NULL,
      sources_json TEXT NOT NULL DEFAULT '[]',
      thread_id TEXT,
      message_id TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
  `);
}
