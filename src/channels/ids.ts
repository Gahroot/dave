import { randomBytes } from "node:crypto";
import { ID_PREFIX, type IdKind } from "./types.ts";

/** A new random id with its kind's prefix, e.g. "ch-0123456789abcdef01234567". */
export function newId(kind: IdKind): string {
  return `${ID_PREFIX[kind]}-${randomBytes(12).toString("hex")}`;
}

/** A stable, normalised subject key: lowercase words joined by "-", at most 200 characters. */
export function subjectKey(...parts: (string | null | undefined)[]): string {
  const key = parts.filter((p): p is string => !!p).join(" ").toLowerCase().normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 200);
  return key || "untitled";
}
