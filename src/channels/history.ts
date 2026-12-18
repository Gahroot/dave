import type { ChannelServices } from "./services.ts";
import type { Row } from "./store.ts";
import type { HistoryHit } from "./types.ts";

/**
 * Read-only search across the old records and channel facts. Reading history never reactivates a queue, never
 * changes a status and never enrolls anything. Inferred intel items are left out; owner-confirmed ones are kept.
 */
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function searchHistory(services: ChannelServices, q: string, limit = 60): HistoryHit[] {
  const needle = q.trim();
  if (needle.length < 2) return [];
  const { db } = services;
  const p = like(needle);
  const safe = (sql: string, ...args: string[]): Row[] => { try { return db.prepare(sql).all(...args) as Row[]; } catch { return []; } };
  const hits: HistoryHit[] = [
    ...safe(`SELECT n.id, n.text, n.created_at AS at, p.name AS project FROM direction_notes n LEFT JOIN projects p ON p.id = n.project_id
      WHERE n.text LIKE ? ESCAPE '\\' ORDER BY n.created_at DESC LIMIT 20`, p)
      .map((r) => ({ kind: "note" as const, id: String(r.id), text: String(r.text), projectName: str(r.project), at: str(r.at), link: null })),
    ...safe(`SELECT i.id, i.kind, i.title, i.detail, i.updated_at AS at, p.name AS project FROM intel_items i LEFT JOIN projects p ON p.id = i.project_id
      WHERE i.basis = 'confirmed' AND (i.title LIKE ? ESCAPE '\\' OR i.detail LIKE ? ESCAPE '\\') ORDER BY i.updated_at DESC LIMIT 20`, p, p)
      .map((r) => ({ kind: r.kind === "decision" ? "decision" as const : "item" as const, id: String(r.id), text: String(r.title), projectName: str(r.project), at: str(r.at), link: null })),
    ...safe(`SELECT i.id, i.recording_id, i.text, m.title, COALESCE(m.started_at, m.created_at) AS at, p.name AS project FROM meeting_items i
      JOIN meetings m ON m.recording_id = i.recording_id LEFT JOIN projects p ON p.id = i.project_id
      WHERE i.text LIKE ? ESCAPE '\\' ORDER BY at DESC LIMIT 20`, p)
      .map((r) => ({ kind: "meeting" as const, id: String(r.id), text: `${String(r.text)} (${String(r.title)})`, projectName: str(r.project), at: str(r.at), link: `#library?rec=${String(r.recording_id)}` })),
    ...safe(`SELECT m.recording_id, m.title, COALESCE(m.started_at, m.created_at) AS at, p.name AS project FROM meetings m LEFT JOIN projects p ON p.id = m.project_id
      WHERE m.status != 'forgotten' AND m.title LIKE ? ESCAPE '\\' ORDER BY at DESC LIMIT 10`, p)
      .map((r) => ({ kind: "meeting" as const, id: String(r.recording_id), text: String(r.title), projectName: str(r.project), at: str(r.at), link: `#library?rec=${String(r.recording_id)}` })),
    ...safe(`SELECT d.id, d.name, d.created_at AS at, p.name AS project FROM documents d LEFT JOIN projects p ON p.id = d.project_id
      WHERE d.name LIKE ? ESCAPE '\\' OR d.text LIKE ? ESCAPE '\\' ORDER BY d.created_at DESC LIMIT 15`, p, p)
      .map((r) => ({ kind: "document" as const, id: String(r.id), text: String(r.name), projectName: str(r.project), at: str(r.at), link: null })),
    ...safe(`SELECT f.id, f.kind, f.text, f.updated_at AS at, c.name AS channel FROM channel_facts f JOIN channels c ON c.id = f.channel_id
      WHERE f.status != 'retracted' AND f.text LIKE ? ESCAPE '\\' ORDER BY f.updated_at DESC LIMIT 20`, p)
      .map((r) => ({ kind: r.kind === "decision" ? "decision" as const : "note" as const, id: String(r.id), text: String(r.text), projectName: str(r.channel), at: str(r.at), link: null })),
  ];
  return hits.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")).slice(0, limit);
}
