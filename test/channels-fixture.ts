import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb, type Db } from "../src/db/index.ts";
import { channelModel } from "../src/channels/model.ts";
import type { ChannelServices } from "../src/channels/services.ts";
import type { DocumentService } from "../src/documents/types.ts";
import type { MeetingDetail, MeetingItem, MeetingRow } from "../src/meetings/types.ts";
import type { Portfolio, PortfolioProject } from "../src/shared/types.ts";
import type { DocumentMeta } from "../src/voice/types.ts";

/** A temp PCC home with fake documents, meetings, catalog and a scripted model. Never touches the network or Keychain. */
export type Reply = string | ((req: { operationId: string; system: string; user: string }) => string);
export function channelHarness(opts: { connected?: boolean } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dave-channels-"));
  const db: Db = openDb(home);
  let clock = new Date("2026-12-18T10:00:00.000Z");
  const replies: Reply[] = [];
  const calls: { operationId: string; system: string; user: string }[] = [];
  const state = { connected: opts.connected ?? true };
  const docs: DocumentMeta[] = [];
  const texts = new Map<string, string>();
  const meetings: MeetingRow[] = [];
  const details = new Map<string, MeetingDetail>();
  const projects: PortfolioProject[] = [];
  const documents = {
    list: () => docs, get: (id: string) => docs.find((d) => d.id === id) ?? null,
    read: (id: string) => { const d = docs.find((x) => x.id === id); const t = texts.get(id); return d && t ? { document: d, text: t, page: null, pages: d.pages, offset: 0, nextOffset: null } : null; },
    upload: async () => { throw new Error("unused"); }, settled: async () => null, agreement: () => null, content: () => null, setProject: () => null, remove: () => true, close: async () => undefined,
  } as unknown as DocumentService;
  const services: ChannelServices = {
    db, now: () => clock, documents,
    model: channelModel({
      connected: () => state.connected, model: () => "gpt-5.5" as never,
      inference: async (req) => {
        calls.push({ operationId: req.operationId, system: req.system, user: req.user });
        const r = replies.shift();
        if (r === undefined) throw new Error("no scripted reply");
        return typeof r === "string" ? r : r(req);
      },
    }),
    catalog: (): Portfolio => ({ generatedAt: "x", active: projects, other: [], hidden: [], today: [], inbox: [], issues: [] } as unknown as Portfolio),
    meetings: {
      list: () => meetings, detail: (id) => details.get(id) ?? null,
      items: () => [] as MeetingItem[], transcript: () => null,
    },
    workEvidence: () => [],
  };
  const addDoc = (id: string, name: string, text: string, textState: DocumentMeta["textState"] = "ready") => {
    docs.push({ id, name, kind: "pdf", size: 10, pages: 1, textState, projectId: null, projectName: null, createdAt: "2026-12-01T00:00:00.000Z", textChars: text.length, agreementCandidates: 0 });
    texts.set(id, text);
  };
  const addProject = (id: string, name: string, exists = true) => projects.push({
    id, name, canonicalPath: `/w/${name}`, exists, signals: [], aliases: [], sources: [], tasks: [], sessionDir: null,
    activity: { lastCommitAt: "2026-12-10T00:00:00.000Z", recentCommitSubjects: ["Fix totals"] }, summary: { recentFocus: "Export totals" }, relevance: {}, override: {},
  } as unknown as PortfolioProject);
  const addMeeting = (recordingId: string, title: string, status: MeetingRow["status"] = "analyzed", items: Partial<MeetingItem>[] = []) => {
    const row = { recordingId, title, createdAt: "2026-12-12T15:00:00.000Z", startedAt: "2026-12-12T15:00:00.000Z", endedAt: null, url: null, external: true, attendees: [], status, skipReason: null, error: null,
      projectId: null, projectName: null, projectSource: null, transcriptBytes: null, headline: null, analyzedAt: null, staleInstructions: false, counts: {} } as unknown as MeetingRow;
    meetings.push(row);
    details.set(recordingId, { ...row, calendarTitle: null, shareUrl: null, summary: { headline: `${title} headline`, overview: "They reviewed the export.", direction: [] }, items: items as MeetingItem[] } as unknown as MeetingDetail);
  };
  return {
    home, db, services, replies, calls, state, addDoc, addProject, addMeeting,
    reply: (...r: Reply[]) => { replies.push(...r); },
    advance: (ms: number) => { clock = new Date(clock.getTime() + ms); },
    close: () => { db.close(); fs.rmSync(home, { recursive: true, force: true }); },
  };
}
export type ChannelHarness = ReturnType<typeof channelHarness>;
