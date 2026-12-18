import { PlanningFailure, type PlanningInference } from "../providers/openai.ts";
import type { OpenAIModel } from "../providers/models.ts";

/**
 * The one way channel code talks to the model. Every caller has a deterministic fallback, so a missing ChatGPT
 * connection never blocks the owner: words are saved, conclusions are marked provisional.
 * Tests pass a fake `inference`; nothing here touches the network or the Keychain on its own.
 */
export type ModelResult<T> = { ok: true; value: T } | { ok: false; reason: "not_connected" | "failed" | "invalid"; detail: string };
export type ChannelModel = {
  available(): boolean;
  /** Ask for one JSON object; `validate` returns null to reject the shape. */
  json<T>(req: { operation: string; system: string; user: string; maxOutputBytes?: number; timeoutMs?: number; signal?: AbortSignal }, validate: (value: unknown) => T | null): Promise<ModelResult<T>>;
};

export type ChannelModelOptions = {
  inference?: PlanningInference;
  /** Storage-free status check; never restores or starts a sign-in. */
  connected: () => boolean;
  model: () => OpenAIModel;
};

/** Pulls the first JSON object out of a reply that may be wrapped in a code fence or prose. */
export function parseJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced ? fenced[1] : text) ?? "";
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(body.slice(start, end + 1)); } catch { return null; }
}

export function channelModel(options: ChannelModelOptions): ChannelModel {
  return {
    available: () => !!options.inference && options.connected(),
    async json(req, validate) {
      if (!options.inference || !options.connected()) return { ok: false, reason: "not_connected", detail: "Connect ChatGPT in Settings to let DAVE interpret this." };
      let text: string;
      try {
        text = await options.inference({
          model: options.model(), operationId: req.operation, system: req.system, user: req.user,
          signal: req.signal ?? AbortSignal.timeout(req.timeoutMs ?? 120_000), maxOutputBytes: req.maxOutputBytes ?? 32_000,
          timeoutMs: req.timeoutMs ?? 120_000,
        });
      } catch (error) {
        const code = error instanceof PlanningFailure ? error.code : "provider_error";
        return { ok: false, reason: code === "connection_required" ? "not_connected" : "failed", detail: code };
      }
      const value = validate(parseJsonObject(text));
      return value === null ? { ok: false, reason: "invalid", detail: "The model reply did not match the expected shape." } : { ok: true, value };
    },
  };
}
