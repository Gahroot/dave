import type { Db } from "../db/index.ts";
import { DEFAULT_OPENAI_MODEL, isOpenAIModel, MODEL_FEATURES, type ModelChoices, type ModelFeature, type OpenAIModel } from "./models.ts";

export function modelSettings(db: Db) {
  return {
    /** A missing row or a model no longer offered reads as the default. */
    get(): ModelChoices {
      const rows = db.prepare("SELECT feature, model FROM model_settings").all() as { feature: string; model: string }[];
      const choices = Object.fromEntries(MODEL_FEATURES.map(f => [f, DEFAULT_OPENAI_MODEL])) as ModelChoices;
      for (const row of rows) if ((MODEL_FEATURES as readonly string[]).includes(row.feature) && isOpenAIModel(row.model)) choices[row.feature as ModelFeature] = row.model;
      return choices;
    },
    set(feature: ModelFeature, model: OpenAIModel, at: string): void {
      db.prepare(`INSERT INTO model_settings(feature, model, updated_at) VALUES (?,?,?)
        ON CONFLICT(feature) DO UPDATE SET model = excluded.model, updated_at = excluded.updated_at`).run(feature, model, at);
    },
  };
}
