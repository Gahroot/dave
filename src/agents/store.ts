import type { Db } from "../db/index.ts";
import { AgentError, type AgentRun, type AgentSettings, type RunEvent, type RunStatus } from "./types.ts";

/**
 * The retired Agent desk's history, read-only. DAVE no longer runs agents: execution moved to EZ Coder Play, which the
 * operator authorizes through Pew. Runs, events, evidence packets and reviews stay readable; nothing here dispatches,
 * queues or changes a run, except `retireLeftoverRuns`, which closes runs the old runtime left open.
 */
type Row = Record<string, string | number | null>;

/** Statuses the retired runtime could leave open: no runtime will ever move them again. */
export const LEFTOVER: RunStatus[] = ["queued", "starting", "running", "waiting", "checking"];
export const RETIRED_REASON = "Agent desk retired: DAVE no longer runs agents. Work goes through EZ Coder Play after you authorize it in Pew. The workspace, if any, was kept.";

export function agentStore(db: Db) {
  function read(id: string): AgentRun {
    const r = db.prepare("SELECT r.*,p.name AS project_name,p.canonical_path AS project_path FROM agent_runs r JOIN projects p ON p.id=r.project_id WHERE r.id=?").get(id) as Row | undefined;
    if (!r) throw new AgentError(404, "Run not found");
    return { id: String(r.id), projectId: String(r.project_id), projectName: String(r.project_name), projectPath: String(r.project_path), title: String(r.title), prompt: String(r.prompt), criteria: JSON.parse(String(r.criteria_json)), checks: JSON.parse(String(r.checks_json)), dependencies: (db.prepare("SELECT depends_on FROM agent_dependencies WHERE run_id=?").all(id) as { depends_on: string }[]).map(v => v.depends_on), handoffId: r.handoff_id as string | null,
      status: r.status as RunStatus, revision: Number(r.revision), workspace: r.workspace as string | null, branch: String(r.branch), base: r.base as string | null, sessionId: r.session_id as string | null, turn: Number(r.turn), nextPrompt: String(r.next_prompt), permission: r.permission_json ? JSON.parse(String(r.permission_json)) : null, packet: r.packet_json ? JSON.parse(String(r.packet_json)) : null, reason: String(r.reason), createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
  }
  function settings(): AgentSettings {
    const r = db.prepare("SELECT * FROM agent_settings WHERE id=1").get() as Row;
    return { enabled: !!r.enabled, paused: !!r.paused, maxConcurrent: Number(r.max_concurrent), maxPerProject: Number(r.max_per_project), reviewLimit: Number(r.review_limit), timeoutMinutes: Number(r.timeout_minutes) };
  }
  function list(): AgentRun[] {
    return (db.prepare("SELECT id FROM agent_runs ORDER BY created_at DESC, id LIMIT 200").all() as { id: string }[]).map(r => read(r.id));
  }
  return { read, settings, list,
    projects: () => db.prepare("SELECT p.id,p.name FROM projects p LEFT JOIN project_overrides o ON o.project_id=p.id WHERE COALESCE(o.hidden,0)=0 ORDER BY p.name").all() as { id: string; name: string }[],
    events(id: string, after = 0): RunEvent[] { read(id); return db.prepare("SELECT seq,kind,text,created_at AS createdAt FROM agent_events WHERE run_id=? AND seq>? ORDER BY seq LIMIT 200").all(id, after) as RunEvent[]; },
    history(id: string) { read(id); return db.prepare("SELECT id,turn,fingerprint,created_at AS createdAt FROM agent_packets WHERE run_id=? ORDER BY id DESC LIMIT 200").all(id) as { id: number; turn: number; fingerprint: string; createdAt: string }[]; },
    evidence(id: string, packetId: number) {
      read(id);
      const row = db.prepare("SELECT packet_json FROM agent_packets WHERE run_id=? AND id=?").get(id, packetId) as { packet_json: string } | undefined;
      if (!row) throw new AgentError(404, "Evidence packet not found");
      return JSON.parse(row.packet_json) as NonNullable<AgentRun["packet"]>;
    },
    /**
     * Startup, idempotent: runs the retired runtime left queued or active become `stopped` (an existing status, so no
     * schema change), with one event each; execution is switched off. A second call changes nothing. Returns how many
     * runs were closed. Accepted, failed, review, stopped and interrupted runs are history and stay as they are.
     */
    retireLeftoverRuns(at = new Date().toISOString()): number {
      db.exec("BEGIN IMMEDIATE");
      try {
        const ids = (db.prepare(`SELECT id FROM agent_runs WHERE status IN (${LEFTOVER.map(() => "?").join(",")}) ORDER BY id`).all(...LEFTOVER) as { id: string }[]).map(r => r.id);
        for (const id of ids) {
          db.prepare("UPDATE agent_runs SET status='stopped', permission_json=NULL, reason=?, revision=revision+1, updated_at=? WHERE id=?").run(RETIRED_REASON, at, id);
          db.prepare("INSERT INTO agent_events(run_id,kind,text,created_at) VALUES(?,?,?,?)").run(id, "status", `stopped: ${RETIRED_REASON}`, at);
        }
        db.prepare("UPDATE agent_settings SET enabled=0, paused=1 WHERE id=1 AND (enabled<>0 OR paused<>1)").run();
        db.exec("COMMIT");
        return ids.length;
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
  };
}
export type AgentStore = ReturnType<typeof agentStore>;
