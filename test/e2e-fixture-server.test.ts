import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

/** The cross-repo e2e fixture boots DAVE's real server on a free loopback port (never 4317/4318), isolated. */
const SCRIPT = fileURLToPath(new URL("../scripts/e2e-fixture-server.ts", import.meta.url));
const children: ChildProcess[] = []; const roots: string[] = [];
afterEach(() => { for (const c of children.splice(0)) c.kill("SIGTERM"); for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });

function repo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...args: string[]) => execFileSync("git", ["-c", "user.email=fixture@example.invalid", "-c", "user.name=fixture", "-C", dir, ...args], { stdio: "ignore" });
  g("init", "-q"); fs.writeFileSync(path.join(dir, "README.md"), "fixture\n"); g("add", "."); g("commit", "-qm", "init");
  return dir;
}
function start(env: Record<string, string>): Promise<string> {
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", SCRIPT], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  return new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`timeout: ${out}`)), 40_000);
    const on = (b: Buffer) => { out += b.toString(); const m = /DAVE_FIXTURE_READY (\S+)/.exec(out); if (m) { clearTimeout(timer); resolve(m[1]!); } };
    child.stdout!.on("data", on); child.stderr!.on("data", on);
    child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`exited ${code}: ${out}`)); });
  });
}

describe("e2e fixture server", () => {
  it("serves one executable two-repository proposal and non-executable ones, without leaking quotes", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "dave-e2e-")); roots.push(root);
    const a = repo(path.join(root, "repos", "storefront")), b = repo(path.join(root, "repos", "billing"));
    const origin = await start({ DAVE_FIXTURE_ROOT: path.join(root, "dave"), DAVE_FIXTURE_REPOS: `${a}:${b}`, DAVE_FIXTURE_PORT: "0" });
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(origin).not.toMatch(/:(4317|4318)$/);
    const res = await fetch(`${origin}/api/intel/proposals`, { headers: { origin } });
    const list = await res.json() as { schema: string; proposals: { executable: boolean; nonExecutableReason?: string; targets: { path: string; role: string }[] }[] };
    expect(list.schema).toBe("dave.objective-proposal-list/v1");
    const exec = list.proposals.filter((p) => p.executable);
    expect(exec).toHaveLength(1);
    // Targets carry the shared project key: the realpath exactly as the file system spells it.
    expect(exec[0]!.targets.map((t) => [t.path, t.role])).toEqual([[fs.realpathSync.native(a), "primary"], [fs.realpathSync.native(b), "related"]]);
    expect(list.proposals.map((p) => p.nonExecutableReason)).toEqual(expect.arrayContaining(["tentative", "human_only"]));
    const text = JSON.stringify(list);
    expect(text).not.toContain("board meets");
    expect(text).not.toContain("dark mode at some point");
    expect(text).not.toContain("@");
  }, 60_000);

  it("refuses the real DAVE ports", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "dave-e2e-")); roots.push(root);
    expect(() => execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", SCRIPT], {
      env: { ...process.env, DAVE_FIXTURE_ROOT: path.join(root, "dave"), DAVE_FIXTURE_REPOS: "/a:/b", DAVE_FIXTURE_PORT: "4317" }, stdio: "pipe" })).toThrow();
  });
});
