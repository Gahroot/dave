import type { FastifyInstance } from "fastify";
import type { Db } from "../db/index.ts";
import { modelSettings } from "../providers/model-settings.ts";
import { isOpenAIModel, MODEL_FEATURES, MODEL_LABEL, OPENAI_MODELS, type ModelFeature, type ModelSettingsResponse } from "../providers/models.ts";
import { strictObject } from "./provider-routes.ts";

/** Under /api/providers, so the request guard (CSRF + exact Origin) covers it. */
export function registerModelRoutes(app: FastifyInstance, db: Db, now: () => Date = () => new Date()) {
  const settings = modelSettings(db);
  const view = (): ModelSettingsResponse => ({ models: OPENAI_MODELS.map(id => ({ id, label: MODEL_LABEL[id] })), choices: settings.get() });
  app.get("/api/providers/models", async () => view());
  app.post("/api/providers/models", async (req, reply) => {
    strictObject(req.body, ["feature", "model"]);
    const { feature, model } = req.body;
    if (typeof feature !== "string" || !(MODEL_FEATURES as readonly string[]).includes(feature)) return reply.code(400).send({ error: "Unknown feature" });
    if (!isOpenAIModel(model)) return reply.code(400).send({ error: "Unsupported model" });
    settings.set(feature as ModelFeature, model, now().toISOString());
    return view();
  });
}
