import type { Db } from "../index.ts";

/** Per-feature model choice (Ask meetings, meeting analysis). Additive only; no row means the default model. */
export function migrateModelSettings(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS model_settings (
    feature TEXT PRIMARY KEY CHECK(feature IN ('ask','meetings')),
    model TEXT NOT NULL CHECK(length(model) BETWEEN 1 AND 100),
    updated_at TEXT NOT NULL
  );`);
}
