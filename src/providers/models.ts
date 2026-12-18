/** Pure: shared by the server and the UI. Listing a model does not prove the account can use it. */
export const OPENAI_MODELS = ["gpt-6-astra", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-luna"] as const;
export type OpenAIModel = (typeof OPENAI_MODELS)[number];
export const DEFAULT_OPENAI_MODEL: OpenAIModel = "gpt-6-astra";
export const MODEL_LABEL: Record<OpenAIModel, string> = {
  "gpt-6-astra": "GPT-6 Astra", "gpt-6.1-sol": "GPT-6.1 Sol", "gpt-6.1-terra": "GPT-6.1 Terra", "gpt-6-luna": "GPT-6 Luna",
};
export function isOpenAIModel(value: unknown): value is OpenAIModel {
  return typeof value === "string" && (OPENAI_MODELS as readonly string[]).includes(value);
}
/** Features that remember their own model. Delivery planning keeps its per-project choice in the goal. */
export const MODEL_FEATURES = ["ask", "meetings"] as const;
export type ModelFeature = (typeof MODEL_FEATURES)[number];
export type ModelChoices = Record<ModelFeature, OpenAIModel>;
export type ModelSettingsResponse = { models: { id: OpenAIModel; label: string }[]; choices: ModelChoices };
