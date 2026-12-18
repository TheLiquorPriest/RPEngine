// The Assistant's `worlds` family: a talk of a chat and a talk of no chat are each offered the worlds tools, and each calls what the Build
// pages' routes call: his worlds and the starters, a world made, imported and exported, its draft read and written by a patch at the
// version read, checked, committed, discarded and restored, a world attached to a chat, a chat moved on to a later revision and moved back,
// a world deleted, and Build's jobs with their proposals applied to the draft. A talk of no chat reads the stored world it names through
// the world tools' reads. Played through the stand-in Lumiverse. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { CHARACTER, CHAT, openTurnBed, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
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

/** One page route's answer. */
async function page<T = JsonObject>(b: TurnBed, method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; body: T }> {
  return await b.page<T>(method, path, body);
}

const NAMES = ["worlds_list", "starters_list", "world_create", "world_import", "world_export", "world_draft_read", "world_draft_edit", "world_check", "world_changes", "world_draft_commit", "world_draft_discard", "world_draft_restore", "world_delete", "world_chats", "world_attach", "chat_upgrade", "chat_upgrade_undo", "build_job_start", "build_jobs_list", "build_job_read", "build_job_apply", "build_job_cancel", "build_job_dismiss"];

test("a talk of a chat and a talk of no chat each find the worlds tools, and a talk of no chat is given the world reads and none of the world writes", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of NAMES) expect({ name, family: offer.family(name) }).toEqual({ name, family: "worlds" });
  }
  // The world family's reads serve a stored world with no chat; its writes and its chat's own reads are not offered there.
  const none = await talkOffer(b, TALK_OF_NONE);
  for (const name of ["world_read", "world_shape", "world_status", "world_history"]) expect(none.names).toContain(name);
  for (const name of ["world_put", "world_set", "world_patch", "world_remove", "world_commit", "world_discard", "world_restore", "world_upgrade", "world_made", "world_keep"]) expect(none.names).not.toContain(name);
});

test("starters_list, worlds_list and world_create give what the Worlds page gives, and a world is made blank or from a starter", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_NONE);

  const starters = await offer.call("starters_list");
  expect(starters?.error).toBeUndefined();
  const route = await page<{ templates: { id: string }[] }>(b, "GET", "/api/v1/worlds/templates");
  expect(held(starters)).toEqual({ starters: route.body.templates as never });
  expect(linesOf(starters)).toEqual([`${route.body.templates.length} starter worlds; world_create takes one by its id.`]);

  expect(linesOf(await offer.call("worlds_list"))).toEqual(["The user has no world yet."]);
  const blank = await offer.call("world_create", { name: "The Rock" });
  expect(blank?.error).toBeUndefined();
  const id = String(held(blank).world);
  expect(linesOf(blank)[0]).toStartWith(`The world The Rock (${id}) is made, at its first revision `);
  expect(receiptOf(blank)).toEqual({ changed: [`world:${id}`], changes: [] });
  const starter = route.body.templates[0]!.id;
  const from = await offer.call("world_create", { name: "The Fen", starter });
  expect(linesOf(from)[0]).toContain("from the starter");

  const listed = await offer.call("worlds_list");
  const worlds = await page(b, "GET", "/api/v1/worlds");
  expect(held(listed)).toEqual({ worlds: worlds.body.worlds as never });
  expect(linesOf(listed)).toEqual(["2 worlds, by name; the data gives each with its id, head and revisions."]);

  const unknown = await offer.call("world_create", { name: "The Moor", starter: "no-such-starter" });
  expect(unknown?.error).toBe(true);
  expect(linesOf(unknown)[0]).toStartWith("RPE did not do it, and nothing was changed: ");
  expect(receiptOf(unknown)).toBeUndefined();
}, 30_000);

test("world_draft_read and world_draft_edit write the draft by a patch at the version read, and a draft that moved on is told as it stands and never overwritten", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_NONE);
  const id = String(held(await offer.call("world_create", { name: "The Rock" })).world);

  const read = await offer.call("world_draft_read", { world: id });
  expect(read?.error).toBeUndefined();
  const route = await page<{ version: number; base: string | null; stored: boolean }>(b, "GET", `/api/v1/worlds/${id}/draft`);
  expect(held(read)).toMatchObject({ world: id, draft: { version: route.body.version, base: route.body.base, stored: false }, behind: false, lint: { errors: 0 } });
  expect(linesOf(read)).toEqual([`The draft of ${id} is at version 0, the same as the head. Its checks are in the data.`]);

  const edited = await offer.call("world_draft_edit", { world: id, ops: [{ op: "replace", path: "/name", value: "The Rock II" }], version: 0 });
  expect(edited?.error).toBeUndefined();
  expect(linesOf(edited)).toEqual([`The draft of ${id} took the patch of 1 operation, and is at version 1. Its checks are in the data.`]);
  expect(held(edited)).toMatchObject({ world: id, draft: { version: 1, stored: true } });
  expect(receiptOf(edited)).toEqual({ changed: [`world:${id}:draft`], changes: [] });
  const now = await page<{ draft: { name: string }; version: number }>(b, "GET", `/api/v1/worlds/${id}/draft`);
  expect([now.body.draft.name, now.body.version]).toEqual(["The Rock II", 1]);

  // A write on the version it read before is not written: the draft is told as it stands.
  const stale = await offer.call("world_draft_edit", { world: id, ops: [{ op: "replace", path: "/name", value: "The Rock III" }], version: 0 });
  expect(stale?.error).toBe(true);
  expect(linesOf(stale)).toEqual([`The draft of ${id} has moved on: it is at version 1 now, and nothing of the write was kept. Its state is in the data; read what changed, and write again on it.`]);
  expect(held(stale)).toMatchObject({ draft: { version: 1 } });
  expect(receiptOf(stale)).toBeUndefined();
  expect((await page<{ draft: { name: string } }>(b, "GET", `/api/v1/worlds/${id}/draft`)).body.draft.name).toBe("The Rock II");

  // With no version named, the write is made on the draft as it stands; one the world's rules refuse leaves the draft as it was.
  const plain = await offer.call("world_draft_edit", { world: id, ops: [{ op: "replace", path: "/name", value: "The Rock III" }] });
  expect(plain?.error).toBeUndefined();
  const refused = await offer.call("world_draft_edit", { world: id, ops: [{ op: "remove", path: "/no/such/member" }] });
  expect(refused?.error).toBe(true);
  expect(linesOf(refused)[0]).toStartWith("RPE did not do it, and nothing was changed: ");
  expect((await page<{ draft: { name: string } }>(b, "GET", `/api/v1/worlds/${id}/draft`)).body.draft.name).toBe("The Rock III");
  const unfinished = await offer.call("world_draft_edit", { world: id, ops: [] });
  expect(linesOf(unfinished)).toEqual(["Nothing was changed: give ops as a list of patch operations, each an object with op and path."]);
  expect((await offer.call("world_draft_read", {}))?.error).toBe(true);
  expect(linesOf(await offer.call("world_draft_read", {}))).toEqual(["No world is named, and this thread's chat plays none: name one with world."]);
}, 30_000);

test("world_check, world_changes, world_draft_commit, world_draft_discard and world_draft_restore do what Build's do, each at the version it names", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_NONE);
  const id = String(held(await offer.call("world_create", { name: "The Rock" })).world);
  const first = (await page<{ revision: string }>(b, "GET", `/api/v1/worlds/${id}`)).body.revision;
  await offer.call("world_draft_edit", { world: id, ops: [{ op: "replace", path: "/name", value: "The Rock II" }], version: 0 });

  const checked = await offer.call("world_check", { world: id, draft: true });
  expect(held(checked)).toMatchObject({ world: id, lint: { errors: 0 } });
  const route = await page<{ lint: unknown[] }>(b, "GET", `/api/v1/worlds/${id}/lint`);
  expect((held(await offer.call("world_check", { world: id })).lint as JsonObject).issues).toEqual(route.body.lint as never);
  expect(linesOf(checked)[0]).toStartWith(`The draft of ${id} has 0 errors`);

  const changes = await offer.call("world_changes", { world: id });
  const viaPage = await page(b, "GET", `/api/v1/worlds/${id}/changes`);
  expect(held(changes)).toEqual({ world: id, changes: viaPage.body as never });

  // A commit on a stale version is not made; on the version read it is, and the head moves.
  const stale = await offer.call("world_draft_commit", { world: id, note: "Too early", version: 0 });
  expect(stale?.error).toBe(true);
  expect((await page<{ revision: string }>(b, "GET", `/api/v1/worlds/${id}`)).body.revision).toBe(first);
  const committed = await offer.call("world_draft_commit", { world: id, note: "Renamed the rock", version: 1 });
  expect(committed?.error).toBeUndefined();
  const second = String(held(committed).committed);
  expect(linesOf(committed)).toEqual([`The draft of ${id} is committed as revision ${second}, its head now. A chat plays it only when it is moved on.`]);
  expect(receiptOf(committed)).toEqual({ changed: [`world:${id}`, `revision:${second}`], changes: [] });
  const after = await page<{ revision: string; history: { revision: string; note?: string; source: string }[] }>(b, "GET", `/api/v1/worlds/${id}`);
  expect(after.body.revision).toBe(second);
  expect(after.body.history.at(-1)).toMatchObject({ revision: second, note: "Renamed the rock", source: "agent" });

  // A change made and thrown away, then the first revision brought back into the draft.
  await offer.call("world_draft_edit", { world: id, ops: [{ op: "replace", path: "/name", value: "Not kept" }] });
  const read = held(await offer.call("world_draft_read", { world: id }));
  const version = (read.draft as JsonObject).version as number;
  const stalely = await offer.call("world_draft_discard", { world: id, version: version - 1 });
  expect(stalely?.error).toBe(true);
  const discarded = await offer.call("world_draft_discard", { world: id, version });
  expect(discarded?.error).toBeUndefined();
  expect(linesOf(discarded)[0]).toStartWith(`The draft of ${id} is discarded: the world is at its head again`);
  const back = await page<{ draft: { name: string }; stored: boolean }>(b, "GET", `/api/v1/worlds/${id}/draft`);
  expect([back.body.draft.name, back.body.stored]).toEqual(["The Rock II", false]);

  const restored = await offer.call("world_draft_restore", { world: id, revision: first });
  expect(restored?.error).toBeUndefined();
  expect(linesOf(restored)[0]).toStartWith(`The revision ${first} of ${id} is in the draft, at version `);
  expect((await page<{ draft: { name: string } }>(b, "GET", `/api/v1/worlds/${id}/draft`)).body.draft.name).toBe("The Rock");
  const unknown = await offer.call("world_draft_restore", { world: id, revision: "no-such-revision" });
  expect(unknown?.error).toBe(true);
}, 30_000);

test("world_export reads the export file in pieces, and world_import brings it in as a world of its own", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_NONE);
  const id = String(held(await offer.call("world_create", { name: "The Rock" })).world);

  const whole = (await page<{ file: JsonValue }>(b, "GET", `/api/v1/worlds/${id}/export`)).body.file;
  const text = JSON.stringify(whole);
  let got = "";
  let offset = 0;
  let pieces = 0;
  for (;;) {
    const piece = await offer.call("world_export", { world: id, offset });
    expect(piece?.error).toBeUndefined();
    const data = held(piece);
    expect(data.size).toBe(text.length);
    got += String(data.text);
    pieces += 1;
    if (data.next === null) break;
    offset = Number(data.next);
  }
  expect(got).toBe(text);
  expect(pieces).toBeGreaterThan(1);

  const imported = await offer.call("world_import", { file: whole as JsonObject });
  expect(imported?.error).toBeUndefined();
  const copy = String(held(imported).world);
  expect(copy).not.toBe(id);
  expect(held(imported).name).toBe("The Rock");
  expect(receiptOf(imported)).toEqual({ changed: [`world:${copy}`], changes: [] });
  expect((await page<{ worlds: { id: string }[] }>(b, "GET", "/api/v1/worlds")).body.worlds.map((w) => w.id).sort()).toEqual([id, copy].sort());
  expect(linesOf(await offer.call("world_import", {}))).toEqual(["Nothing was imported: give the world file as a JSON object in file."]);
  const bad = await offer.call("world_import", { file: { not: "a world" } });
  expect(bad?.error).toBe(true);
}, 30_000);

test("world_attach, world_chats, chat_upgrade and chat_upgrade_undo attach a world to a chat, move it on to a later revision after a preview, and take the move back; world_delete asks nothing of the service but the world", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const id = String(held(await offer.call("world_create", { name: "The Rock" })).world);

  const attached = await offer.call("world_attach", { world: id });
  expect(attached?.error).toBeUndefined();
  expect(linesOf(attached)[0]).toStartWith(`The world ${id} is attached to the chat ${CHAT} at revision `);
  expect(receiptOf(attached)).toEqual({ changed: [`chat:${CHAT}:world`], changes: [] });
  const first = String(held(attached).revision);
  // The thread's chat plays it now, so a tool that names no world works on it.
  expect(held(await offer.call("world_draft_read", {})).world).toBe(id);

  const chats = await offer.call("world_chats", { world: id });
  const viaPage = await page(b, "GET", `/api/v1/worlds/chats?world=${id}`);
  expect(held(chats)).toEqual({ chats: viaPage.body.chats as never, worlds: [{ world: id, name: "The Rock", chats: 1, behind: 0 }], unreadable: [] });
  expect(linesOf(chats)).toEqual([`1 chat plays the world The Rock (${id}); the data gives each.`]);

  // A later revision, and the chat behind it.
  await offer.call("world_draft_edit", { world: id, ops: [{ op: "replace", path: "/name", value: "The Rock II" }] });
  const second = String(held(await offer.call("world_draft_commit", { world: id, note: "Renamed" })).committed);
  expect(linesOf(await offer.call("world_chats", { world: id }))).toEqual([`1 chat plays the world The Rock II (${id}), 1 of them on an older revision than its head; the data gives each.`]);

  const preview = await offer.call("chat_upgrade", { to: second });
  expect(preview?.error).toBeUndefined();
  const previewed = await page(b, "GET", `/api/v1/chats/${CHAT}/upgrade?to=${second}`);
  expect(held(preview)).toEqual({ chat: CHAT, to: second, preview: previewed.body as never });
  expect(receiptOf(preview)).toBeUndefined();
  // Nothing moved: the chat still plays the first revision.
  expect(held(await offer.call("world_chats", { chat: CHAT })).chats).toMatchObject([{ chat: CHAT, revision: first, behind: true }]);

  const upgraded = await offer.call("chat_upgrade", { apply: true });
  expect(upgraded?.error).toBeUndefined();
  expect(held(upgraded)).toMatchObject({ chat: CHAT, revision: second, applied: true });
  expect(receiptOf(upgraded)).toEqual({ changed: [`chat:${CHAT}:revision`], changes: [] });
  const edit = String(held(upgraded).edit);
  expect(held(await offer.call("world_chats", { chat: CHAT })).chats).toMatchObject([{ chat: CHAT, revision: second, behind: false }]);

  const undone = await offer.call("chat_upgrade_undo", { edit });
  expect(undone?.error).toBeUndefined();
  expect(linesOf(undone)).toEqual([`The upgrade of the chat ${CHAT} is taken back: it goes to the revision it came from, from its next turn.`]);
  expect(held(await offer.call("world_chats", { chat: CHAT })).chats).toMatchObject([{ chat: CHAT, revision: first }]);
  const again = await offer.call("chat_upgrade_undo", { edit: "no-such-edit" });
  expect(again?.error).toBe(true);

  // A talk of no chat names the chat; a chat's world is never deleted for a call that names none.
  const none = await talkOffer(b, TALK_OF_NONE);
  expect(linesOf(await none.call("chat_upgrade", {}))).toEqual(["No chat is named, and this thread belongs to none: name one with chat."]);
  expect(linesOf(await offer.call("world_delete", {}))).toEqual(["No world is named, and this thread's chat plays none: name one with world."]);
  const deleted = await offer.call("world_delete", { world: id });
  expect(deleted?.error).toBeUndefined();
  expect(receiptOf(deleted)).toEqual({ changed: [`world:${id}`], changes: [] });
  expect((await page<{ worlds: unknown[] }>(b, "GET", "/api/v1/worlds")).body.worlds).toEqual([]);
  // The chat keeps its record and plays no world from then on.
  expect(linesOf(await offer.call("world_chats", { chat: CHAT }))).toEqual([`No world is played in the chat ${CHAT}: it plays none, or RPE holds no such chat.`]);
}, 30_000);

test("world_chats says how many chats play each world, and the count at the head of an answer that names no world is all of them: two worlds may share a name, and chats_list says how many chats play a world", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  // Two worlds of one name, and three chats: two play the first, one plays the second.
  const rock = String(held(await offer.call("world_create", { name: "The Rock" })).world);
  const other = String(held(await offer.call("world_create", { name: "The Rock" })).world);
  for (const id of ["chat-second", "chat-third"]) b.host.addChat({ id, user: USER, name: `The ${id}`, character: CHARACTER, messages: [{ id: `m-${id}`, role: "assistant", content: "The lamp turns." }] });
  for (const [world, chat] of [[rock, CHAT], [rock, "chat-second"], [other, "chat-third"]] as const) {
    const attached = await offer.call("world_attach", { world, chat });
    expect({ chat, said: attached?.error ? linesOf(attached) : [] }).toEqual({ chat, said: [] });
  }

  const all = await offer.call("world_chats", {});
  expect(linesOf(all)).toEqual(["3 chats play 2 of the user's worlds, all of them listed once with the world each plays; the data's `worlds` says how many play each world, and 3 is the total of those."]);
  const counted = (held(all).worlds as JsonObject[]).map((w) => [w.world, w.chats]).sort();
  expect(counted).toEqual([[rock, 2], [other, 1]].sort());
  expect(held(all).unreadable).toEqual([]);
  expect(linesOf(await offer.call("world_chats", { world: rock }))).toEqual([`2 chats play the world The Rock (${rock}); the data gives each.`]);
  expect(linesOf(await offer.call("world_chats", { world: "w_nobody" }))).toEqual(["No chat plays the world w_nobody."]);

  // The Chats page's list says how many of its chats play a world: the same three, by RPE's record.
  const listed = await offer.call("chats_list", {});
  expect(linesOf(listed)[0]).toContain("3 chats, ");
  expect(linesOf(listed)[0]).toContain("3 of them play a world (their `world` is true).");
}, 30_000);

test("the build_job tools start a job, list and read it, apply its proposals to the draft at the version read, cancel one running and dismiss one ended", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_NONE);
  const id = String(held(await offer.call("world_create", { name: "The Rock" })).world);

  // A job the engine runs alone: started, listed as the page lists it, read, and, ended, proposing nothing.
  const started = await offer.call("build_job_start", { world: id, kind: "check_world", days: 1 });
  expect(started?.error).toBeUndefined();
  const job = String(held(started).job);
  expect(receiptOf(started)).toEqual({ changed: [`build_job:${job}`], changes: [] });
  await b.until("the check to end", async () => (held(await offer.call("build_jobs_list", { world: id })).jobs as JsonObject[]).find((j) => j.job === job && j.status !== "running"));
  const listed = await offer.call("build_jobs_list", { world: id });
  const route = await page<{ jobs: { jobId: string; kind: string; status: string }[] }>(b, "GET", `/api/v1/build/jobs?world=${id}`);
  expect((held(listed).jobs as JsonObject[]).map((j) => [j.job, j.kind, j.status])).toEqual(route.body.jobs.map((j) => [j.jobId, j.kind, j.status]));
  const read = await offer.call("build_job_read", { world: id, job });
  expect(read?.error).toBeUndefined();
  expect(held(read).value).toMatchObject({ jobId: job, kind: "check_world" });
  const turns = await offer.call("build_job_read", { world: id, job, at: "/result/turns" });
  expect(turns?.error).toBeUndefined();
  expect(linesOf(await offer.call("build_job_read", { world: id, job, at: "/result/nowhere" }))).toEqual(["The job holds nothing at /result/nowhere."]);
  expect(linesOf(await offer.call("build_job_apply", { world: id, job }))).toEqual([`The job ${job} (check_world) proposes nothing to apply; build_job_read gives what it found.`]);
  expect(linesOf(await offer.call("build_job_read", { world: id, job: "no-such-job" }))).toEqual([`${id} keeps no job no-such-job; build_jobs_list lists what it keeps. A job that ended is kept with the last few, and one dismissed is gone.`]);

  // What the job home refuses, in its own words; and a kind there is none of.
  const bad = await offer.call("build_job_start", { world: id, kind: "playtest" });
  expect(bad?.error).toBe(true);
  expect(linesOf(bad)[0]).toStartWith("RPE did not do it, and nothing was changed: ");
  expect(linesOf(await offer.call("build_job_start", { world: id, kind: "no-such-kind" }))[0]).toStartWith("There is no job no-such-kind.");

  // A job that proposes: its proposals are kept with it as a model job leaves them, and applied as one write at the version read.
  const proposing = "job-proposing";
  const proposals = [
    { id: "p1", collection: "entities", key: "bram", value: { id: "bram", kind: "person", name: "Bram", tier: "principal", fields: {}, relations: [] }, source: "lore", confidence: 0.9 },
    { id: "p2", collection: "entities", key: "wren", value: { id: "wren", kind: "person", name: "Wren", tier: "principal", fields: {}, relations: [] }, source: "lore", confidence: 0.8, problems: ["Wren has no place."] },
  ];
  await b.app.writes.run((db) => db.run('INSERT INTO build_job ("user", id, kind, world, status, progress, input, result, at) VALUES ($1, $2, \'import_lore\', $3, \'done\', 1, \'{}\', $4, $5)', [USER, proposing, id, JSON.stringify({ proposals }), Date.now()]));
  const one = await offer.call("build_job_read", { world: id, job: proposing, at: "/result/proposals/0" });
  expect(held(one).value).toEqual(proposals[0] as never);
  expect(linesOf(await offer.call("build_jobs_list", { world: id }))).toEqual([`2 Build jobs of ${id}, oldest first; the data gives each.`]);

  const version = ((held(await offer.call("world_draft_read", { world: id })).draft as JsonObject).version as number);
  const stale = await offer.call("build_job_apply", { world: id, job: proposing, version: version + 5 });
  expect(stale?.error).toBe(true);
  expect(linesOf(stale)[0]).toStartWith(`The draft of ${id} has moved on`);
  expect(linesOf(await offer.call("build_job_apply", { world: id, job: proposing, proposals: ["p9"] }))).toEqual([`The job ${proposing} has no proposal p9; its proposals are in the data. Nothing was applied.`]);
  const applied = await offer.call("build_job_apply", { world: id, job: proposing, version });
  expect(applied?.error).toBeUndefined();
  // By default the proposals with no problems: p2 waits to be named.
  expect(held(applied)).toMatchObject({ world: id, job: proposing, applied: ["p1"] });
  expect(receiptOf(applied)).toEqual({ changed: [`world:${id}:draft`, `build_job:${proposing}`], changes: [] });
  const draft = await page<{ draft: { entities: Record<string, { name: string }> } }>(b, "GET", `/api/v1/worlds/${id}/draft`);
  expect(Object.keys(draft.body.draft.entities).sort()).toEqual(["bram", "you"]);
  const named = await offer.call("build_job_apply", { world: id, job: proposing, proposals: ["p2"] });
  expect(named?.error).toBeUndefined();
  expect(Object.keys((await page<{ draft: { entities: Record<string, unknown> } }>(b, "GET", `/api/v1/worlds/${id}/draft`)).body.draft.entities).sort()).toEqual(["bram", "wren", "you"]);

  // A job running is cancelled, and refused where it has ended; an ended one is forgotten, and a running one is not.
  const running = "job-running";
  await b.app.writes.run((db) => db.run('INSERT INTO build_job ("user", id, kind, world, status, progress, input, at) VALUES ($1, $2, \'refine\', $3, \'running\', 0.2, \'{}\', $4)', [USER, running, id, Date.now()]));
  expect(linesOf(await offer.call("build_job_apply", { world: id, job: running }))).toEqual([`The job ${running} is still running (20% done): apply its proposals once it ends.`]);
  const dismissRunning = await offer.call("build_job_dismiss", { job: running });
  expect(dismissRunning?.error).toBe(true);
  const cancelled = await offer.call("build_job_cancel", { job: running });
  expect(cancelled?.error).toBeUndefined();
  expect(receiptOf(cancelled)).toEqual({ changed: [`build_job:${running}`], changes: [] });
  expect((await offer.call("build_job_cancel", { job: running }))?.error).toBe(true);
  const dismissed = await offer.call("build_job_dismiss", { job: running });
  expect(dismissed?.error).toBeUndefined();
  expect(linesOf(dismissed)).toEqual([`The job ${running} is forgotten, with its result.`]);
  expect((await offer.call("build_job_dismiss", { job: running }))?.error).toBe(true);
}, 30_000);

test("a talk of no chat reads the stored world it names through the world tools' reads, and is told what they cannot do with no chat", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_NONE);
  const id = String(held(await offer.call("world_create", { name: "The Rock" })).world);
  await offer.call("world_draft_edit", { world: id, ops: [{ op: "replace", path: "/name", value: "The Rock II" }] });

  // The draft, a revision and the head's history, by the world named.
  const name = await offer.call("world_read", { world: id, at: "/name" });
  expect(name?.error).toBeUndefined();
  expect(held(name)).toMatchObject({ world: id, source: "draft", value: "The Rock II" });
  const head = (await page<{ revision: string }>(b, "GET", `/api/v1/worlds/${id}`)).body.revision;
  expect(held(await offer.call("world_read", { world: id, source: "revision", revision: head, at: "/name" }))).toMatchObject({ value: "The Rock" });
  const status = await offer.call("world_status", { world: id });
  expect(held(status)).toMatchObject({ world: id, head, stored: true, behind: false });
  expect(held(await offer.call("world_history", { world: id })).revisions).toMatchObject([{ revision: head, source: "create" }]);
  expect(held(await offer.call("world_shape", { world: id })).collections).toBeDefined();

  // What needs a chat's play, or no world named, is told as it is.
  const playing = await offer.call("world_read", { world: id, source: "playing" });
  expect(playing?.error).toBe(true);
  expect(linesOf(playing)).toEqual(["world_read read with source playing works on a chat's play, and this run belongs to no chat: read the draft or a revision of the world you name instead, or talk in a chat."]);
  const unnamed = await offer.call("world_read", { at: "/name" });
  expect(unnamed?.error).toBe(true);
  expect(linesOf(unnamed)).toEqual(["No world is named, and this chat plays none: name one with world."]);
  expect(linesOf(await offer.call("world_status", { world: "w_no-such-world" }))[0]).toBeDefined();
  expect((await offer.call("world_status", { world: "w_no-such-world" }))?.error).toBe(true);
}, 30_000);
