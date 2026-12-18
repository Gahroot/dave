# Proposals, Play evidence and the retired Agent desk

Standing rule (shared with Pew and EZ Coder): **DAVE knows what needs to happen. Pew knows what the operator
authorized. EZ Coder Play coordinates how it happens.** DAVE never calls Pew or Play and never starts work.

## Objective proposals (`dave.objective-proposal/v1`)

`GET /api/intel/proposals` → `{schema: "dave.objective-proposal-list/v1", generatedAt, proposals}` and
`GET /api/intel/proposals/:objectiveId` → one proposal (404 when unknown). Read-only, behind the same loopback
origin/CSRF guard as every `/api/intel` route (`src/intel/proposals.ts`, `src/server/proposal-routes.ts`).

- Target `path` is the shared project key: the absolute realpath as the file system spells it
  (`fs.realpathSync.native`). DAVE's internal `canonical_path` is lower-cased on macOS and is not used on the wire.
- `proposalId` is DAVE's 16-hex objective id. `revision` is the first 16 hex of sha256 over the canonical JSON of
  `{title, outcome, definitionOfDone, acceptanceCriteria, targets, constraints, humanOnly, context}`; any change is a
  new revision. `idempotencyKey = "dave:<proposalId>:<revision>"`.
- `targets` use the shared project key: the absolute canonical path. The objective's project is `primary`; other
  visible projects named (by name or folder name, whole word) in the objective's items, commitment or definition of
  done are `related`, so one proposal can span several repositories.
- `executable` is false, with `nonExecutableReason`, for tentative ideas (`tentative`), human-only steps
  (`human_only`), blocked work (`blocked`), done/dropped items (`closed`) and work without a known path (`no_target`).
  Definition-of-done lines only a person can satisfy go to `humanOnly`, never into `acceptanceCriteria`.
- Privacy: titles, outcomes, criteria and `context` pass `sanitize()`: `redactSecrets`, links and e-mail addresses
  removed, any known verbatim meeting quote (or any 8-word run of one) cut out, length clipped. `sourceRefs` carry
  kind/id/label/observedAt only, never quote text. Transcripts are never read. The objective brief
  (`/api/intel/objectives/:id/brief`) no longer includes "Context from the client" quotes either; DAVE's own screens
  still show quotes beside their provenance.
- `constraints` are always no deploy / merge / push / dependency changes / external comms / credential changes.
- `POST /api/intel/next/:id/act` still refuses `hand_to_ezcoder` with 409.

## Play evidence intake (read-only)

The work watcher (server entry only, never in tests) also reads, through `readOnlyFs`:

- `~/.ezcoder/play/evidence/<objectiveId>.json` (`play.evidence/v1`, ≤ 1 MB, ≤ 200 files), parsed strictly and
  sanitized (`src/work/play-evidence.ts`). Linked by `source.proposalId` to the DAVE objective and its target items.
  Only terminal states record a work event (`completed`/`verified` → completed, `failed`, `cancelled`/`interrupted`
  → aborted); running work is only shown.
- Play coder sessions under `~/.ezcoder/play/sessions/` (same JSONL format as EZ Coder sessions, own cursor), linked
  by the `DAVE-Objective:` / `DAVE-Items:` markers in the job prompt.

Effects are bounded: linked plan items move at most to `implementation_observed` (a locked, owner-confirmed item gets
a pending proposal with exactly that patch instead). Our own commitments move only on explicitly linked work, never on
a title match. The meeting promise behind a completed/verified Play objective gets a **Looks done?** suggestion; a
"Not yet" is remembered per evidence state. Nothing closes a promise automatically, including operator verification in
Play. `GET /api/intel/work/play` serves the parsed evidence to the Work page (objective state, jobs, branches, commits,
criteria claims, observed vs claimed checks, blockers, risks).

## Review delivery / close promise

When Play evidence shows a completed or verified objective behind an open firm promise, `/api/intel/next` offers a
`verify` action titled "Review delivery: …". Its primary step is `copy` (the review checklist); closing the promise is
the separate secondary step `mark_promise_done`, which only runs when the owner (or Pew, after a spoken yes and its
confirm token) posts it to `POST /api/intel/next/:id/act`. Completion is labelled a claim; verified work still needs the
owner's close in DAVE.

## Meeting routes Pew calls

Base `http://127.0.0.1:4317` (the desktop window or the login service, `service.md`). Every request sends
`Host: 127.0.0.1:4317` and the exact `Origin: http://127.0.0.1:4317`, GETs included (a non-browser client has no Fetch
Metadata, so a GET without Origin is 403). POSTs also send `x-dave-csrf` from `GET /api/security/csrf` (`{ token }`,
per server run: refetch after a restart or a 403) and `Content-Type: application/json` with a JSON object body. Unknown
body keys are 400. Errors are `{ error }` with 400 (bad input), 403 (guard), 404 (unknown item), 409 (state).
Add `?caller=pew` to the item routes: items then omit `quote` and `statusNote` (both can hold verbatim meeting words),
so nothing Pew reads or speaks quotes a meeting. Other `caller` values are 400. Covered by
`test/pew-meeting-routes.test.ts`.

- `GET /api/meetings/items?caller=pew` → `{ promises: Item[], asks: Item[] }`. Promises: `kind: "commitment"`, status
  `open|looks_done`; asks: `pain_point|suggestion`, status `open|planned|looks_done`; at most 500 each. `Item`:
  `id` (`mi-` + 24 hex), `recordingId`, `kind`, `text` (DAVE's wording), `speaker`, `speakerRole`, `projectId`,
  `projectName`, `dueDate`, `duePhrase`, `deliverable`, `feature`, `status`, `suggestedStatus` (`done|dropped|null`,
  set while `looks_done`), `statusSource`, `statusChangedAt`, `strength` (`firm|tentative`), `strengthSource`,
  `meetingTitle`, `meetingAt`, `meetingUrl`, `createdAt`, `updatedAt` (plus UI fields such as `atSeconds`, `edited`).
- `POST /api/meetings/items/:id/status?caller=pew` `{ "action": "done"|"dropped"|"open"|"confirm"|"not_yet" }` → the
  updated `Item`. `confirm`/`not_yet` answer a "Looks done?" suggestion (409 if the item is not `looks_done`);
  `not_yet` reopens it and remembers the rejected evidence. Every change is recorded as the owner's (`statusSource:
  "user"`). This is the only way a promise closes: sync, analysis, follow-up checks, work and Play evidence only ever
  set `looks_done`. Pew posts `done`/`confirm` only after the operator's explicit yes.
- `POST /api/meetings/items/:id/strength?caller=pew` `{ "strength": "firm"|"tentative" }` → the updated `Item`
  (`strengthSource: "user"`, kept by re-analysis). Demoting withdraws only an inferred, unlocked plan item.
- `POST /api/meetings/sync` `{}` → 202 with the meetings state (`{ key, settings, sync, runs, analysis }`; never the
  Fathom key or a transcript) and returns at once; poll `GET /api/meetings/status` until `sync.running` is false.
  409 when no working Fathom key or Fathom email is saved. Analysis still follows the consent rules above.

## Agent desk retired

DAVE no longer runs agents. Removed: the runtime (`src/agents/{service,acp,process,workspace,runtime-lock}.ts`,
`supervisor.mjs`), `POST /api/agents/settings`, `POST /api/agents/runs`, `POST /api/agents/runs/:id/actions`,
`GET /api/agents/delivery/…`, the meeting-idea link route, the create/settings/action UI and phone screens, and the
"Run in DAVE" delivery method. Kept read-only: tables from migration 009, `GET /api/agents` (`retired: true`),
`GET /api/agents/runs/:id`, `GET /api/agents/runs/:id/evidence/:packetId`, the history view on the Work page and the
phone. The phone gateway refuses any non-GET to `/api/agents`. At startup, runs left `queued`, `starting`, `running`,
`waiting` or `checking` become `stopped` with a retirement reason and one event, and execution settings are switched
off; repeating it changes nothing (no schema change). Workspaces on disk are left untouched.

## Cross-repo e2e fixture

`scripts/e2e-fixture-server.ts` boots DAVE's real server (`buildServer`) for the DAVE → Pew → EZ Coder Play end-to-end
check, isolated from the real DAVE:

```sh
DAVE_FIXTURE_ROOT=/tmp/e2e/dave \
DAVE_FIXTURE_REPOS=/tmp/e2e/repos/storefront:/tmp/e2e/repos/billing \
DAVE_FIXTURE_PORT=4391 \
node --experimental-strip-types scripts/e2e-fixture-server.ts
# → DAVE_FIXTURE_READY http://127.0.0.1:4391
```

- `DAVE_FIXTURE_ROOT`: created if missing; a non-empty folder must carry `.dave-e2e-fixture`. The script re-runs
  itself with `HOME=<root>/home` and `PCC_HOME=<root>/app`, so no real DAVE state, Keychain item or discovery source
  is touched. Re-running on the same root reuses its database (seeding is idempotent).
- `DAVE_FIXTURE_REPOS`: exactly two existing git repositories joined by `:`; folder names of at least 4 characters.
  They are linked through `<home>/.ezcoder/boss/links.json`, the only discovery source in the fixture home.
- `DAVE_FIXTURE_PORT`: loopback port; `0`/unset picks a free one; 4317 and 4318 are refused.
  `DAVE_FIXTURE_WATCH=1` also starts the work watcher (60 s), so Play evidence under
  `<home>/.ezcoder/play/evidence/` is picked up; point EZ Coder Play's HOME at the same `<root>/home` for that.
- Fakes: Fathom has no key (nothing syncs; its fetch would return an empty account), the meeting model returns an
  empty analysis, OpenAI/voice fetches throw. The synthetic meeting's items are stored as analysis would store them
  (the extraction model is not run): a firm commitment naming both repos, a tentative idea and a human-only step
  (schedule a client walkthrough). The script accepts the "Confirm commitment" decisions like the owner would.
- Result: `GET /api/intel/proposals` has exactly one executable proposal (primary = first repo, related = second) and
  non-executable `tentative` and `human_only` ones. Use the printed origin as the `Origin` header and get CSRF from
  `GET /api/security/csrf` for any confirm-gated POST, exactly like Pew. Stop with SIGINT/SIGTERM.

## Tests

`test/proposals.test.ts`, `test/play-evidence.test.ts`, `test/agent-retirement.test.ts`,
`test/e2e-fixture-server.test.ts`, `test/no-execution-through-play.test.ts` (src never references the Play HTTP API, its token, `service.json`,
`operators.json` or the engine lock) and `test/no-execution-through-pew.test.ts`.

## Commitment polling

See [DAVE → PEW attention](intel-attention.md) for focus and briefing snapshots, deadline and decision precedence,
recheck and deduplication rules, and the DAVE-only phone evidence path.
