// The Assistant's `storage` family: a talk of a chat and a talk of no chat are each offered the six tools; they read what the Storage
// page's routes read (the kinds, the chats, a chat's notes), say what a prune would take as a plan standing for exactly those places and
// take exactly that plan and nothing else (a plan that is not the tree's now is refused in RPE's words), list the backups with what a
// backup made now would hold and make one, and no answer, receipt or log line carries a key or a token. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ global: "", answers: [replying("The lamp burns low.")] });
  beds.push(b);
  return b;
}

/** A bed whose chat has played a turn, so that RPE keeps a folder for it. */
async function playedBed(): Promise<TurnBed> {
  const b = await bed();
  b.host.send(CHAT, "I light the lamp.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  await settledTurn(b, out.generationId!);
  return b;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The first data part of an answer, which is an object. */
function held(answer: ToolResult | undefined): JsonObject {
  const first = dataOf(answer)[0];
  if (!isObject(first)) throw new Error("the answer carried no data");
  return first;
}

/** What an answer's receipt says it changed: where the call's details have one. */
function receiptOf(answer: ToolResult | undefined): unknown {
  const details = answer?.details;
  return typeof details === "object" && details !== null && "receipt" in details ? details.receipt : undefined;
}

const FAMILY = ["storage_read", "storage_plan", "storage_tidy", "storage_prune", "backups_list", "backup_make"];

/** A backup file the backups folder holds, as `rpe backup` names one. */
async function backupFile(b: TurnBed, name: string, text: string): Promise<string> {
  const path = join(b.app.paths.backups, name);
  await writeFile(path, text);
  return path;
}

test("a talk of a chat and a talk of no chat are each offered the six tools of the storage family, and a turn's run is offered none", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of FAMILY) expect({ name, family: offer.family(name) }).toEqual({ name, family: "storage" });
  }
  expect((await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" })).names).not.toContain("storage_read");
});

test("storage_read gives what the Storage page's routes give: the kinds, a page of chats, and a chat's notes, which are the thread's chat by default", async () => {
  const b = await playedBed();
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const kinds = (await b.page<{ kinds: unknown[]; lastPrune: number | null }>("GET", "/api/v1/storage/kinds")).body;
  for (const args of [{}, { by: "kinds" }] as JsonObject[]) {
    const answer = await offer.call("storage_read", args);
    expect(answer?.error).toBeUndefined();
    expect(held(answer)).toEqual(JSON.parse(JSON.stringify(kinds)));
    expect(linesOf(answer)[0]).toStartWith(`${kinds.kinds.length} kinds RPE keeps, each with how many it holds`);
    expect(linesOf(answer)[0]).toEndWith("The user has not pruned yet; the tidy by itself has not run.");
  }

  // A chat not measured yet is measured meanwhile and shows its sizes at the next read: both read it once it is.
  const readChats = async () => (await b.page<{ chats: { measured: number | null }[]; next?: string | null; global: number; shipped: number; database: number }>("GET", "/api/v1/storage?limit=1")).body;
  await b.until("the chat's folder to be measured", async () => (await readChats()).chats[0]?.measured !== null);
  const chats = await readChats();
  expect(chats.chats).toHaveLength(1);
  const page = await offer.call("storage_read", { by: "chats", limit: 1 });
  expect(held(page)).toMatchObject({ chats: JSON.parse(JSON.stringify(chats.chats)), next: chats.next ?? null, global: chats.global, shipped: chats.shipped, database: expect.any(Number) });
  expect(linesOf(page)[0]).toStartWith("1 chat, each by its id (chats_list gives the names)");

  const notes = (await b.page<JsonObject>("GET", `/api/v1/storage/notes?chat=${CHAT}`)).body;
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const answer = await (await talkOffer(b, scope)).call("storage_read", { by: "notes", chat: CHAT });
    expect(held(answer)).toEqual({ chat: CHAT, ...notes });
  }
  expect(held(await offer.call("storage_read", { by: "notes" }))).toEqual({ chat: CHAT, ...notes });
  const needs = await (await talkOffer(b, TALK_OF_NONE)).call("storage_read", { by: "notes" });
  expect(needs?.error).toBe(true);
  expect(linesOf(needs)).toEqual(["Notes are a chat's: name the chat as `chat`, as chats_list gives its id. Nothing was read."]);
});

test("storage_plan says what a prune would take and removes nothing; storage_tidy takes exactly that plan, and a plan that is not the tree's is refused in RPE's words", async () => {
  const b = await bed();
  const stale = join(b.app.paths.files, "jobs", "sessions", "job-stale-lamp");
  await mkdir(stale, { recursive: true });
  const offer = await talkOffer(b, TALK_OF_NONE);

  const asked = (await b.page<{ plan: string; removed: boolean; files: number; bytes: number; items: JsonObject[] }>("POST", "/api/v1/storage-prune", { what: "tidy" })).body;
  expect(asked.removed).toBe(false);
  expect(asked.items).toContainEqual({ kind: "empty-folder", path: "jobs/sessions/job-stale-lamp", files: 0, bytes: 0 });

  const planned = await offer.call("storage_plan", { what: "tidy" });
  expect(planned?.error).toBeUndefined();
  expect(held(planned)).toEqual(asked as never);
  expect(linesOf(planned)).toEqual([`Pruning tidy would take ${asked.items.length} ${asked.items.length === 1 ? "place" : "places"}: 0 files, 0 bytes. Nothing was removed. The plan standing for exactly that is ${asked.plan}: the user is asked first, with these places before them, and the plan is given to storage_tidy, which takes exactly these places and nothing if the tree has changed since.`]);
  expect(receiptOf(planned)).toBeUndefined();
  expect(existsSync(stale)).toBe(true);

  // No plan, or the plan of something else: nothing is taken.
  const without = await offer.call("storage_tidy", {});
  expect(without?.error).toBe(true);
  expect(linesOf(without)[0]).toStartWith("A prune is taken only on a plan the user has seen.");
  const wrong = await offer.call("storage_tidy", { plan: "not-the-plan" });
  expect(wrong?.error).toBe(true);
  expect(linesOf(wrong)).toEqual(["RPE did not do it, and nothing was changed: What there is to prune has changed since you asked: ask again, and prune what that says."]);
  expect(existsSync(stale)).toBe(true);

  const tidied = await offer.call("storage_tidy", { plan: asked.plan });
  expect(tidied?.error).toBeUndefined();
  expect(held(tidied)).toMatchObject({ plan: asked.plan, removed: true, files: asked.files, bytes: asked.bytes, items: asked.items as never });
  expect(linesOf(tidied)[0]).toStartWith(`Tidied: ${asked.items.length} ${asked.items.length === 1 ? "place" : "places"}, 0 files and 0 bytes were taken, every kind by its setting, exactly what the plan said.`);
  expect(receiptOf(tidied)).toMatchObject({ changed: expect.arrayContaining(["empty-folder:1"]), changes: [] });
  expect(existsSync(stale)).toBe(false);

  // Asked again, the page's own route says there is nothing left to take, and so does the tool.
  const nothing = (await b.page<{ items: unknown[] }>("POST", "/api/v1/storage-prune", { what: "tidy" })).body;
  expect(nothing.items).toEqual([]);
  expect(linesOf(await offer.call("storage_plan", { what: "tidy" }))).toEqual(["Pruning tidy would take nothing now: nothing is past what is kept. Nothing was removed."]);
});

test("storage_prune takes a named backup on the plan the same call's storage_plan gave, and nothing where the backup changed since or the call is not planned; the page's refusals are RPE's words", async () => {
  const b = await bed();
  const name = "rpe-backup-20240101T000000Z.tar";
  const path = await backupFile(b, name, "an invented archive");
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const planned = await offer.call("storage_plan", { what: "backup", name });
  const plan = String(held(planned).plan);
  expect(held(planned)).toMatchObject({ removed: false, files: 1, bytes: 19, items: [{ kind: "backup", path: name, files: 1, bytes: 19 }] });
  expect(existsSync(path)).toBe(true);

  // Not named, not planned, the plan of another backup, a backup the folder does not hold, a prune that names no chat.
  expect(linesOf(await offer.call("storage_plan", {}))[0]).toStartWith("Say what is to be pruned, as `what`: one of turns, sessions, chat");
  expect(linesOf(await offer.call("storage_prune", { what: "backup", name }))[0]).toStartWith("A prune is taken only on a plan the user has seen.");
  expect(linesOf(await offer.call("storage_plan", { what: "backup", name: "rpe-backup-nothing-like-it.tar" }))).toEqual(["RPE did not do it, and nothing was changed: The backups folder holds no rpe-backup-nothing-like-it.tar."]);
  expect(linesOf(await offer.call("storage_plan", { what: "sessions" }))).toEqual(["RPE did not do it, and nothing was changed: Pruning sessions names the chat."]);

  // The backup changed since the plan: the plan no longer stands for it.
  await writeFile(path, "an invented archive, written to since");
  const stale = await offer.call("storage_prune", { what: "backup", name, plan });
  expect(stale?.error).toBe(true);
  expect(linesOf(stale)).toEqual(["RPE did not do it, and nothing was changed: What there is to prune has changed since you asked: ask again, and prune what that says."]);
  expect(existsSync(path)).toBe(true);

  const again = String(held(await offer.call("storage_plan", { what: "backup", name })).plan);
  const taken = await offer.call("storage_prune", { what: "backup", name, plan: again });
  expect(taken?.error).toBeUndefined();
  expect(linesOf(taken)).toEqual(["Pruned backup: 1 place, 1 file and 37 bytes were taken, exactly what the plan said. This cannot be taken back."]);
  expect(receiptOf(taken)).toEqual({ changed: ["backup:1"], changes: [] });
  expect(existsSync(path)).toBe(false);
  expect(((await b.page<{ items: { name: string }[] }>("GET", "/api/v1/backups")).body.items).map((i) => i.name)).not.toContain(name);
});

test("backups_list lists what the backups route lists with what a backup made now would hold, and backup_make makes the archive the route makes, and says so in its receipt", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_NONE);

  const none = await offer.call("backups_list");
  const route = (await b.page<{ folder: string; items: JsonObject[] }>("GET", "/api/v1/backups")).body;
  expect(route.items).toEqual([]);
  expect(held(none)).toMatchObject({ folder: route.folder, items: [], next: { name: expect.stringMatching(/^rpe-backup-.*\.tar$/), skipped: [] } });
  expect(linesOf(none)[0]).toStartWith("The backups folder holds no backup yet. A backup made now would be rpe-backup-");

  const made = await offer.call("backup_make");
  expect(made?.error).toBeUndefined();
  const data = held(made);
  const archive = String(data.name);
  expect(archive).toMatch(/^rpe-backup-.*\.tar$/);
  expect(data).toMatchObject({ path: join(b.app.paths.backups, archive), skipped: [] });
  expect(Number(data.bytes)).toBeGreaterThan(0);
  expect(receiptOf(made)).toEqual({ changed: [`backup:${archive}`], changes: [] });
  expect(existsSync(String(data.path))).toBe(true);
  expect(createHash("sha256").update(await readFile(String(data.path))).digest("hex")).toBe(data.sha256 as never);
  expect(linesOf(made)[0]).toStartWith(`Backup ${archive} is made: ${String(data.bytes)} bytes, the database and `);

  const after = (await b.page<{ folder: string; items: JsonObject[] }>("GET", "/api/v1/backups")).body;
  expect(after.items).toEqual([{ name: data.name, kind: "archive", bytes: data.bytes, at: expect.any(Number) }] as never);
  const listed = await offer.call("backups_list");
  expect(held(listed)).toMatchObject({ folder: after.folder, items: after.items as never });
  expect(linesOf(listed)[0]).toStartWith("1 file in the backups folder, newest first. A backup made now would be rpe-backup-");
});

test("no answer, receipt or line of the log carries the key RPE holds for its Lumiverse sign-in", async () => {
  const b = await playedBed();
  const signIn = (await b.app.secrets.read("lumiverse")) as { token?: string } | null;
  const token = signIn?.token ?? "";
  expect(token).not.toBe("");
  const name = "rpe-backup-20240202T000000Z.tar";
  await backupFile(b, name, "an invented archive");
  const before = b.logged.length;
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const said: ToolResult[] = [];
  const plan = String(held(await offer.call("storage_plan", { what: "backup", name })).plan);
  for (const [tool, args] of [
    ["storage_read", {}],
    ["storage_read", { by: "chats" }],
    ["storage_read", { by: "notes" }],
    ["storage_plan", { what: "tidy" }],
    ["storage_prune", { what: "backup", name, plan }],
    ["backups_list", {}],
    ["backup_make", {}],
  ] as const) {
    const answer = await offer.call(tool, args);
    expect(answer).toBeDefined();
    said.push(answer as ToolResult);
  }
  for (const answer of said) expect(JSON.stringify(answer)).not.toContain(token);
  expect(JSON.stringify(b.logged.slice(before))).not.toContain(token);
});
