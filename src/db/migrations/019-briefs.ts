import type { Db } from '../index.ts';

/** Additive. Never rewrite the plan or the evidence behind a grouping. */
export function migrateBriefs(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS brief_filing (
    item_id TEXT PRIMARY KEY NOT NULL REFERENCES intel_items(id) ON DELETE CASCADE,
    batch TEXT, handed TEXT, gap TEXT CHECK(gap IS NULL OR length(gap) BETWEEN 1 AND 1000), reviewed TEXT
  ) STRICT`);
}
