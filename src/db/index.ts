import { migrateDelivery } from "./migrations/005-delivery.ts";
import { migrateDeliveryCoordination } from "./migrations/006-delivery-coordination.ts";
import { migrateEngagements } from "./migrations/007-engagements.ts";
import { migrateHandoffSentAt } from "./migrations/008-handoff-sent-at.ts";
import { migrateAgentPlatform } from "./migrations/009-agent-platform.ts";
import { migrateMeetings } from "./migrations/010-meetings.ts";
import { migrateIntel } from "./migrations/011-intel.ts";
import { migrateDeliveryLeverage } from "./migrations/012-delivery-leverage.ts";
import { migrateVoice } from "./migrations/013-voice.ts";
import { migrateTriage } from "./migrations/014-triage.ts";
import { migrateVoiceTheme } from "./migrations/015-voice-theme.ts";
import { migrateClosedLoop } from "./migrations/016-closed-loop.ts";
import { migrateAsk } from "./migrations/017-ask.ts";
import { migrateModelSettings } from "./migrations/018-model-settings.ts";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCHEMA = fileURLToPath(new URL("./schema.sql", import.meta.url));

import { migrateBriefs } from './migrations/019-briefs.ts';
import { migrateChannels } from './migrations/020-channels.ts';
export const SCHEMA_VERSION = 20;
const ATTENTION = fileURLToPath(new URL("./migrations/004_attention.sql", import.meta.url));

/**
 * Tables from earlier versions that stored work the user was made to do:
 * per-field confirmation records, classifications, extraction caches.
 */
const DROPPED = [
  "record_fields",
  "field_evidence",
  "extraction_cache",
  "clients",
  "milestones",
  "tasks",
  "runs",
  "blockers",
  "decisions",
  "approvals",
  "evidence",
  "agent_sessions",
];

export type Db = DatabaseSync;

/** App-local rollback protection, not off-device disaster recovery. */
export function openDb(appHome: string, beforeMigrationCommit?: (db: Db) => void): Db {
  fs.mkdirSync(appHome, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(appHome, "pcc.db"));
  try {
    const existed = tableExists(db, "projects");
    const previous = readVersion(db);
    if (previous > SCHEMA_VERSION) throw new Error("Database is newer than this application");
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    if (existed && previous < SCHEMA_VERSION) {
      const backupDir = path.join(appHome, "backups");
      fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
      db.prepare("VACUUM INTO ?").run(path.join(backupDir, `v${previous}-${randomUUID()}.db`));
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      if (existed && previous < 3) migrate(db);
      if (existed && previous < 4 && tableExists(db, "inbox_items")) {
        db.exec(fs.readFileSync(ATTENTION, "utf8"));
      }
      // Journal mode must be configured outside the migration transaction.
      db.exec(fs.readFileSync(SCHEMA, "utf8").replace("PRAGMA journal_mode = WAL;", ""));
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS inbox_revision ON inbox_items(project_id, subject_key, fingerprint)");
      if (previous < 5) migrateDelivery(db);
      if (previous < 6) migrateDeliveryCoordination(db);
      if (previous < 7) migrateEngagements(db);
      if (previous < 8) migrateHandoffSentAt(db);
      if (previous < 9) migrateAgentPlatform(db);
      if (previous < 10) migrateMeetings(db);
      if (previous < 11) migrateIntel(db);
      if (previous < 12) migrateDeliveryLeverage(db);
      if (previous < 13) migrateVoice(db);
      if (previous < 14) migrateTriage(db);
      if (previous < 15) migrateVoiceTheme(db);
      if (previous < 16) migrateClosedLoop(db);
      if (previous < 17) migrateAsk(db);
      if (previous < 18) migrateModelSettings(db);
      if (previous < 19) migrateBriefs(db);
      if (previous < 20) migrateChannels(db);
      if (previous !== SCHEMA_VERSION) {
        db.exec("DELETE FROM schema_meta");
        db.prepare("INSERT INTO schema_meta (version) VALUES (?)").run(SCHEMA_VERSION);
        beforeMigrationCommit?.(db);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function tableExists(db: Db, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name) !==
    undefined
  );
}

function readVersion(db: Db): number {
  if (!tableExists(db, "schema_meta")) return 0;
  const row = db.prepare("SELECT version FROM schema_meta LIMIT 1").get() as
    | { version: number }
    | undefined;
  return row?.version ?? 0;
}

function migrate(db: Db): void {
  for (const t of DROPPED) db.exec(`DROP TABLE IF EXISTS ${t}`);
  // Snapshots and inbox rows from the setup era describe work that no longer
  // exists; they cannot be translated, so they are discarded.
  for (const t of ["adapter_issues", "snapshots", "inbox_items"]) {
    if (tableExists(db, t)) db.exec(`DELETE FROM ${t}`);
  }
  // The classification columns are dropped by rebuilding projects, but SQLite
  // makes that costly; leaving them unused is harmless and keeps ids stable.
}
