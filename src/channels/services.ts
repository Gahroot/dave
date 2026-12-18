import type { Db } from "../db/index.ts";
import type { DocumentService } from "../documents/types.ts";
import type { ChannelModel } from "./model.ts";
import type { Portfolio } from "../shared/types.ts";
import type { MeetingRow, MeetingDetail, MeetingItem } from "../meetings/types.ts";
import type { WorkEvidence } from "../work/types.ts";

/**
 * Everything channel code may reach, injected once by src/server/index.ts. Channel code reads other DAVE data only
 * through these (or its own channel_* tables) and never writes to another feature's tables.
 */
export type ChannelServices = {
  db: Db;
  now: () => Date;
  model: ChannelModel;
  documents: DocumentService;
  /** The latest discovery scan, used only as a catalog of sources to choose from. Never enrolls anything. */
  catalog: () => Portfolio | null;
  meetings: {
    list: () => MeetingRow[];
    detail: (recordingId: string) => MeetingDetail | null;
    /** Meeting items (promises, asks, ideas...) kept as evidence, never as a queue. */
    items: (filter: { recordingId?: string; projectId?: string; limit?: number }) => MeetingItem[];
    /** Plain transcript text for analysis, or null when not imported or not consented. */
    transcript: (recordingId: string) => string | null;
  };
  /** Work evidence (EZ Coder runs, commits, merged PRs) for one discovered project. */
  workEvidence: (projectId: string) => WorkEvidence[];
};
