import { useCallback, useEffect, useState } from "react";
import { NativeSelect } from "@mantine/core";
import { MODEL_LABEL, OPENAI_MODELS, type ModelFeature, type ModelSettingsResponse, type OpenAIModel } from "../../providers/models.ts";
import { deliveryApi } from "../delivery-api.ts";

const fallback = OPENAI_MODELS.map(id => ({ id, label: MODEL_LABEL[id] }));

/** The saved model for one feature. Changing it saves right away; the next request uses it. */
export function useModelChoice(feature: ModelFeature) {
  const [models, setModels] = useState(fallback);
  const [value, setValue] = useState<OpenAIModel | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    deliveryApi<ModelSettingsResponse>("/api/providers/models", undefined, ac.signal)
      .then(r => { setModels(r.models); setValue(r.choices[feature]); }, e => { if (!ac.signal.aborted) setError(e instanceof Error ? e.message : "Models unavailable."); });
    return () => ac.abort();
  }, [feature]);
  const choose = useCallback(async (model: OpenAIModel) => {
    setBusy(true); setError(null);
    const previous = value; setValue(model);
    try { const r = await deliveryApi<ModelSettingsResponse>("/api/providers/models", { feature, model }); setValue(r.choices[feature]); }
    catch (e) { setValue(previous); setError(e instanceof Error ? e.message : "Could not save the model."); }
    finally { setBusy(false); }
  }, [feature, value]);
  return { models, value, choose, busy, error };
}

export function ModelSelect({ feature, label, description }: { feature: ModelFeature; label: string; description?: string }) {
  const { models, value, choose, busy, error } = useModelChoice(feature);
  return <NativeSelect label={label} description={description} value={value ?? ""} disabled={busy || value === null} error={error ?? undefined}
    onChange={e => void choose(e.currentTarget.value as OpenAIModel)} data={models.map(m => ({ value: m.id, label: m.label }))} />;
}
