# Headless DAVE: the login service (macOS)

Pew (phone/voice) and the phone gateway read DAVE at `http://127.0.0.1:4317`.
Without the desktop window open, nothing answers there. The login service runs
the same server as the desktop app as a per-user launchd agent, so DAVE is up
from login onwards, with or without the window.

```bash
npm run service -- install            # installed app: /Applications/DAVE.app
npm run service -- install --app /path/to/DAVE.app
npm run service -- install --repo     # development: this checkout + the current node
npm run service -- status             # plist, launchd state, GET /api/health
npm run service -- uninstall
```

`scripts/service.ts` writes `~/Library/LaunchAgents/com.dave.portfolio-command-center.server.plist`
and loads it with `launchctl bootstrap gui/<uid>`:

- Command: `Contents/MacOS/node --experimental-strip-types Contents/Resources/server/src/server/index.ts`,
  working directory `Contents/Resources/server`: the same as the desktop
  supervisor (`src-tauri/src/server.rs`). `test/service.test.ts` checks this
  parity against the Rust sources.
- Environment: `PORT=4317`, `NODE_ENV=production`, `HOME`, a `PATH` taken from
  your login shell at install time (fallback
  `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`), and
  `PCC_HOME`, `PCC_MOBILE_PORT`, `DAVE_AGENT_COMMAND` if set in the installing
  shell. Re-run `install` after changing any of them.
- `RunAtLoad` and `KeepAlive` (restart at most every 10 s). Output goes to
  `<app home>/logs/server.log` (`~/.portfolio-command-center/logs/server.log`,
  or under `PCC_HOME`).

`install` refuses (and writes nothing) when the bundle has no Node runtime,
server entry or `node_modules`. It is idempotent: an unchanged, loaded service
is left alone; a changed plist is reloaded. `status` exits 0 only when the
service is loaded and `/api/health` answers with the expected app home.
`uninstall` stops the service and removes the plist; running it twice is fine.

`--repo` runs `src/server/index.ts` from the checkout with the Node that ran the
command (Node 24; re-install after switching Node versions). The server serves
the built `dist/`, so run `npm run build` first. Keychain items created by the
app's bundled Node may ask once for access from a different Node binary.

## With the desktop app

The desktop window attaches to a healthy server already listening on 4317 with
the same app home (the service) instead of starting a second one, and never
stops it on quit. If the window started its own server first, the service
keeps retrying every 10 s and takes over port 4317 once the window quits.
After updating DAVE.app, run `launchctl kickstart -k gui/$(id -u)/com.dave.portfolio-command-center.server`
(or `install` again) so the service runs the new copy.

The service only runs the existing loopback server behind its request guard;
it adds no routes and starts no work. Phone access, Fathom polling and the work
watcher behave exactly as with the window open.
