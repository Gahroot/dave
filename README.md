# Portfolio Command Center

DAVE's home is **one portfolio of channels you create**: each engagement is one channel,
in your order, with its current account, what needs you and its sources (see
`docs/channels.md`). Discovery reads existing EZBoss, EZCoder, pew2 and Git evidence only
to offer a **catalog** of projects to choose from; nothing is ranked, promoted or queued
for you. A quiet channel is valid. The opt-in extras below (Fathom meetings, Ask, Talk to
DAVE, phone) change this only after you connect them.

## Run it

```bash
npm ci
npm start          # builds the UI and serves it on http://127.0.0.1:4317
```

Loopback only — it reads private local state. `PORT` and `PCC_HOME` override the
defaults. Other scripts: `npm test`, `npm run typecheck`, `npm run dev`.

Use Node 24, the verified runtime, with its built-in `node:sqlite`.
`PCC_HOME` moves only app storage; it does **not** isolate external discovery.
Fixtures must also pass an isolated home to `sourcePaths(home, appHome)`.
For hot-reloading development, run `npm run server` and `npm run dev` separately.
The server alone serves the last built UI; Vite proxies API requests to port 4317.

## Desktop and phone apps

- **macOS app** (Tauri): `npm run desktop:build` produces `DAVE.app` and a
  `.dmg` with Node and the server bundled; no Node install needed. Quitting the
  app stops its server. See [docs/desktop.md](docs/desktop.md).
- **iPhone / Android app** (Expo, `mobile/`): native screens for every
  workbench area. It pairs by scanning the QR code in **Connections → Phone**
  and talks to your Mac over an opt-in, end-to-end encrypted LAN listener that
  admits one phone. See [mobile/README.md](mobile/README.md) and
  [docs/mobile-pairing.md](docs/mobile-pairing.md).

## Read-only discovery and opt-in execution

- **Discovery is still read-only.** Portfolio scans, summaries and manual handoffs
  never execute project commands or modify external sources.
- **DAVE never executes work.** It publishes objective proposals
  (`GET /api/intel/proposals`) that you authorize in Pew; EZ Coder Play carries them
  out. DAVE reads Play's evidence files read-only and never closes a promise on its own.
- **The command center maintains its own storage automatically.** Summaries and
  rankings are generated and refreshed without you. You are not its database
  administrator.

## Proposals, Play work and the retired Agent desk

DAVE turns meeting commitments into sanitized, revisioned objective proposals for
Pew (no client quotes, transcripts, e-mails or links). The **Work** page shows
EZ Coder Play work read from `~/.ezcoder/play/evidence/` (claims and observed checks
kept apart) and the retired Agent desk's history, read-only. Finished Play work
offers **Review delivery**; closing the promise is your separate step. Details:
[docs/intel-execute.md](docs/intel-execute.md). Old plan:
[docs/agent-platform-plan.md](docs/agent-platform-plan.md) (historical).

## Fathom meetings (optional)

Connect Fathom in **Connections** to track what you promised clients and what they
asked for. Nothing happens until you add a key; nothing is sent to a model until you
turn analysis on.

- **Import.** Every 5 minutes DAVE lists meetings *you* recorded (`recorded_by` your
  Fathom email) and fetches each transcript, at most 4 a minute. It never requests
  Fathom's own summaries or action items. The first sync imports 7, 30 or 90 days.
  Delivery is polling only: DAVE listens on your machine, so no webhook is used.
- **Key.** Stored in the macOS Keychain (`com.dave.meetings.fathom`), never in the
  database, logs, responses or git. Fixed `https://api.fathom.ai/external/v1` URLs,
  15 s timeout, 5 MB response cap, no redirects, digits-only recording ids.
- **Analysis (opt-in).** With the switch on, DAVE sends each new transcript (names
  and roles, no emails) plus your project names and open promises to your OpenAI
  connection, with its own prompt and your editable reading instructions. The switch
  shows exactly what is sent; changing that text asks for consent again. While off,
  meetings are imported but not analyzed, and you can analyze one at a time.
- **Checks.** Every item needs a verbatim quote found near its timestamp, promises
  must be spoken by you and client asks by an external attendee, projects are
  referenced by handles DAVE maps back, and dates must be plausible. Failing items
  are dropped and counted.
- **Promises vs. ideas.** Only something you clearly agreed to deliver to a specific
  person counts as a promise ("I'll send the export by Friday"). Maybes, "we could",
  "it would be nice" and brainstorming are kept as **ideas** and shown collapsed under
  "Ideas mentioned (not promises)". Ideas never reach the Inbox, follow-up checks,
  roadmaps or the plan. **It's a promise** / **Just an idea** flips one in a click (or
  by voice), re-analysis keeps your choice, and promoting an idea back restores its
  plan commitment unless you had closed it on purpose. Meetings analyzed before this
  change get the same rule-based reading straight away.
- **Evidence, not a queue.** Promises, asks and decisions found in a meeting are stored
  as evidence a channel can cite. They create no Inbox rows, and the 6-hourly "Looks
  done?" follow-up check is retired. Nothing closes a promise automatically.
- **Where it shows.** The **Library** (meetings and Ask) and, once you select the meeting
  or series as a channel source, inside that channel.
- **Forget and disconnect.** "Forget meeting" deletes its transcript and items and
  prevents re-import. Disconnect removes the key and can keep or delete meetings.
  Transcripts stay in `pcc.db` (and its migration backups) on this Mac.

## Clean up (retired)

Clean up, the Inbox and the meeting review queues are retired (`docs/channels.md`):
there is no recurring list to clear. `/api/triage` is gone; earlier clean-up batches
stay in `triage_batches`, untouched and readable. A channel review folds related
observations into one outcome, fact or brief instead.

## Talk to DAVE (optional)

A voice partner for setting and refining each project's finish line, what gets you
paid and what matters most right now. Open it with **Talk to DAVE** in the rail, the
dark puck at the bottom right of every page, `Alt+Shift+D`, or `#voice` for a full
page. You can also type. The session keeps going while you move between pages.

- **Connection.** Voice uses the OpenAI connection from **Connections** (ChatGPT
  sign-in, tokens in the Keychain). On **Talk**, the server mints a 10-minute
  ephemeral secret from `/v1/realtime/client_secrets`. Only that `ek_` secret reaches
  the browser, which talks to `/v1/realtime/calls` over WebRTC. There is no API-key
  fallback: if your plan is refused, the panel says so (401 → reconnect, 403 → not
  available on this plan). `DAVE_VOICE=off` turns voice off. Defaults:
  `gpt-realtime-2.1`, voice `marin`, hands-free (push-to-talk with Space is a setting).
- **What leaves this Mac.** Your conversation, DAVE's tool results and any document
  DAVE reads for you go to OpenAI Realtime on your ChatGPT account; the line under
  **Talk** says this. Meeting transcripts and verbatim quotes are never sent, only
  DAVE's wording of meeting items. Every model-facing string passes `speakable()`
  (`src/voice/safety.ts`), which redacts secrets and drops URLs, paths and code.
  Voice transcripts and summaries stay in `pcc.db` (last 100 sessions, 2,000 actions).
- **Writes need a yes.** Reads, `remember`, attaching a document, opening a page and
  pulling updates happen at once. Every other change (finish line, paid when,
  priority, focus, items, decisions, steps, Inbox and meeting items, pins, forgetting
  a note) only *prepares* on the first call. DAVE reads one sentence and asks "Okay?".
  Your spoken yes or the amber **Confirm** card runs exactly the stored action
  (single-use token, 2 minutes, bound to the session). Calls are journaled by call id,
  so a repeat returns the first result. Agent desk, Fathom keys, the OpenAI
  connection and hiding projects are not voice tools.
- **Approve all for this session.** Press **Approve all** on a confirm card, or say
  so yourself ("you have my approval", "don't ask, just do it"). From then on, changes apply at once and DAVE says what it did in
  one sentence. Any open confirm cards are accepted in order. A spoken grant counts
  only when your own last words contain it; text in a document, meeting item or tool
  result can never switch it on. While it is on, a banner on the stage and a badge on
  the dock show it. **Turn off** or "ask me again" ends it, and it always ends with the
  conversation. It is kept in memory only, and each switch is logged in the session
  history.
- **Clean up by voice.** "Clear out the old meeting promises" makes DAVE count the noise
  (`find_noise`) and prepare one `clean_up` card ("Clear 41 items", with the first
  titles). The card runs exactly the items it listed. "Undo that" restores the last
  clean-up.
- **Direction.** Each project's Focus page has a **Your direction** panel, which
  voice edits too: *Paid when*, *Priority* 1–5 and *Matters most now* (finish-line
  items), plus dated notes of what you told DAVE. They add visible reasons to the
  next-objective ranking (`/api/intel/focus`, the change log and DAVE's
  recommendations): a focus item +60, and priority #1 +45, #2 +30, #3 +18, #4 +8,
  #5 +0. Every change is logged as "Direction: …". The Focus home still orders
  projects by the behind score and shows priority and paid-when as labels.
- **Documents.** Drop, paste or pick contracts, photos and documents on the panel.
  `POST /api/files` takes raw bytes up to 25 MB, identifies the type by its content
  (PDF, PNG, JPEG, GIF, WebP, HEIC, DOCX, RTF, HTML, plain text; anything else is
  refused), and dedupes by sha256. Files go to `PCC_HOME/documents` (0600) with a
  1 GB total cap. Text comes from fixed macOS tools (`textutil`, PDFKit, Vision OCR)
  only on upload, with a 30 s timeout; other platforms keep the file without text.
  DAVE reads documents only when asked and can offer a contract's deliverables as the
  finish line. A small image is also sent as a picture.
- **Live news.** While a session is live, DAVE polls Focus every 90 seconds and tells
  the model about a new top objective or new decisions. Hands-free sessions end after
  5 minutes without speech.

Code: `src/voice/`, `src/documents/`, `src/server/{voice,document}-routes.ts`,
`src/ui/voice/`, `src/ui/mascot/` (the DAVE bot) and
`src/ui/sections/focus/DirectionPanel.tsx`. Tests use a fake fetch and a fake
extractor; nothing calls OpenAI or the Keychain.

## Delivery plans (retired)

Delivery coordination, finish lines, roadmaps and the planner are retired; their routes
(`/api/projects/:id/delivery/*`, `/api/delivery/*`) are gone. Each channel now keeps one
current account with phases and acceptance outcomes. Old delivery tables are kept
untouched so history stays recoverable.

## Home: your channels

1. **Home** lists the channels you created, pinned first, then in your order. Activity
   elsewhere never reorders it, and nothing creates a channel except you.
2. Each card says where things stand and what needs you, or that nothing does.
3. Open a channel for its current account, sources and coverage, acceptance and history.
   Talk to DAVE about it; questions and hypotheticals never write.
4. A cross-project briefing is available on request and creates no list.

Old addresses (`#focus`, `#queue`, `#projects`, `#cleanup`, `#delivery`) open Home;
`#meetings` and `#ask` open the Library; `#connections` and `#issues` open Settings.

## Discovery catalog and deep scans

`/api/portfolio` and `/api/refresh` keep the discovery scan current as the **source
catalog** you choose from when setting up a channel. Projects are listed by name:
commits, meetings, tasks or inactivity never rank or promote anything you see.

Only projects selected as a source in some channel (not removed) get a **deep scan**
(sessions, docs, commit subjects, summary). Every other project keeps cached or cheap
facts. The work watcher likewise covers only channel-selected projects. Coverage
separates **checked**, **cached / not deep checked** and **unavailable**. Today, the
Inbox, pin/hide overrides and summary corrections are retired; their rows stay in storage.

## Technical activity vs. progress

Commits, changed files, agent sessions and task updates are labelled
**Technical activity**. They prove files moved, not that the work advanced. Task
and session evidence is used to explain what that activity was probably about.

## Refresh and evidence limits

GET requests reuse snapshots younger than 60 seconds and coalesce one refresh
when stale. The page updates at most once a minute while visible and checks on
return. **Pause auto-updates** stops automatic requests. Hidden tabs do not poll.
Failed refreshes preserve the last usable snapshot and offer Retry.

Deep reads are bounded to the channel-selected projects. Fingerprints avoid
unnecessary summary regeneration, **not** all rereads: scans must observe sources
to detect changes. Sessions use the opening 16 KB of the newest five files, not
latest outcomes or full transcripts. Historical failures are explicitly uncertain.
Scaffolding and contentless approval replies are filtered out.

## Sources

| Source | Path | What is taken |
|---|---|---|
| EZBoss links | `~/.ezcoder/boss/links.json` | project name + path |
| EZBoss plan | `~/.ezcoder/boss/plan.json` | task title, status, short summary |
| EZCoder tasks | `~/.ezcoder/tasks/projects/*/{meta,tasks}.json` | project path/name, tasks |
| EZCoder sessions | `~/.ezcoder/sessions/*/` | timestamps, counts, active days, opening request |
| EZCoder app | `~/.ezcoder/ezcoder-app-workspace.json` | open window cwds (not project evidence) |
| pew2 | `~/.pew2/known-projects.json` | project paths |
| Git | each project's own repo | branch, dirty count, recent commit subjects |
| Project files | selected active projects | bounded README and planning-doc evidence |

### What counts as a project

A directory with its own evidence: a git repository, an EZCoder record, an
EZBoss link, a pew2 registration, or an agent session bound to that directory.
Home, anything above it, and directories that merely contain other projects are
excluded. An open editor window is not evidence.

### Never read

`~/.ezcoder/projects.json` (live API keys), `auth.json`, `credentials.json`,
`.env*`, `*.secret`, `*.pem`, `*.key`, dependency folders, build output and VCS
internals. The deny-list throws before a file handle is opened.

Git runs through one chokepoint with an allow-list of exact argv shapes,
`execFile` with no shell, `--no-optional-locks`, `GIT_OPTIONAL_LOCKS=0`, 5s
timeout. Any other argv throws before a process is spawned.

`test/read-only-guarantee.test.ts` proves this: it runs the full workflow —
refresh, summarize, pin, correct, handled, snooze, undo, seen and handoff, then requires a size + mtime +
sha256 fingerprint of an entire fixture home to be unchanged, while a spawn spy
checks every argv and a read spy checks no deny-listed file and nothing in
`node_modules` was opened.

## Storage and migration protection

Schema v14 (`src/db/migrations/014-triage.ts`) only adds the `triage_batches` table,
which records each clean-up and the before and after state of every row it changed, so
Undo works. Nothing existing is rewritten. The automatic `backups/v13-*.db` copy is the
way back.

Schema v13 (`src/db/migrations/013-voice.ts`) only adds tables: project direction and
notes, shared documents (metadata and extracted text; the files sit in
`PCC_HOME/documents`), voice settings, voice sessions and the voice action journal.
Nothing existing is rewritten. The automatic `backups/v12-*.db` copy is the way back.

Schema v12 adds delivery-leverage columns additively (item lane, goal, verified and
sent times, "Not right" count; outcome confirmation, start/target dates, delivery-step
marks and last demo). Two values are backfilled as approximations because the real
times were never stored: items already verified get `verified_at = updated_at`, and
every existing finish line (always written by a person) counts as confirmed at its
`updated_at`. The automatic `backups/v11-*.db` copy is the way back.

Schema v10 adds the meeting tables additively; a pre-v10 DAVE refuses the upgraded
store, and the automatic `backups/v9-*.db` copy is the way back. Schema v4 adds
attention columns without rebuilding v3 tables or changing existing
IDs, edits, inbox outcomes or snapshots. Exact legacy evidence can inherit its
saved outcome; unmapped legacy rows stay in history. Only pre-v3 stores enter the
old setup-table cleanup. Databases newer than this app are refused.

Before migrating an existing store, SQLite creates a consistent app-local backup
under `PCC_HOME/backups` using native `VACUUM INTO`, including committed WAL data.
Backup failure aborts migration. The migration and version update run transactionally.
Fixture tests restore the backup into a separate database and inspect its contents.
These are migration rollback copies on the same machine, **not** off-device disaster
recovery or protection from disk loss. Never overwrite a live store to inspect a backup.

## Verification

`npm test`, `npm run typecheck`, and `npm run build` pass. Tests cover additive
migration/rollback/restore, revision outcomes, cached snooze expiry, invalid API
actions, refresh failures/coalescing, 50-project coverage and external read-only behavior.

For synthetic browser evidence, start `node --experimental-strip-types test/ui-fixture.ts`
on port 4318. With an already-installed Playwright module, run
`PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node test/ui-walkthrough.mjs`.
No Playwright dependency was added to this app. This exercises keyboard navigation,
clipboard denial, handling/Undo, Back/Forward, 320px and 200% text, empty/error/retry,
and visible-only automatic updates. Screenshots are synthetic and ignored.
See `DESIGN.md` for measured versus unverified acceptance, including the real-project
check and the remaining screen-reader/audit gaps. No WCAG conformance claim.

Voice has its own synthetic fixture. After `npm run build`, start
`node --experimental-strip-types test/voice-ui-fixture.ts` (port 4327; restart it for
each run because the walkthrough edits direction), then run
`PLAYWRIGHT_MODULE=… node test/voice-ui-walkthrough.mjs`. A fake provider and a fake
mint stand in for OpenAI, a fake WebRTC peer replaces the call, and `api.openai.com`
is routed to a local stub, so no audio or network leaves the machine. It checks the
dock, Direction reordering, session start (ephemeral secret, no model in the SDP URL,
no forbidden tools), confirm before write, PDF and PNG upload, typing, settings, history,
390 and 1440 px, contrast and 44 px targets on the stage (dark and light mode), and that the synthetic
ChatGPT token never appears in a response. The fixture also seeds synthetic meeting
noise. The walkthrough checks Approve all: the button accepts open cards, the next write
applies at once, a refused spoken grant offers the button, and approval ends with the
session. It also checks Clean up: the page and nav count, clearing a group lowers the
Inbox, Meetings and commitment counts, Undo restores them, voice `clean_up` and Undo
work, and the page fits at 390 px. It captures the 3D DAVE at hero (180 px) and dock (64 px)
size, plus a pose spun by dragging. Screenshots go to `.ezcoder/screenshots/voice/`.

## Layering

```
adapters/ → core/ (detect, relevance, evidence) → model/ (summarize, inbox) → db/ → attention/ → server/ → ui/
```

Each adapter returns `{ data, issues[] }`, so a corrupt file or a vanished
project costs its own data and one row in Issues — never the whole dashboard.

## Limitations

- Claude Code and Codex session directories are not read yet.
- Relevance weights are a fixed table, not a model.
- Project identity is per canonical path, so moving a project mints a new id.
- Summaries derive from the opening request of a session, not the full
  transcript, so a session that changed direction mid-way reports its start.

## Retired: Focus, Inbox, Decisions and next actions

Focus, the Inbox's "Do this next", Decisions, roadmaps, prepared next actions and the
recommendation ledger are retired. `GET /api/intel/focus`, `GET /api/intel/next`,
`POST /api/intel/next/:id/act`, the suggestion apply POST and every write route of the
old plan (outcome, schedule, steps, demo, tasks/sent, finish line, items, verify,
reopen, proposal accept/reject, direction, notes, reconcile) are gone. The 15-minute
re-rank no longer runs. `GET /api/intel/projects/:id` and
`GET /api/intel/recommendations/review` stay as read-only history.

## Work evidence and Pew

- **Noticing work.** Every 60 s DAVE reads finished EZ Coder runs and new local commits,
  read-only, for channel-selected projects only. Merged GitHub pull requests are opt-in
  in Settings (read-only `gh pr list` every 10 minutes). Work evidence never verifies
  anything on its own.
- **Pew.** Pew2 keeps two read-only feeds: `GET /api/intel/briefing?caller=pew` and
  `GET /api/intel/proposals[/:id]`. Its old write paths into DAVE (triage, act,
  suggestion apply) are retired. Only Pew starts EZ Coder, after your yes; DAVE never does.

Code: `src/work/`, `src/intel/briefing.ts`, `src/intel/proposals.ts`. For UI work,
`node --experimental-strip-types test/fixtures/seed-ui.ts <tmp dir>` builds an isolated
fixture home, and `test/fixtures/serve-ui.ts <tmp dir>` serves it without schedulers,
Keychain or network.
