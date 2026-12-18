# Channels: one portfolio the owner chooses

Spec: `DAVE_Project_Channels_PRD-2.md` (Dec 18, 2026). Contract: `src/channels/types.ts` (types + every route).
Schema: `src/db/migrations/020-channels.ts` (schema v20, additive only).

DAVE's day-to-day experience is now **one portfolio of channels the owner creates**. Each engagement is one
channel. There is no second mode, no Channels tab beside the old screens, and no background job that ranks,
promotes or generates work.

## What replaced what

| Before | After | Why |
|---|---|---|
| Discovery populated the working portfolio (`active`/`other`, ranked by activity) | Discovery is a **catalog** used while choosing sources (`GET /api/channels/catalog`). Only channels the owner creates appear at home. | Owner chooses where attention goes. |
| Focus, Inbox (Today queue), Decisions, Clean up, Projects, Delivery | **Retired.** Home = the channel portfolio in the owner's order. Material exceptions live inside the affected channel ("What needs me"). Cross-project briefing is on request and creates no list. | One place to make each decision. |
| Finish lines, delivery plans, roadmaps, task lists, prepared next actions | **Combined** into one current account per channel: facts (direction, scope, dependencies, dates), phases and acceptance outcomes. Corrected once, same answer everywhere. | No disagreeing plans. |
| Meeting promises, asks and inferred tasks each needing review; "Looks done?" follow-ups; Clean up | **Retired as queues.** Meeting analysis still runs and its items stay as **evidence** a channel can cite. A channel review folds related observations into one outcome, fact or brief. | No recurring cleanup. |
| Per-item "verify" requests | **Combined** into acceptance: review a deliverable with its exceptions; evidence attaches to outcomes; client decisions recorded separately. | Fewer repeated decisions. |
| 15-minute intel re-rank, recommendation ledger, meeting-attention inbox rebuilds, 6-hourly follow-up check, activity-ranked deep scans | **Retired.** Deep scans and the work watcher cover only projects selected in a channel. Reminders exist only when the owner asks for one. | No hidden backlog. |
| Ask meetings, meeting list/detail, voice, documents, notes, work evidence, agent history | **Retained.** Library (history search + meetings + Ask) and Talk to DAVE stay. Reading history never reactivates a queue. | Distinct needs: search, questions, voice. |
| Pew2 integration | **Kept read-only:** `GET /api/intel/briefing`, `GET /api/intel/proposals[/:id]`. **Retired:** triage preview/apply/undo, `POST /api/intel/next/:id/act`, suggestion apply. | Owner's choice (Dec 18). |

Old URLs (`#focus`, `#queue`, `#projects`, `#cleanup`, `#delivery`) open the portfolio home; `#meetings` and `#ask`
open the Library; `#connections` and `#issues` open Settings. Old tables are kept untouched and readable.

## Model

- **Channel**: name the owner uses, optional client, kind (client/internal), purpose (what belongs, what to ignore),
  group, position, pinned, state (active/paused/archived).
- **Phase**: overlapping phases per channel (Phase 1 maintenance, Phase 2 acceptance, Phase 3 exploratory).
- **Source**: a selected project, document, meeting, meeting series or note, with a role (primary, comparison,
  background, historical, disputed, obsolete) and a coverage state (selected → reviewing → readable/partial/
  unavailable; `missing` = referenced but not provided). Removed sources stay listed and never return silently.
  The same codebase may serve several channels; facts are per channel and never copied between them.
- **Entry**: what the owner said (text, voice, photo, paste). An entry with no clear channel waits for the owner to
  pick one before any fact is attributed.
- **Fact**: one line of the current account (objective, home run, direction, non-goal, preference, commitment,
  dependency, date, responsibility, risk, decision, idea, question, assumption, note, context, workflow,
  stakeholder), with basis (owner / document / meeting / code / inference / open question), party, status
  (current, superseded, retracted, dismissed, future_phase, resolved), privacy and refs. A stable `subject_key`
  makes re-review and re-import idempotent. `locked` (owner-corrected) facts are never overwritten by review;
  dismissed and future-phase facts never resurface.
- **Change**: every write is logged with an undo payload; undo restores exactly what that change replaced.
- **Reminder**: only owner-created. `quiet` rules ("don't raise it until the sample comes in, unless Thursday is at
  risk") suppress routine mentions while keeping the exception.
- **Understanding**: a versioned synthesis assembled deterministically from facts, outcomes, evidence and coverage
  (headline, objective, home run, direction, phases, changed-since, needs me, waiting on, can wait, risks,
  uncertainties, quiet, coverage). The model only interprets material into facts; the assembly never needs it.
- **Outcome / Evidence / Decision**: acceptance by phase. Only agreed (or owner-account / internal) outcomes are
  counted. Verification is derived from evidence (current failure beats older passes; wrong-version evidence never
  verifies). Client decisions are a separate count.
- **Feedback / Brief**: feedback is grouped by underlying problem and classified (missing agreed capability, defect,
  different experience, new workflow, unclear, already passed, duplicate, cancelled). Coherent groups become
  briefs: a standalone goal plus a self-contained PRD, versioned by lineage, never containing private notes,
  commercials, other clients or verbatim client quotes. Drafts never authorize anything.
- **Terms / Commercial events**: private commercial context with integer cents, triggers and day basis. A missing
  payment record never establishes nonpayment.

## Rules

1. Nothing creates a channel except the owner. Nothing reorders the portfolio except the owner.
2. Talking about a channel with no channel selected asks which one before writing anything.
3. Hypotheticals and questions never write.
4. The owner's account, independent evidence and inference are stored and shown separately.
5. Reprocessing unchanged material changes nothing; corrections and dismissals survive it.
6. Client-ready drafts exclude private facts, commercials, other channels and unverified claims, and list what
   was withheld.
7. The model is optional for every flow: without it, words are saved as owner notes and the understanding is marked
   provisional.
8. No background timer creates work. Meeting sync, the work watcher and discovery keep evidence current only.

## Code map

| Area | Files |
|---|---|
| Contract | `src/channels/types.ts`, `src/channels/services.ts`, `src/channels/model.ts`, `src/channels/ids.ts` |
| Core (portfolio, sources, talk, understanding, briefing, history, legacy) | `src/channels/*.ts`, `src/server/channel-routes.ts` |
| Acceptance, briefs, commercials | `src/channels/acceptance.ts`, `src/channels/briefs.ts`, `src/channels/commercials.ts`, `src/server/channel-work-routes.ts` |
| Web UI | `src/ui/` (home, channel, library, settings) |
| Phone | `mobile/src/` |
