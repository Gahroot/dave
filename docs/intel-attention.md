# DAVE → PEW: commitment attention

Poll guarded `GET /api/intel/focus` with the [usual loopback origin](intel-execute.md#meeting-routes-pew-calls).
`GET /api/intel/briefing` includes the same two current-state fields. Neither `since`, caller cursors, action
skips nor the top queue filter them. Only a named briefing advances the existing caller cursor. No scheduler,
notification, inference, external read, launch, delivery or status write is part of this calculation.

```json
{"attention":[{"id":"83f05cb3fc3ca886","projectId":"p1","projectName":"Store","kind":"due_soon","dueAt":"2026-10-16T23:59:59.999Z","nextCheckAt":"2026-10-14T00:00:00.000Z"}]}
```

- `attention` is **active only**. One row per obligation, first matching kind: `overdue`, `due_soon`,
  `decision`, `follow_up`. A deadline can mask a simultaneous decision; inspect `attentionPlan` by id.
  Sort order across rows: overdue, decision, due soon, follow-up; then earliest due (missing last),
  earliest check, opaque id. Empty means no alert; a failed read does **not** mean resolved.
- `attentionPlan` includes the quiet watches too, sorted by `nextCheckAt`, then id. Fields: `id`, `projectId`,
  `owner` (`me|client|third_party|unknown`), `evidence` (DAVE evidence state), `nextCheckAt`, optional `dueAt`
  and `reviewBy`, `reasons[]`, `decisions[]`. No titles, source ids, snippets, URLs, paths or quotes in either
  projection. **Do not forward the whole focus/briefing envelope**: existing fields include private material.
- These are snapshots, not a stream or authorization. The 16-hex id hashes the project and plan identity,
  not time, kind, status or due date. Replace old checks on each successful poll. Deduplicate unchanged rows
  across calls/restarts; compare kind, due/check instants and decision/evidence codes to catch changes even
  when id stays fixed. Retire missing alerts. `nextCheckAt` is when a check becomes useful, **not** a new
  reminder every poll; it can remain in the past. Don't spin or page again just because it's past. PEW owns
  notification history, local-time delivery and quiet hours. Only an explicit owner decision closes work.

## Scope and time rules

- All stored projects, not only active/ranked projects. Skip hidden projects and unassigned meetings. Use
  open/in-progress confirmed plan commitments and firm meeting commitments (`open` or `looks_done`, including
  legacy strength classification). An inferred plan needs a current firm source. A meeting-only plan, even
  if locked, loses its watch if there are no such sources; independently human-backed commitments stand.
  Non-commitments, tentative ideas, forgotten meetings, closed/dropped/obsolete plans and unrelated decisions
  do not generate alerts. A closed plan suppresses its linked reminders, not the underlying meeting record.
- Group by project and linked plan id (meeting provenance first, otherwise DAVE's normalized commitment key).
  Repeated mentions fold, including before reconciliation. This isn't semantic matching: similar normalized
  titles can collide; rewording before linkage or moving projects may create a different identity.
- Plan date wins, including an explicit removal. Before a plan exists use the newest matching meeting
  (meeting time descending, id ascending). A proposed move is a decision, not an accepted date. On acceptance
  or direct plan edit the new deadline and review window replace the old ones on the next read. An independent
  stale-work check can still be due. Never parse `duePhrase`. Invalid/missing `YYYY-MM-DD` means `date_unknown`;
  omit both deadline fields, never invent a day.
- UTC calendar days, ISO instants. Due Friday means `reviewBy` Wednesday 00:00 UTC (two calendar days before),
  `review_window`/due soon from then through Friday 23:59:59.999 (`dueAt`), `past_due`/overdue Saturday 00:00.
  Review lead is fixed, not a business-day, time-zone or effort estimate.
- Follow-up is seven elapsed days after the latest supporting plan timestamp, meeting, meeting status change
  or qualifying work event. Blocked or unverified work uses 24 hours. For stored blocked evidence or unverified
  evidence without an event include the item's update time. Fall back to plan creation when support is absent.
  `blocked` includes an explicit same-project dependency on an open blocker, not guessed text matches.
  Resolving the blocker removes its shorter interval; if another risk remains it still counts. `check_due`
  means the independent follow-up interval has elapsed. Polling or unrelated project activity never resets it.
- `nextCheckAt` is the earliest of that follow-up, `reviewBy`, and a live decision's timestamp. A decision is
  actionable immediately: material pending proposals on this commitment (`pending_proposal`, proposal kind,
  created time); `looks_done` (`review_suggestion`, status change or meeting time); `verified_not_closed`
  (`confirm_delivery`, verification or update time); `proof_outdated` (`recheck_work`, newer work time).
  Decision codes are unique and sorted. No synthetic proposal is written. Without any usable time no check
  is generated.
- `implementation_observed` and `unverified` mean `work_unverified`, **not** acceptance. Supplement stored
  evidence only with explicit same-project work events linked by item id; ignore failed, aborted and title-only
  events. Use event time, not ingestion time. A newer event than a dated verification withdraws that proof in
  the projection only. This is a time-based signal, not version/content verification. No Play claim, send to
  a coder, or verification proves client delivery. No close, send or change to stored evidence occurs here.

## Show the evidence, don't speak the passage

DAVE's `meeting_promises` voice tool labels tentative ideas separately from promises and asks; its short list
includes role, meeting time and seconds. On an explicit request repeat with `showEvidenceFor` set to an exact
returned item id in the same project scope. It navigates to `#meetings?rec=<digits>`; voice gets an acknowledgement
and offset, never the passage. The paired DAVE phone separately loads `GET /api/meetings/recordings/:id` over
sealed RPC. The existing meeting detail shows each item's wording, speaker, time and quote. This opens the
recording, not an auto-scroll to the item. The voice list displays ten from the existing bounded meeting read;
use DAVE's meeting detail for older sources. PEW uses `GET /api/meetings/items?caller=pew`, **not** recording
detail. No new quote route or phone permission. Attention ids aren't meeting ids or action tokens.

## Reproduction and limits

`npm test -- test/attention.test.ts test/voice-tools.test.ts` (Node 24). Throwaway SQLite, injected clocks,
synthetic stored meetings/work, Fastify injection, in-memory paired device. Cases cover day passage and quiet
polls, proposed/accepted/removed dates, dependency changes, two pending decisions and partial resolution,
changed proof, privacy, quote retrieval and query-only reads. See `src/intel/attention.ts`, `src/voice/tools.ts`,
`mobile/src/features/voice/model.ts` and `mobile/src/features/meetings/MeetingItemRow.tsx`. No live Fathom,
transcription, model, device, PEW notifications, Play execution, or three-product acceptance run is implied.
