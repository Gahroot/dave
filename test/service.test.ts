import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ENTRY, FALLBACK_PATH, LABEL, NODE_ARGS, PASSTHROUGH_ENV, PORT, appTarget, buildPlist, install, parseArgs, parseSentinel,
  repoTarget, serviceEnv, status, targetProblems, uninstall, type Deps, type RunResult,
} from "../scripts/service.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const serverRs = fs.readFileSync(path.join(ROOT, "src-tauri/src/server.rs"), "utf8");
const pathsRs = fs.readFileSync(path.join(ROOT, "src-tauri/src/paths.rs"), "utf8");

const tmp: string[] = [];
afterEach(() => { for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function fakeApp(complete = true): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dave-service-"));
  tmp.push(root);
  const app = path.join(root, "DAVE & Co.app");
  fs.mkdirSync(path.join(app, "Contents/MacOS"), { recursive: true });
  fs.writeFileSync(path.join(app, "Contents/MacOS/node"), "");
  fs.mkdirSync(path.join(app, "Contents/Resources/server/src/server"), { recursive: true });
  fs.writeFileSync(path.join(app, "Contents/Resources/server", ENTRY), "");
  if (complete) fs.mkdirSync(path.join(app, "Contents/Resources/server/node_modules"));
  return app;
}

function deps(over: Partial<Deps> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dave-service-home-"));
  tmp.push(root);
  const calls: string[][] = [];
  const lines: string[] = [];
  let isLoaded = false;
  const launchctl = (args: string[]): RunResult => {
    calls.push(args);
    if (args[0] === "print") return isLoaded ? { code: 0, stdout: "\tstate = running\n\tpid = 42\n", stderr: "" } : { code: 113, stdout: "", stderr: "not found" };
    if (args[0] === "bootstrap") isLoaded = true;
    if (args[0] === "bootout") isLoaded = false;
    return { code: 0, stdout: "", stderr: "" };
  };
  const d: Deps = {
    home: path.join(root, "home"), uid: 501, env: {}, launchAgentsDir: path.join(root, "LaunchAgents"),
    launchctl, health: async () => null, shellPath: () => "/opt/homebrew/bin:/usr/bin:/bin", log: (l) => lines.push(l), ...over,
  };
  return { d, calls, lines };
}

describe("DAVE login service", () => {
  it("mirrors the desktop supervisor's command line and environment (server.rs, paths.rs)", () => {
    const rsList = /const PASSTHROUGH_ENV: \[&str; \d+\] = \[([^\]]*)\]/.exec(serverRs)?.[1];
    expect(rsList, "PASSTHROUGH_ENV in server.rs").toBeDefined();
    expect([...rsList!.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual([...PASSTHROUGH_ENV]);
    expect(serverRs).toMatch(new RegExp(`pub const PREFERRED_PORT: u16 = ${PORT};`));
    for (const arg of NODE_ARGS) expect(serverRs).toContain(`.arg("${arg}")`);
    expect(serverRs).toContain(`join("${ENTRY}")`);
    expect(serverRs).toContain(`resource_dir.join("server")`);
    expect(serverRs).toContain(`.env("NODE_ENV", "production")`);
    expect(serverRs).toMatch(/\.env\("PORT", port\.to_string\(\)\)/);
    expect(serverRs).toMatch(/\.env\("PATH", /);
    expect(pathsRs).toContain(`pub const FALLBACK_PATH: &str = "${FALLBACK_PATH}";`);
    expect(pathsRs).toContain(`.join("node")`);
    expect(pathsRs).toContain(`PATH_START: &str = "__DAVE_PATH_START__"`);
    // The bundle layout server.rs resolves: Contents/MacOS/node, Contents/Resources/server/src/server/index.ts.
    const t = appTarget("/Applications/DAVE.app");
    expect(t).toEqual({ mode: "app", node: "/Applications/DAVE.app/Contents/MacOS/node", serverDir: "/Applications/DAVE.app/Contents/Resources/server", entry: "/Applications/DAVE.app/Contents/Resources/server/src/server/index.ts" });
  });

  it("builds the environment like server.rs: PORT, NODE_ENV, login PATH, HOME and only the pass-through keys", () => {
    const env = serviceEnv({ PCC_HOME: "/x/home", PCC_MOBILE_PORT: "5000", DAVE_AGENT_COMMAND: "", OPENAI_API_KEY: "sk-no", PATH: "/usr/bin" }, "/Users/me", "/a:/b");
    expect(env).toEqual({ PORT: "4317", NODE_ENV: "production", PATH: "/a:/b", HOME: "/Users/me", PCC_HOME: "/x/home", PCC_MOBILE_PORT: "5000" });
  });

  it("writes a launchd plist with KeepAlive, RunAtLoad, logs and escaped paths", () => {
    const app = "/Apps/DAVE & <x>.app";
    const plist = buildPlist({ target: appTarget(app), env: { PORT: "4317", PATH: "/a" }, logFile: "/h/.portfolio-command-center/logs/server.log" });
    expect(plist).toContain(`<string>${LABEL}</string>`);
    expect(plist).toContain("<string>/Apps/DAVE &amp; &lt;x&gt;.app/Contents/MacOS/node</string>\n      <string>--experimental-strip-types</string>\n      <string>/Apps/DAVE &amp; &lt;x&gt;.app/Contents/Resources/server/src/server/index.ts</string>");
    expect(plist).toContain("<key>WorkingDirectory</key>\n    <string>/Apps/DAVE &amp; &lt;x&gt;.app/Contents/Resources/server</string>");
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>StandardOutPath<\/key>\s*<string>\/h\/.portfolio-command-center\/logs\/server.log<\/string>/);
    expect(plist).toMatch(/<key>StandardErrorPath<\/key>\s*<string>\/h\/.portfolio-command-center\/logs\/server.log<\/string>/);
  });

  it("parses the login-shell PATH sentinel amid rc-file noise", () => {
    expect(parseSentinel("motd\n__DAVE_PATH_START__/a:/b__DAVE_PATH_END__\nbye")).toBe("/a:/b");
    expect(parseSentinel("nothing")).toBeNull();
  });

  it("refuses an incomplete or missing bundle and installs nothing", async () => {
    const { d, calls, lines } = deps();
    expect(await install(d, appTarget(fakeApp(false)))).toBe(1);
    expect(await install(d, appTarget("/nonexistent/DAVE.app"))).toBe(1);
    expect(fs.existsSync(d.launchAgentsDir)).toBe(false);
    expect(calls).toEqual([]);
    expect(lines.join("\n")).toMatch(/node_modules is missing/);
    expect(lines.join("\n")).toMatch(/no Node runtime/);
  });

  it("installs into the injected LaunchAgents dir, is idempotent, reloads on change and uninstalls", async () => {
    const app = fakeApp();
    const { d, calls } = deps();
    const data = path.join(path.dirname(d.launchAgentsDir), "data dave");
    d.env = { PCC_HOME: data };
    expect(await install(d, appTarget(app))).toBe(0);
    expect(fs.statSync(path.join(data, "logs")).isDirectory()).toBe(true);
    const file = path.join(d.launchAgentsDir, `${LABEL}.plist`);
    const plist = fs.readFileSync(file, "utf8");
    expect(plist).toContain(`<string>${data}/logs/server.log</string>`);
    expect(plist).toContain(`<key>PCC_HOME</key>\n      <string>${data}</string>`);
    expect(calls).toEqual([["print", `gui/501/${LABEL}`], ["bootstrap", "gui/501", file]]);

    calls.length = 0;
    expect(await install(d, appTarget(app))).toBe(0);
    expect(calls).toEqual([["print", `gui/501/${LABEL}`]]);

    calls.length = 0;
    d.shellPath = () => "/changed/bin:/usr/bin";
    expect(await install(d, appTarget(app))).toBe(0);
    expect(calls.map((c) => c[0])).toEqual(["print", "bootout", "bootstrap"]);

    calls.length = 0;
    expect(uninstall(d)).toBe(0);
    expect(fs.existsSync(file)).toBe(false);
    expect(calls.map((c) => c[0])).toEqual(["print", "bootout"]);
    calls.length = 0;
    expect(uninstall(d)).toBe(0);
    expect(calls.map((c) => c[0])).toEqual(["print"]);
  });

  it("status reports healthy only for this service's app home", async () => {
    const app = fakeApp();
    const { d, lines } = deps();
    expect(await status(d)).toBe(1);
    await install(d, appTarget(app));
    d.health = async () => ({ ok: true, appHome: path.join(d.home, ".portfolio-command-center") });
    lines.length = 0;
    expect(await status(d)).toBe(0);
    expect(lines.join("\n")).toMatch(/launchd: running \(pid 42\)/);
    d.health = async () => ({ ok: true, appHome: "/elsewhere" });
    expect(await status(d)).toBe(1);
  });

  it("parses commands: default app bundle, --app and --repo (development)", () => {
    expect(parseArgs(["install"], "/repo").target).toEqual(appTarget("/Applications/DAVE.app"));
    expect(parseArgs(["install", "--app", "/tmp/D.app"], "/repo").target.node).toBe("/tmp/D.app/Contents/MacOS/node");
    expect(parseArgs(["install", "--repo"], "/repo").target).toEqual(repoTarget("/repo", process.execPath));
    expect(parseArgs(["install", "--repo", "/other"], "/repo").target.entry).toBe("/other/src/server/index.ts");
    expect(() => parseArgs(["start"], "/repo")).toThrow(/Unknown command/);
    expect(() => parseArgs(["install", "--bogus"], "/repo")).toThrow(/Unknown option/);
    expect(targetProblems(repoTarget(ROOT, process.execPath))).toEqual([]);
  });
});
