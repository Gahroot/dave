import type { Db } from "../db/index.ts";
import type { FathomTranscriptEntry } from "../meetings/fathom-client.ts";

/** Same rule as Ask's index: only imported/analyzed/failed meetings; skipped-by-title and forgotten never are read. */
const READABLE = new Set(["imported", "analyzed", "failed"]);

/**
 * Plain "[mm:ss] Speaker: text" lines for one stored transcript, or null when there is none or it may not be read.
 * Read-only. Secrets are never stored in transcripts (meeting import redacts them), and the result stays server-side.
 */
export function readTranscript(db: Db, recordingId: string, maxChars = 60_000): string | null {
  const row = db.prepare("SELECT status, transcript_json FROM meetings WHERE recording_id = ?").get(recordingId) as { status: string; transcript_json: string | null } | undefined;
  if (!row || !READABLE.has(row.status) || !row.transcript_json) return null;
  let entries: FathomTranscriptEntry[];
  try { entries = JSON.parse(row.transcript_json) as FathomTranscriptEntry[]; } catch { return null; }
  if (!Array.isArray(entries)) return null;
  let out = "";
  for (const e of entries) {
    const text = typeof e?.text === "string" ? e.text.trim() : "";
    if (!text) continue;
    const line = `[${typeof e.timestamp === "string" ? e.timestamp : "?"}] ${(typeof e.speaker === "string" && e.speaker.trim()) || "Unknown speaker"}: ${text}\n`;
    if (out.length + line.length > maxChars) break;
    out += line;
  }
  return out || null;
}
