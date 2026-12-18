import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { registerRequestGuard, localBrowserOrigins, CSRF_HEADER, CSRF_PATH, GUARDED_BODY_LIMIT, UPLOAD_BODY_LIMIT } from "../src/server/request-guard.ts";
import { buildServer } from "../src/server/index.ts";
import { sourcePaths } from "../src/shared/paths.ts";
import { tempDir } from "./helpers.ts";

const origin = "http://127.0.0.1:4317", host = "127.0.0.1:4317";
const apps: FastifyInstance[] = [], roots: string[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
function fixture(origins = localBrowserOrigins(4317)) {
  const app = Fastify(); apps.push(app);
  registerRequestGuard(app, origins);
  let handled = 0;
  app.get("/api/providers", async () => ({ connected: false }));
  app.get("/api/delivery/focus", async () => ({ projectId: "fixture" }));
  app.post("/api/providers/connect", async (req) => { handled++; return { accepted: req.body }; });
  app.post("/api/projects/:id/delivery/goal", async () => { handled++; return { ok: true }; });
  app.post("/api/providers/failure", async () => { throw new Error("SYNTHETIC_PROVIDER_SECRET"); });
  app.post("/api/providers/small", { bodyLimit: 16 }, async () => { handled++; return { ok: true }; });
  app.post("/api/providers/large", { bodyLimit: 1024 * 1024 }, async () => { handled++; return { ok: true }; });
  app.post("/api/files", { config: { upload: true } }, async (req) => { handled++; return { bytes: Buffer.isBuffer(req.body) ? req.body.length : -1 }; });
  app.post("/api/voice/upload-lookalike", { config: { upload: false }, bodyLimit: UPLOAD_BODY_LIMIT }, async () => { handled++; return { ok: true }; });
  app.register(async (child) => {
    child.post("/:id/delivery/generate", async () => { handled++; return { ok: true }; });
  }, { prefix: "/api/projects" });
  return { app, handled: () => handled };
}
async function token(app: FastifyInstance, requestedOrigin = origin) {
  const res = await app.inject({ url: CSRF_PATH, headers: { host: new URL(requestedOrigin).host, origin: requestedOrigin } });
  expect(res.statusCode).toBe(200);
  expect(res.json().token).toMatch(/^[a-f0-9]{64}$/);
  return res.json().token as string;
}
const headers = (csrf: string) => ({ host, origin, [CSRF_HEADER]: csrf, "content-type": "application/json" });

describe("local provider/planning request boundary", () => {
  it("applies the read boundary to the chosen delivery focus", async () => {
    const { app } = fixture();
    expect((await app.inject({ url: "/api/delivery/focus", headers: { host } })).statusCode).toBe(403);
    expect((await app.inject({ url: "/api/delivery/focus", headers: { host, origin: "https://untrusted.example" } })).statusCode).toBe(403);
    const accepted = await app.inject({ url: "/api/delivery/focus", headers: { host, origin } });
    expect(accepted.statusCode).toBe(200); expect(accepted.headers["cache-control"]).toBe("no-store");
  });
  it("accepts configured same-origin requests and same-origin browser token fetches", async () => {
    const { app, handled } = fixture();
    const bootstrap = await app.inject({ url: CSRF_PATH, headers: { host, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" } });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.headers["cache-control"]).toBe("no-store");
    expect(bootstrap.headers["x-content-type-options"]).toBe("nosniff");
    expect(bootstrap.headers["cross-origin-resource-policy"]).toBe("same-origin");
    expect(bootstrap.headers["access-control-allow-origin"]).toBeUndefined();
    const csrf = await token(app);
    expect(bootstrap.json().token).toBe(csrf);
    for (const url of ["/api/providers/connect", "/api/projects/fixture/delivery/goal", "/api/projects/fixture/delivery/generate"]) {
      const res = await app.inject({ method: "POST", url, headers: headers(csrf), payload: { goal: "Synthetic workflow" } });
      expect(res.statusCode).toBe(200);
    }
    expect(handled()).toBe(3);
    expect((await app.inject({ url: "/api/providers", headers: { host, origin } })).statusCode).toBe(200);
  });

  it.each(["evil.example:4317", "127.0.0.1.evil.example:4317", "localhost.evil.example:4317", "0.0.0.0:4317", "127.1:4317", "localhost:9999", "127.0.0.1"])("rejects unconfigured Host %s without trusting forwarded headers", async (badHost) => {
    const { app, handled } = fixture(), csrf = await token(app);
    const res = await app.inject({ method: "POST", url: "/api/providers/connect", headers: { ...headers(csrf), host: badHost, "x-forwarded-host": host, "x-forwarded-proto": "http" }, payload: {} });
    expect(res.statusCode).toBe(403);
    expect(handled()).toBe(0);
    expect(res.body).not.toContain(csrf);
  });

  it.each(["null", "https://evil.example", "http://localhost:4317", "http://127.0.0.1:4318", origin + "/", origin + "/private", origin + "#fragment"])("rejects mismatched/malformed Origin %s", async (badOrigin) => {
    const { app, handled } = fixture(), csrf = await token(app);
    const res = await app.inject({ method: "POST", url: "/api/projects/id/delivery/goal", headers: { ...headers(csrf), origin: badOrigin }, payload: {} });
    expect(res.statusCode).toBe(403);
    expect(handled()).toBe(0);
    expect((await app.inject({ url: CSRF_PATH, headers: { host, origin: badOrigin } })).statusCode).toBe(403);
  });

  it("rejects missing Origin/Fetch Metadata, cross-site fetches and navigations", async () => {
    const { app, handled } = fixture(), csrf = await token(app);
    expect((await app.inject({ url: CSRF_PATH, headers: { host } })).statusCode).toBe(403);
    for (const extra of [
      { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" },
      { "sec-fetch-site": "none" }, { "sec-fetch-dest": "script" }, { "sec-fetch-mode": "navigate" },
    ]) {
      const response = await app.inject({ method: "POST", url: "/api/providers/connect", headers: { ...headers(csrf), ...extra }, payload: {} });
      expect(response.statusCode).toBe(403);
    }
    const missingOrigin = { host, [CSRF_HEADER]: csrf, "content-type": "application/json" };
    expect((await app.inject({ method: "POST", url: "/api/providers/connect", headers: missingOrigin, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/providers/connect", headers: { ...missingOrigin, "sec-fetch-site": "same-origin" }, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/projects/id/delivery/generate", headers: { host, origin }, payload: {} })).statusCode).toBe(403);
    expect(handled()).toBe(0);
  });

  it("rejects missing/invalid tokens and tokens from other origins or server instances", async () => {
    const { app, handled } = fixture(), other = fixture();
    const otherToken = await token(other.app);
    const aliasToken = await token(app, "http://localhost:4317");
    for (const csrf of ["", "invalid", "0".repeat(64), "a".repeat(1000), otherToken, aliasToken]) {
      const res = await app.inject({ method: "POST", url: "/api/providers/connect", headers: headers(csrf), payload: {} });
      expect(res.statusCode).toBe(403);
      expect(res.body).toBe('{"error":"Missing or invalid CSRF token"}');
    }
    expect((await app.inject({ method: "POST", url: "/api/providers/connect", headers: { host, origin, "content-type": "application/json" }, payload: {} })).statusCode).toBe(403);
    expect(handled()).toBe(0);
  });

  it.each(["text/plain", "application/x-www-form-urlencoded", "application/jsonp", "application/json; charset=latin1", "application/json; unexpected=true"])("rejects non-JSON/unsupported content type %s", async (contentType) => {
    const { app, handled } = fixture(), csrf = await token(app);
    const res = await app.inject({ method: "POST", url: "/api/providers/connect", headers: { ...headers(csrf), "content-type": contentType }, payload: "{}" });
    expect(res.statusCode).toBe(415);
    expect(handled()).toBe(0);
  });

  it("rejects compressed input and accepts UTF-8 JSON", async () => {
    const { app, handled } = fixture(), csrf = await token(app);
    expect((await app.inject({ method: "POST", url: "/api/providers/connect", headers: { ...headers(csrf), "content-encoding": "gzip" }, payload: "{}" })).statusCode).toBe(415);
    expect((await app.inject({ method: "POST", url: "/api/providers/connect", headers: { ...headers(csrf), "content-type": "application/json; charset=utf-8" }, payload: "{}" })).statusCode).toBe(200);
    expect(handled()).toBe(1);
  });

  it.each(["{invalid SYNTHETIC_BODY_SECRET", "", "null", "[]", "42", '"string"', '{"__proto__":{"polluted":true}}'])("rejects malformed/non-object JSON without echoing its contents: %s", async (payload) => {
    const { app, handled } = fixture(), csrf = await token(app);
    const res = await app.inject({ method: "POST", url: "/api/providers/connect", headers: headers(csrf), payload });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("SYNTHETIC_BODY_SECRET");
    expect(res.body).not.toContain("polluted");
    expect(handled()).toBe(0);
  });

  it("enforces byte limits and preserves tighter route limits", async () => {
    const { app, handled } = fixture(), csrf = await token(app);
    for (const [url, payload] of [
      ["/api/providers/connect", JSON.stringify({ text: "x".repeat(GUARDED_BODY_LIMIT) })],
      ["/api/providers/large", JSON.stringify({ text: "x".repeat(GUARDED_BODY_LIMIT) })],
      ["/api/providers/connect", JSON.stringify({ text: "💡".repeat(GUARDED_BODY_LIMIT / 3) })],
      ["/api/providers/small", JSON.stringify({ text: "x".repeat(16) })],
    ]) {
      const res = await app.inject({ method: "POST", url: url!, headers: headers(csrf), payload: payload! });
      expect(res.statusCode).toBe(413);
      expect(res.json()).toEqual({ error: "Request body is too large" });
    }
    expect(handled()).toBe(0);
  });

  it("caps chunked bodies without trusting a Content-Length header", async () => {
    const { app, handled } = fixture(), csrf = await token(app);
    const address = new URL(await app.listen({ host: "127.0.0.1", port: 0 }));
    const result = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const req = http.request({ hostname: "127.0.0.1", port: address.port, path: "/api/providers/connect", method: "POST", headers: headers(csrf), timeout: 5000 }, (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { body += chunk; });
        response.on("end", () => resolve({ status: response.statusCode, body }));
        response.on("error", reject);
      });
      req.on("timeout", () => req.destroy(new Error("Fixture request timed out")));
      req.on("error", reject);
      req.write('{"text":"'); req.write("x".repeat(40000)); req.end("x".repeat(40000) + '"}');
    });
    expect(result).toEqual({ status: 413, body: '{"error":"Request body is too large"}' });
    expect(handled()).toBe(0);
  });

  it("redacts thrown provider errors rather than reflecting secrets", async () => {
    const { app } = fixture(), csrf = await token(app);
    const res = await app.inject({ method: "POST", url: "/api/providers/failure", headers: headers(csrf), payload: {} });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "Request failed" });
    expect(res.body).not.toContain("SYNTHETIC_PROVIDER_SECRET");
  });

  it("supports explicitly configured dev proxies but rejects arbitrary origin configuration", async () => {
    for (const invalid of ["https://localhost:4317", "http://evil.example:4317", "http://localhost:4317/path", "http://user:pass@localhost:4317", "http://0.0.0.0:4317"]) {
      const app = Fastify(); apps.push(app);
      expect(() => registerRequestGuard(app, [invalid])).toThrow("loopback");
    }
    expect(localBrowserOrigins(80)).toEqual(["http://127.0.0.1", "http://localhost"]);
    expect(() => localBrowserOrigins(0)).toThrow("port");
    const devOrigin = "http://localhost:5173";
    const { app } = fixture([devOrigin]), csrf = await token(app, devOrigin);
    expect((await app.inject({ method: "POST", url: "/api/providers/connect", headers: { ...headers(csrf), host: "localhost:5173", origin: devOrigin }, payload: {} })).statusCode).toBe(200);
  });

  it("installs in the real server without requiring new headers from existing clients", async () => {
    const root = tempDir("dave-guard-"); roots.push(root);
    const paths = sourcePaths(path.join(root, "home"), path.join(root, "app"));
    const app = await buildServer(paths, { browserOrigins: [origin] }); apps.push(app);
    app.post("/api/projects/:id/delivery/probe", async () => ({ ok: true }));
    expect((await app.inject("/api/health")).statusCode).toBe(200);
    const csrf = await token(app);
    expect((await app.inject({ method: "POST", url: "/api/projects/fixture/delivery/probe", headers: { host, origin }, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/projects/fixture/delivery/probe", headers: headers(csrf), payload: {} })).statusCode).toBe(200);
  });

  it("accepts raw bytes only on routes flagged as uploads, with every other check intact", async () => {
    const { app, handled } = fixture(), csrf = await token(app);
    const raw = { ...headers(csrf), "content-type": "application/octet-stream" };
    const ok = await app.inject({ method: "POST", url: "/api/files", headers: raw, payload: Buffer.alloc(GUARDED_BODY_LIMIT * 2) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ bytes: GUARDED_BODY_LIMIT * 2 });
    expect(handled()).toBe(1);
    for (const bad of [{ [CSRF_HEADER]: "" }, { origin: "https://evil.example" }, { host: "evil.example:4317" }, { "sec-fetch-site": "cross-site" }]) {
      expect((await app.inject({ method: "POST", url: "/api/files", headers: { ...raw, ...bad }, payload: Buffer.from("x") })).statusCode).toBe(403);
    }
    expect((await app.inject({ method: "POST", url: "/api/files", headers: { ...raw, "content-encoding": "gzip" }, payload: Buffer.from("x") })).statusCode).toBe(415);
    expect((await app.inject({ method: "POST", url: "/api/files", headers: headers(csrf), payload: {} })).statusCode).toBe(415);
    const tooBig = await app.inject({ method: "POST", url: "/api/files", headers: raw, payload: Buffer.alloc(UPLOAD_BODY_LIMIT + 1) });
    expect(tooBig.statusCode).toBe(413);
    expect(tooBig.json()).toEqual({ error: "File is too large" });
    for (const url of ["/api/providers/connect", "/api/voice/upload-lookalike"]) {
      expect((await app.inject({ method: "POST", url, headers: raw, payload: Buffer.from("x") })).statusCode).toBe(415);
      expect((await app.inject({ method: "POST", url, headers: headers(csrf), payload: JSON.stringify({ t: "x".repeat(GUARDED_BODY_LIMIT) }) })).statusCode).toBe(413);
    }
    expect(handled()).toBe(1);
  });

  it("guards the clean-up namespace: origin, CSRF, JSON only and the 64 KB ceiling", async () => {
    const { app, handled } = fixture();
    app.get("/api/triage/batches", async () => ({ batches: [] }));
    app.post("/api/triage/apply", async () => { return { ok: true }; });
    const csrf = await token(app);
    expect((await app.inject({ url: "/api/triage/batches", headers: { host } })).statusCode).toBe(403);
    expect((await app.inject({ url: "/api/triage/batches", headers: { host, origin } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/triage/apply", headers: { host, origin, "content-type": "application/json" }, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/triage/apply", headers: { ...headers(csrf), origin: "https://evil.example" }, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/triage/apply", headers: { ...headers(csrf), "content-type": "application/octet-stream" }, payload: Buffer.from("x") })).statusCode).toBe(415);
    expect((await app.inject({ method: "POST", url: "/api/triage/apply", headers: headers(csrf), payload: JSON.stringify({ t: "x".repeat(GUARDED_BODY_LIMIT) }) })).statusCode).toBe(413);
    expect((await app.inject({ method: "POST", url: "/api/triage/apply", headers: headers(csrf), payload: {} })).statusCode).toBe(200);
    expect(handled()).toBe(0);
  });
});

describe("channel routes are guarded", () => {
  it("rejects channel, talk and history writes without a same-origin CSRF token", async () => {
    const app = Fastify(); apps.push(app);
    registerRequestGuard(app, localBrowserOrigins(4317));
    let handled = 0;
    for (const url of ["/api/channels", "/api/channels/ch-1/talk", "/api/talk", "/api/talk/ce-1/assign", "/api/history/search"]) {
      app.post(url, async () => { handled++; return { ok: true }; });
    }
    for (const url of ["/api/channels", "/api/channels/ch-1/talk", "/api/talk", "/api/talk/ce-1/assign", "/api/history/search"]) {
      const res = await app.inject({ method: "POST", url, headers: { host, origin, "content-type": "application/json" }, payload: "{}" });
      expect(res.statusCode).toBe(403);
      const cross = await app.inject({ method: "POST", url, headers: { host, origin: "http://evil.test", "content-type": "application/json" }, payload: "{}" });
      expect(cross.statusCode).toBe(403);
    }
    expect(handled).toBe(0);
    const t = await token(app);
    const ok = await app.inject({ method: "POST", url: "/api/talk", headers: { host, origin, "content-type": "application/json", [CSRF_HEADER]: t }, payload: "{}" });
    expect(ok.statusCode).toBe(200);
  });
});
