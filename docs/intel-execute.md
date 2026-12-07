# Proposals, Play evidence and the retired Agent desk

Standing rule (shared with Pew and EZ Coder): **DAVE knows what needs to happen. Pew knows what the operator
authorized. EZ Coder Play coordinates how it happens.** DAVE never calls Pew or Play and never starts work.

## Objective proposals (`dave.objective-proposal/v1`)

`GET /api/intel/proposals` → `{schema: "dave.objective-proposal-list/v1", generatedAt, proposals}` and
`GET /api/intel/proposals/:objectiveId` → one proposal (404 when unknown). Read-only, behind the same loopback
origin/CSRF guard as every `/api/intel` route (`src/intel/proposals.ts`, `src/server/proposal-routes.ts`).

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

## Agent desk retired

DAVE no longer runs agents. Removed: the runtime (`src/agents/{service,acp,process,workspace,runtime-lock}.ts`,
`supervisor.mjs`), `POST /api/agents/settings`, `POST /api/agents/runs`, `POST /api/agents/runs/:id/actions`,
`GET /api/agents/delivery/…`, the meeting-idea link route, the create/settings/action UI and phone screens, and the
"Run in DAVE" delivery method. Kept read-only: tables from migration 009, `GET /api/agents` (`retired: true`),
`GET /api/agents/runs/:id`, `GET /api/agents/runs/:id/evidence/:packetId`, the history view on the Work page and the
phone. The phone gateway refuses any non-GET to `/api/agents`. At startup, runs left `queued`, `starting`, `running`,
`waiting` or `checking` become `stopped` with a retirement reason and one event, and execution settings are switched
off; repeating it changes nothing (no schema change). Workspaces on disk are left untouched.

## Tests

`test/proposals.test.ts`, `test/play-evidence.test.ts`, `test/agent-retirement.test.ts`,
`test/no-execution-through-play.test.ts` (src never references the Play HTTP API, its token, `service.json`,
`operators.json` or the engine lock) and `test/no-execution-through-pew.test.ts`.
