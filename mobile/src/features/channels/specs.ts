/** Icons for the channel statuses computed in ./model (tone + label live there; this adds the shape). */
import { CircleCheck, CircleDot, CircleX, CloudOff, Hand, Moon, Pause, TriangleAlert, CircleDashed, type LucideIcon } from "lucide-react-native";
import type { Verification } from "../../../../src/channels/types.ts";
import type { StatusSpec } from "../../ui/status";
import { VERIFICATION_LABEL, VERIFICATION_TONE, type CardStatus, type CardStatusKey } from "./model";

const CARD_ICON: Readonly<Record<CardStatusKey, LucideIcon>> = {
  needs_me: Hand, unchecked: CloudOff, paused: Pause, changed: CircleDot, quiet: Moon, settled: CircleCheck,
};
const VERIFICATION_ICON: Readonly<Record<Verification, LucideIcon>> = {
  verified: CircleCheck, failing: CircleX, partial: TriangleAlert, unverified: CircleDashed,
};

export const cardSpec = (status: CardStatus): StatusSpec => ({ tone: status.tone, icon: CARD_ICON[status.key], label: status.label });
export const verificationSpec = (v: Verification): StatusSpec => ({ tone: VERIFICATION_TONE[v], icon: VERIFICATION_ICON[v], label: VERIFICATION_LABEL[v] });
export const CHECK_SPEC = { unchecked: { tone: "red", icon: CloudOff, label: "Could not check" }, partial: { tone: "amber", icon: TriangleAlert, label: "Partly checked" } } as const satisfies Record<string, StatusSpec>;
