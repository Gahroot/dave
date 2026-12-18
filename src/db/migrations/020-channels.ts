import type { Db } from "../index.ts";

/**
 * Channels (docs/channels.md). Additive only: no existing table is changed or emptied, so every earlier record
 * (projects, notes, meeting items, plans, decisions, dismissals) stays readable and recoverable.
 * Rows are never hard-deleted by the app: removal, dismissal and undo are status columns.
 */
export function migrateChannels(db: Db): void {
  const json = (col: string) => `${col} TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(${col}))`;
  db.exec(`
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'ch-*'),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
  client TEXT CHECK(client IS NULL OR length(client) <= 120),
  kind TEXT NOT NULL DEFAULT 'client' CHECK(kind IN ('client','internal')),
  purpose TEXT CHECK(purpose IS NULL OR length(purpose) <= 4000),
  group_name TEXT CHECK(group_name IS NULL OR length(group_name) <= 80),
  position INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','paused','archived')),
  paused_at TEXT, archived_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_viewed_at TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS channel_phases (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'cp-*'),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
  stage TEXT NOT NULL CHECK(stage IN ('discovery','scoping','proposal','delivery','acceptance','maintenance','expansion','internal')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','exploratory','on_hold','closed')),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS channel_phases_channel ON channel_phases(channel_id, position);

CREATE TABLE IF NOT EXISTS channel_sources (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'cs-*'),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('project','document','meeting','meeting_series','note')),
  ref TEXT NOT NULL CHECK(length(ref) BETWEEN 1 AND 400),
  label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 300),
  role TEXT NOT NULL DEFAULT 'primary' CHECK(role IN ('primary','comparison','background','historical','disputed','obsolete')),
  role_note TEXT CHECK(role_note IS NULL OR length(role_note) <= 1000),
  state TEXT NOT NULL DEFAULT 'selected' CHECK(state IN ('selected','reviewing','readable','partial','unavailable','missing')),
  state_detail TEXT,
  checked_at TEXT,
  content_hash TEXT,
  added_at TEXT NOT NULL,
  removed_at TEXT,
  UNIQUE(channel_id, kind, ref)
) STRICT;
CREATE INDEX IF NOT EXISTS channel_sources_ref ON channel_sources(kind, ref);

CREATE TABLE IF NOT EXISTS channel_entries (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'ce-*'),
  channel_id TEXT REFERENCES channels(id) ON DELETE RESTRICT,
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 20000),
  medium TEXT NOT NULL DEFAULT 'text' CHECK(medium IN ('text','voice','photo','paste')),
  document_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('needs_channel','applied','saved','asked','undone')),
  effect_json TEXT CHECK(effect_json IS NULL OR json_valid(effect_json)),
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS channel_entries_channel ON channel_entries(channel_id, created_at);

CREATE TABLE IF NOT EXISTS channel_facts (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'cf-*'),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  phase_id TEXT REFERENCES channel_phases(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK(kind IN ('objective','home_run','direction','non_goal','preference','commitment','dependency','date','responsibility','risk','decision','idea','question','assumption','note','context','workflow','stakeholder')),
  subject_key TEXT NOT NULL CHECK(length(subject_key) BETWEEN 1 AND 200),
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 4000),
  basis TEXT NOT NULL CHECK(basis IN ('owner','document','meeting','code','inference','open_question')),
  party TEXT CHECK(party IS NULL OR party IN ('me','client','third_party','unknown')),
  status TEXT NOT NULL DEFAULT 'current' CHECK(status IN ('current','superseded','retracted','dismissed','future_phase','resolved')),
  status_reason TEXT,
  private INTEGER NOT NULL DEFAULT 1 CHECK(private IN (0,1)),
  ${json("refs_json")},
  due_at TEXT,
  locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0,1)),
  entry_id TEXT,
  supersedes_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS channel_facts_channel ON channel_facts(channel_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS channel_facts_current_key ON channel_facts(channel_id, subject_key) WHERE status = 'current';

CREATE TABLE IF NOT EXISTS channel_reminders (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'cr-*'),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('remind','quiet')),
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 1000),
  fact_id TEXT,
  due_at TEXT, until_text TEXT, unless_text TEXT,
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','acknowledged','done','cancelled')),
  created_at TEXT NOT NULL, acknowledged_at TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS channel_understanding (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL,
  generated_at TEXT NOT NULL,
  basis_hash TEXT NOT NULL,
  body_json TEXT NOT NULL CHECK(json_valid(body_json)),
  PRIMARY KEY(channel_id, version)
) STRICT;

CREATE TABLE IF NOT EXISTS channel_changes (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'cc-*'),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('channel','phase','source','fact','reminder','outcome','evidence','decision','brief','commercial','review','legacy_import','undo')),
  summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 1000),
  entry_id TEXT,
  material INTEGER NOT NULL DEFAULT 1 CHECK(material IN (0,1)),
  undo_json TEXT CHECK(undo_json IS NULL OR json_valid(undo_json)),
  undone_at TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS channel_changes_channel ON channel_changes(channel_id, at);

CREATE TABLE IF NOT EXISTS channel_outcomes (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'co-*'),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  phase_id TEXT REFERENCES channel_phases(id) ON DELETE SET NULL,
  subject_key TEXT NOT NULL CHECK(length(subject_key) BETWEEN 1 AND 200),
  label TEXT,
  promise TEXT NOT NULL CHECK(length(promise) BETWEEN 1 AND 2000),
  basis TEXT NOT NULL CHECK(basis IN ('agreed','proposed','inferred','disputed','replaced','excluded','owner_account','internal')),
  ${json("refs_json")},
  demonstration TEXT,
  demonstration_suggested INTEGER NOT NULL DEFAULT 0 CHECK(demonstration_suggested IN (0,1)),
  ${json("dependencies_json")},
  reviewer TEXT, review_window TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'current' CHECK(status IN ('current','superseded','removed')),
  locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0,1)),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS channel_outcomes_current_key ON channel_outcomes(channel_id, subject_key) WHERE status = 'current';

CREATE TABLE IF NOT EXISTS channel_evidence (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'cv-*'),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  outcome_id TEXT REFERENCES channel_outcomes(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK(kind IN ('test','demo','sample','receipt','signoff','code','document','meeting','owner_report')),
  summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 2000),
  result TEXT NOT NULL CHECK(result IN ('pass','fail','partial','missing','info')),
  observed_at TEXT NOT NULL,
  version TEXT, environment TEXT,
  applies_to_agreed INTEGER CHECK(applies_to_agreed IS NULL OR applies_to_agreed IN (0,1)),
  mismatch_why TEXT,
  ${json("refs_json")},
  dedupe_key TEXT,
  created_at TEXT NOT NULL, superseded_at TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS channel_evidence_outcome ON channel_evidence(outcome_id, observed_at);
CREATE UNIQUE INDEX IF NOT EXISTS channel_evidence_dedupe ON channel_evidence(channel_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS channel_decisions (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'cd-*'),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  outcome_id TEXT REFERENCES channel_outcomes(id) ON DELETE SET NULL,
  phase_id TEXT REFERENCES channel_phases(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK(kind IN ('accepted','accepted_with_exception','rejected','deferred','waived','scope_change_approved')),
  by_whom TEXT, at TEXT NOT NULL, conditions TEXT,
  basis TEXT NOT NULL CHECK(basis IN ('documented','owner_account')),
  ${json("refs_json")},
  created_at TEXT NOT NULL, undone_at TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS channel_feedback (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'cq-*'),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 4000),
  ${json("refs_json")},
  classification TEXT NOT NULL CHECK(classification IN ('missing_agreed','defect','different_experience','new_workflow','unclear','already_passed','duplicate','cancelled')),
  group_key TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  outcome_id TEXT, brief_lineage_id TEXT,
  status TEXT NOT NULL DEFAULT 'current' CHECK(status IN ('current','cancelled','superseded')),
  created_at TEXT NOT NULL,
  UNIQUE(channel_id, dedupe_key)
) STRICT;

CREATE TABLE IF NOT EXISTS channel_briefs (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'cb-*'),
  lineage_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version >= 1),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  phase_id TEXT REFERENCES channel_phases(id) ON DELETE SET NULL,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
  goal TEXT NOT NULL CHECK(length(goal) BETWEEN 1 AND 2000),
  prd TEXT NOT NULL CHECK(length(prd) <= 60000),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','kept','delegated','future_phase','declined','superseded')),
  change_note TEXT,
  ${json("outcome_ids_json")},
  ${json("feedback_ids_json")},
  owner_edited INTEGER NOT NULL DEFAULT 0 CHECK(owner_edited IN (0,1)),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(lineage_id, version)
) STRICT;

CREATE TABLE IF NOT EXISTS channel_terms (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'ct-*'),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  phase_id TEXT REFERENCES channel_phases(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK(kind IN ('fee','installment','maintenance','warranty','support','hosting','payment_terms','review_window','other')),
  text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 2000),
  amount_cents INTEGER CHECK(amount_cents IS NULL OR amount_cents >= 0),
  currency TEXT CHECK(currency IS NULL OR length(currency) = 3),
  trigger_event TEXT CHECK(trigger_event IS NULL OR trigger_event IN ('proposal_accepted','contract_signed','delivery','launch','testing_complete','phase_approved','fixed_date','days_after_delivery','unknown')),
  offset_days INTEGER, day_basis TEXT CHECK(day_basis IS NULL OR day_basis IN ('calendar','business')),
  fixed_date TEXT,
  basis TEXT NOT NULL CHECK(basis IN ('documented','owner_account')),
  ${json("refs_json")},
  dedupe_key TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS channel_terms_dedupe ON channel_terms(channel_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS channel_commercial_events (
  id TEXT PRIMARY KEY NOT NULL CHECK(id GLOB 'cm-*'),
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  phase_id TEXT REFERENCES channel_phases(id) ON DELETE SET NULL,
  term_id TEXT REFERENCES channel_terms(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK(kind IN ('proposal_accepted','contract_signed','delivered','launched','testing_complete','phase_approved','invoiced','paid')),
  amount_cents INTEGER CHECK(amount_cents IS NULL OR amount_cents >= 0),
  currency TEXT CHECK(currency IS NULL OR length(currency) = 3),
  at TEXT,
  basis TEXT NOT NULL CHECK(basis IN ('documented','owner_account')),
  ${json("refs_json")},
  note TEXT,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS channel_legacy_imports (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
  legacy_key TEXT NOT NULL,
  target_id TEXT NOT NULL,
  change_id TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY(channel_id, legacy_key)
) STRICT;
`);
}
