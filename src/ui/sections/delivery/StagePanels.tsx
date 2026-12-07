import type { ReactNode } from "react";
import { Stack } from "@mantine/core";
import { StatusIcon } from "../../components/Status.tsx";
import { MILESTONE_STATUS, type MilestoneStatus } from "../../status.ts";

/** The milestone order as a visible stepper: one mark and one word per piece, the current one emphasised. */
export function MilestoneSequence({ items, current }: { items: { id: string; title: string; status: MilestoneStatus }[]; current?: string | undefined }) {
  if (!items.length) return null;
  return <ol className="milestone-strip" aria-label={`Milestones, ${items.filter(item => item.status === "accepted").length} of ${items.length} accepted`}>
    {items.map((item, index) => { const spec = MILESTONE_STATUS[item.status]; return <li key={item.id} data-tone={spec.tone} aria-current={item.id === current ? "step" : undefined}>
      <StatusIcon spec={spec} />
      <span className="milestone-strip-text"><span className="milestone-strip-title">{index + 1}. {item.title}</span><span className="milestone-strip-state">{spec.label}</span></span>
    </li>; })}
  </ol>;
}
export function StagePanel({ title, children }: { title: string; children: ReactNode }) {
  return <section aria-label={title} className="delivery-stage"><Stack gap="sm">{children}</Stack></section>;
}
