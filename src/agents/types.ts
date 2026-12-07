export type RunStatus = "queued" | "starting" | "running" | "waiting" | "review" | "checking" | "accepted" | "failed" | "stopped" | "interrupted";
export type CheckCommand = { label: string; command: string; args: string[] };
export type CheckResult = CheckCommand & { exitCode: number | null; output: string };
export type ReviewPacket = { fingerprint: string; base: string; head: string; files: string[]; diff: string; checks: CheckResult[]; capturedAt: string };
export type PacketSummary = { id: number; turn: number; fingerprint: string; createdAt: string };
export type Permission = { requestId: string | number; title: string; options: { optionId: string; name: string; kind: string }[] };
export type AgentRun = {
  id: string; projectId: string; projectName: string; projectPath: string; title: string; prompt: string;
  criteria: string[]; checks: CheckCommand[]; dependencies: string[]; handoffId: string | null;
  status: RunStatus; revision: number; workspace: string | null; branch: string; base: string | null;
  sessionId: string | null; turn: number; nextPrompt: string; permission: Permission | null;
  packet: ReviewPacket | null; reason: string; createdAt: string; updatedAt: string;
};
export type RunEvent = { seq: number; kind: string; text: string; createdAt: string };
export type AgentSettings = { enabled: boolean; paused: boolean; maxConcurrent: number; maxPerProject: number; reviewLimit: number; timeoutMinutes: number };
/** GET /api/agents: the retired Agent desk's history. `retired` is always true; nothing here runs. */
export type AgentOverview = { settings: AgentSettings; runs: AgentRun[]; projects: { id: string; name: string }[]; retired: true };
export const ACTIVE: RunStatus[] = ["starting", "running", "waiting", "checking"];
export const ATTENTION: RunStatus[] = ["waiting", "review", "failed", "interrupted"];
export class AgentError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) { super(message); this.statusCode = statusCode; }
}
