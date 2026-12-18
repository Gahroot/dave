import { afterEach, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb, type Db } from "../src/db/index.ts";
import { listChanges, logChange, undoChange, UndoError } from "../src/channels/changes.ts";

let home = ""; let db: Db | null = null;
afterEach(() => { db?.close(); db = null; if (home) fs.rmSync(home, { recursive: true, force: true }); });
const AT = "2026-12-18T10:00:00.000Z";
function setup(): Db {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "dave-changes-"));
  db = openDb(home);
  db.prepare("INSERT INTO channels (id,name,created_at,updated_at) VALUES (?,?,?,?)").run("ch-000000000000000000000001", "Northline", AT, AT);
  return db;
}
const fact = (db: Db, id: string, text: string) => db.prepare("INSERT INTO channel_facts (id,channel_id,kind,subject_key,text,basis,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
  .run(id, "ch-000000000000000000000001", "date", `k-${id}`, text, "owner", AT, AT);

it("undo retires inserted rows and restores updated columns, once", () => {
  const d = setup();
  const ch = "ch-000000000000000000000001";
  d.exec("BEGIN");
  fact(d, "cf-000000000000000000000001", "Review call Wednesday");
  logChange(d, { channelId: ch, kind: "fact", summary: "Added the review call", at: AT, ops: [{ table: "channel_facts", id: "cf-000000000000000000000001", before: null }] });
  d.exec("COMMIT");
  d.exec("BEGIN");
  d.prepare("UPDATE channel_facts SET text = ? WHERE id = ?").run("Review call Thursday", "cf-000000000000000000000001");
  const moved = logChange(d, { channelId: ch, kind: "fact", summary: "Call moved to Thursday", at: AT, ops: [{ table: "channel_facts", id: "cf-000000000000000000000001", before: { text: "Review call Wednesday" } }] });
  d.exec("COMMIT");
  undoChange(d, ch, moved, AT);
  expect(d.prepare("SELECT text, status FROM channel_facts").get()).toEqual({ text: "Review call Wednesday", status: "current" });
  expect(() => undoChange(d, ch, moved, AT)).toThrow(UndoError);
  const added = listChanges(d, ch).find((c) => c.summary === "Added the review call")!;
  expect(added.undoable).toBe(true);
  undoChange(d, ch, added.id, AT);
  expect(d.prepare("SELECT status FROM channel_facts").get()).toEqual({ status: "retracted" });
  expect(listChanges(d, ch).filter((c) => c.kind === "undo")).toHaveLength(2);
});

it("undo skips a row the owner changed afterwards instead of overwriting it", () => {
  const d = setup();
  const ch = "ch-000000000000000000000001";
  fact(d, "cf-000000000000000000000002", "Jen supplies the sample");
  d.prepare("UPDATE channel_facts SET party = 'client' WHERE id = ?").run("cf-000000000000000000000002");
  const change = logChange(d, { channelId: ch, kind: "fact", summary: "Client owns the sample", at: AT, ops: [{ table: "channel_facts", id: "cf-000000000000000000000002", before: { party: null } }] });
  d.prepare("UPDATE channel_facts SET party = 'me' WHERE id = ?").run("cf-000000000000000000000002");
  expect(undoChange(d, ch, change, AT).skipped).toBe(1);
  expect(d.prepare("SELECT party FROM channel_facts").get()).toEqual({ party: "me" });
});
