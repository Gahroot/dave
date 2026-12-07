/**
 * Runs DAVE's server as a per-user macOS login service (launchd LaunchAgent),
 * so Pew and the phone can reach http://127.0.0.1:4317 without the desktop window.
 *
 *   npm run service -- install [--app /Applications/DAVE.app | --repo [dir]]
 *   npm run service -- uninstall
 *   npm run service -- status
 *
 * The command line and environment mirror the desktop supervisor
 * (src-tauri/src/server.rs `spawn`, src-tauri/src/paths.rs); test/service.test.ts
 * checks that parity against the Rust sources. The service only runs the
 * existing loopback server: nothing here starts work or talks to Pew or Play.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LABEL = "com.dave.portfolio-command-center.server";
export const DEFAULT_APP = "/Applications/DAVE.app";
/** server.rs PREFERRED_PORT; Pew reads DAVE here. */
export const PORT = 4317;
/** paths.rs FALLBACK_PATH. */
export const FALLBACK_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
/** server.rs PASSTHROUGH_ENV: copied from the installing shell when set. */
export const PASSTHROUGH_ENV = ["PCC_HOME", "PCC_MOBILE_PORT", "DAVE_AGENT_COMMAND"] as const;
export const NODE_ARGS = ["--experimental-strip-types"] as const;
export const ENTRY = "src/server/index.ts";
const PATH_START = "__DAVE_PATH_START__";
const PATH_END = "__DAVE_PATH_END__";

export type Target = { mode: "app" | "repo"; node: string; serverDir: string; entry: string };

/** The installed bundle: Contents/MacOS/node + Contents/Resources/server (server.rs `precheck`). */
export function appTarget(app: string): Target {
  const serverDir = path.join(app, "Contents/Resources/server");
  return { mode: "app", node: path.join(app, "Contents/MacOS/node"), serverDir, entry: path.join(serverDir, ENTRY) };
}

/** A repo checkout, run with the Node that runs this script (development). */
export function repoTarget(dir: string, node: string): Target {
  return { mode: "repo", node, serverDir: dir, entry: path.join(dir, ENTRY) };
}

/** Why this target cannot run; empty when it can. */
export function targetProblems(t: Target, exists: (p: string) => boolean = fs.existsSync): string[] {
  const problems: string[] = [];
  const where = t.mode === "app" ? "the app bundle" : "the checkout";
  if (!exists(t.node)) problems.push(t.mode === "app" ? `${where} has no Node runtime at ${t.node}. Install DAVE.app first (npm run desktop:build, then copy with ditto).` : `node not found at ${t.node}`);
  if (!exists(t.entry)) problems.push(`server entry not found at ${t.entry}`);
  if (!exists(path.join(t.serverDir, "node_modules"))) {
    problems.push(t.mode === "app"
      ? `${where} is incomplete: ${path.join(t.serverDir, "node_modules")} is missing. Reinstall DAVE.app (copy with ditto, not Finder).`
      : `${path.join(t.serverDir, "node_modules")} is missing; run npm ci`);
  }
  return problems;
}

export function appHome(env: NodeJS.ProcessEnv, home: string): string {
  return env.PCC_HOME ?? path.join(home, ".portfolio-command-center");
}

/** Same environment the desktop gives the server, with HOME explicit for launchd. */
export function serviceEnv(env: NodeJS.ProcessEnv, home: string, shellPath: string): Record<string, string> {
  const out: Record<string, string> = { PORT: String(PORT), NODE_ENV: "production", PATH: shellPath, HOME: home };
  for (const key of PASSTHROUGH_ENV) {
    const value = env[key];
    if (value !== undefined && value !== "") out[key] = value;
  }
  return out;
}

const xml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function buildPlist(o: { label?: string; target: Target; env: Record<string, string>; logFile: string }): string {
  const args = [o.target.node, ...NODE_ARGS, o.target.entry].map((a) => `      <string>${xml(a)}</string>`).join("\n");
  const env = Object.entries(o.env).sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `      <key>${xml(k)}</key>\n      <string>${xml(v)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by \`npm run service -- install\` (DAVE ${o.target.mode} server). Remove with \`npm run service -- uninstall\`. -->
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${xml(o.label ?? LABEL)}</string>
    <key>ProgramArguments</key>
    <array>
${args}
    </array>
    <key>WorkingDirectory</key>
    <string>${xml(o.target.serverDir)}</string>
    <key>EnvironmentVariables</key>
    <dict>
${env}
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ThrottleInterval</key>
    <integer>10</integer>
    <key>ProcessType</key>
    <string>Interactive</string>
    <key>StandardOutPath</key>
    <string>${xml(o.logFile)}</string>
    <key>StandardErrorPath</key>
    <string>${xml(o.logFile)}</string>
  </dict>
</plist>
`;
}

/** paths.rs `login_shell_path`: interactive login shell PATH between sentinels, with a 5 s timeout. */
export function loginShellPath(env: NodeJS.ProcessEnv = process.env): string {
  const shell = env.SHELL?.startsWith("/") ? env.SHELL : "/bin/zsh";
  const r = spawnSync(shell, ["-ilc", `printf '%s%s%s' '${PATH_START}' "$PATH" '${PATH_END}'`], {
    encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"], env: { ...env, DISABLE_AUTO_UPDATE: "true" },
  });
  return parseSentinel(r.stdout ?? "") ?? FALLBACK_PATH;
}

export function parseSentinel(out: string): string | null {
  const s = out.lastIndexOf(PATH_START);
  if (s < 0) return null;
  const start = s + PATH_START.length;
  const end = out.indexOf(PATH_END, start);
  const value = end < 0 ? "" : out.slice(start, end).trim();
  return value || null;
}

export type RunResult = { code: number; stdout: string; stderr: string };
export type Deps = {
  home: string;
  uid: number;
  env: NodeJS.ProcessEnv;
  launchAgentsDir: string;
  launchctl: (args: string[]) => RunResult;
  health: (port: number) => Promise<{ ok: boolean; appHome?: string } | null>;
  shellPath: () => string;
  log: (line: string) => void;
  exists?: (p: string) => boolean;
};

export const plistPath = (d: Pick<Deps, "launchAgentsDir">): string => path.join(d.launchAgentsDir, `${LABEL}.plist`);
export const logFile = (d: Pick<Deps, "env" | "home">): string => path.join(appHome(d.env, d.home), "logs", "server.log");
const domain = (d: Deps): string => `gui/${d.uid}`;
const loaded = (d: Deps): RunResult => d.launchctl(["print", `${domain(d)}/${LABEL}`]);

/** Writes the plist (only when it changed) and (re)loads it. Safe to run again. */
export async function install(d: Deps, target: Target): Promise<number> {
  const problems = targetProblems(target, d.exists);
  if (problems.length) {
    for (const p of problems) d.log(`✗ ${p}`);
    d.log("Nothing installed.");
    return 1;
  }
  const file = plistPath(d);
  const log = logFile(d);
  const plist = buildPlist({ target, env: serviceEnv(d.env, d.home, d.shellPath()), logFile: log });
  const previous = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  const isLoaded = loaded(d).code === 0;
  if (previous === plist && isLoaded) {
    d.log(`✓ Already installed and loaded: ${file}`);
    return 0;
  }
  if (!isLoaded) {
    const other = await d.health(PORT);
    if (other?.ok) d.log(`! A DAVE server already answers on ${PORT} (probably the desktop window). The service takes over once it quits; the window then attaches to the service.`);
  }
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.mkdirSync(d.launchAgentsDir, { recursive: true });
  fs.writeFileSync(file, plist, { mode: 0o644 });
  if (isLoaded) d.launchctl(["bootout", `${domain(d)}/${LABEL}`]);
  const r = d.launchctl(["bootstrap", domain(d), file]);
  if (r.code !== 0) {
    d.log(`✗ launchctl bootstrap failed (${r.code}): ${(r.stderr || r.stdout).trim()}`);
    return 1;
  }
  d.log(`✓ Installed ${LABEL} (${target.mode}: ${target.entry})`);
  d.log(`  plist: ${file}`);
  d.log(`  log:   ${log}`);
  d.log(`  Check with: npm run service -- status`);
  return 0;
}

/** Stops the service and removes the plist. Safe to run again. */
export function uninstall(d: Deps): number {
  const file = plistPath(d);
  if (loaded(d).code === 0) d.launchctl(["bootout", `${domain(d)}/${LABEL}`]);
  if (fs.existsSync(file)) fs.rmSync(file);
  d.log(`✓ ${LABEL} is not installed (removed ${file} if it existed)`);
  return 0;
}

/** Plist, launchd state and GET /api/health. Exit 0 only when the service's server is healthy. */
export async function status(d: Deps): Promise<number> {
  const file = plistPath(d);
  const installed = fs.existsSync(file);
  d.log(`plist:   ${installed ? file : "not installed"}`);
  const p = loaded(d);
  if (p.code === 0) {
    const state = /^\s*state = (.+)$/m.exec(p.stdout)?.[1] ?? "unknown";
    const pid = /^\s*pid = (\d+)$/m.exec(p.stdout)?.[1];
    const exit = /^\s*last exit code = (.+)$/m.exec(p.stdout)?.[1];
    d.log(`launchd: ${state}${pid ? ` (pid ${pid})` : ""}${exit ? `, last exit ${exit}` : ""}`);
  } else {
    d.log("launchd: not loaded");
  }
  const expected = appHome(d.env, d.home);
  const h = await d.health(PORT);
  if (!h?.ok) {
    d.log(`health:  nothing healthy on http://127.0.0.1:${PORT}/api/health (log: ${logFile(d)})`);
    return 1;
  }
  const same = h.appHome === expected;
  d.log(`health:  ok on http://127.0.0.1:${PORT} (appHome ${h.appHome ?? "?"}${same ? "" : `, expected ${expected}`})`);
  if (p.code !== 0) d.log("         (served by another DAVE runtime, not this service)");
  return same && p.code === 0 ? 0 : 1;
}

async function fetchHealth(port: number): Promise<{ ok: boolean; appHome?: string } | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return null;
    const body = await res.json() as { ok?: unknown; appHome?: unknown };
    return { ok: body.ok === true, ...(typeof body.appHome === "string" ? { appHome: body.appHome } : {}) };
  } catch { return null; }
}

export function parseArgs(argv: string[], repoDefault: string): { command: string; target: Target } {
  const [command = "status", ...rest] = argv;
  let target = appTarget(DEFAULT_APP);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--app") {
      const v = rest[++i];
      if (!v) throw new Error("--app needs a path to DAVE.app");
      target = appTarget(path.resolve(v));
    } else if (a === "--repo") {
      const v = rest[i + 1];
      const dir = v && !v.startsWith("--") ? (i++, path.resolve(v)) : repoDefault;
      target = repoTarget(dir, process.execPath);
    } else {
      throw new Error(`Unknown option ${a}`);
    }
  }
  if (!["install", "uninstall", "status"].includes(command)) throw new Error(`Unknown command ${command}; use install, uninstall or status`);
  return { command, target };
}

async function main(): Promise<number> {
  if (process.platform !== "darwin") {
    console.error("The DAVE login service is macOS-only (launchd).");
    return 1;
  }
  const { command, target } = parseArgs(process.argv.slice(2), path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
  const home = os.homedir();
  const deps: Deps = {
    home,
    uid: process.getuid?.() ?? 0,
    env: process.env,
    launchAgentsDir: path.join(home, "Library/LaunchAgents"),
    launchctl: (args) => {
      const r = spawnSync("/bin/launchctl", args, { encoding: "utf8" });
      return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    },
    health: fetchHealth,
    shellPath: () => loginShellPath(),
    log: (line) => console.log(line),
  };
  if (command === "install") return install(deps, target);
  if (command === "uninstall") return uninstall(deps);
  return status(deps);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().then((code) => { process.exitCode = code; }, (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
