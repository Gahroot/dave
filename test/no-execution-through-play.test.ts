import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * DAVE never calls EZ Coder Play. It publishes proposals (GET routes Pew reads) and reads Play's exported evidence
 * files through readOnlyFs; it never talks to the Play service (HTTP API, token, service.json, operator keys) and never
 * writes under ~/.ezcoder/play. Like no-execution-through-pew.test.ts, these pin the boundary in the source.
 */
const SRC = fileURLToPath(new URL("../src", import.meta.url));
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sourceFiles(p) : /\.(ts|tsx|mjs|js)$/.test(e.name) ? [p] : [];
  }).sort();
}
const rel = (p: string) => path.relative(SRC, p);

const FORBIDDEN: { name: string; re: RegExp }[] = [
  { name: "Play service HTTP API path", re: /\/play\/v1\b/ },
  { name: "Play service discovery file", re: /service\.json/ },
  { name: "Play operator keys", re: /operators\.json/ },
  { name: "Play service token header", re: /x-ez-token/i },
  { name: "Play engine lock", re: /engine\.lock/ },
  { name: "starting the Play service", re: /play-service/ },
  { name: "Play sidecar env", re: /\bGG_APP_(TOKEN|PORT)\b/ },
  { name: "EZ Coder app sidecar routes", re: /["'`]\/play(\/answer)?["'`]/ },
];

describe("DAVE never calls EZ Coder Play", () => {
  it("no src file talks to the Play service, its token, keys or lock", () => {
    const hits: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const text = fs.readFileSync(file, "utf8");
      for (const f of FORBIDDEN) if (f.re.test(text)) hits.push(`${rel(file)}: ${f.name}`);
    }
    expect(hits).toEqual([]);
  });

  it("Play evidence is read only through readOnlyFs, with no network or process access", () => {
    const text = fs.readFileSync(path.join(SRC, "work/play-evidence.ts"), "utf8");
    const imports = [...text.matchAll(/^\s*import[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1] ?? "");
    expect(imports.filter((s) => /^(node:)?(fs|fs\/promises|child_process|http|https|net)$/.test(s))).toEqual([]);
    expect(imports).toContain("../adapters/read-only-fs.ts");
    expect(text).not.toMatch(/\bfetch\s*\(/);
  });

  it("the proposal path only reads: no fetch, no processes, no agents", () => {
    for (const r of ["intel/proposals.ts", "server/proposal-routes.ts"]) {
      const text = fs.readFileSync(path.join(SRC, r), "utf8");
      expect(text, r).not.toMatch(/\bfetch\s*\(|child_process|app\.(post|put|patch|delete)\(/);
      expect(text, r).not.toMatch(/from\s+["'][^"']*agents\//);
    }
  });
});
