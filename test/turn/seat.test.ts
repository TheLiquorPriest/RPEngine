// RPE on RPH's seat (RPH build 2, pi durable): each root session's database in its session's own
// folder. A chat whose scene an earlier build opened, keeping it in its file, plays its next turn on
// the seat, and that file is never written again. Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BackupMadeReply } from "../../src/shared/api";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(options: TurnBedOptions): Promise<TurnBed> {
  const b = await openTurnBed({ legacyAuthor: true, ...options });
  beds.push(b);
  return b;
}

/** Every file under `dir`, by its path from it. */
async function filesUnder(dir: string): Promise<string[]> {
  const found = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return found.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).sort();
}

describe("RPE on RPH's seat", () => {
  test("a chat running with seat: false plays consecutive turns cleanly in memory without writing a chat database on disk", async () => {
    const b = await bed({ earlierBuild: true, answers: [replying("The keeper nods at the stairs."), replying("Gulls wheel over the lamp room.")] });
    b.host.send(CHAT, "I climb to the lamp room.");
    const first = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(first.error).toBeNull();
    expect(first.reply?.content).toBe("The keeper nods at the stairs.");
    await settledTurn(b, first.generationId!);

    const folders = b.turns.chats.folders(USER, CHAT)!;
    const chatDisk = join(b.app.paths.files, "chats", folders.character, folders.chat);
    expect(await filesUnder(chatDisk)).not.toContain("rph.sqlite");

    b.host.send(CHAT, "I ask about the birds.");
    const second = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(second.error).toBeNull();
    expect(second.reply?.content).toBe("Gulls wheel over the lamp room.");
    expect(await settledTurn(b, second.generationId!)).toMatchObject({ status: "done" });
    expect(await filesUnder(chatDisk)).not.toContain("rph.sqlite");

    const listed = await b.turns.harness.sessions.list(USER, CHAT);
    expect(listed.sessions.map((s) => ({ state: s.state, turns: s.turns }))).toEqual([{ state: "open", turns: 2 }]);
  });

  test("a chat with an earlier build's session file plays its next turn into its chat database, and the file stays byte for byte as it was", async () => {
    const b = await bed({ answers: [replying("The keeper nods at the stairs."), replying("Gulls wheel over the lamp room.")] });
    b.host.send(CHAT, "I climb to the lamp room.");
    const first = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(first.error).toBeNull();
    await settledTurn(b, first.generationId!);

    // Simulate an earlier build's per-session database kept beside the chat DB by copying rph.sqlite into sessions/<session>/rph.sqlite before restart.
    const folders = b.turns.chats.folders(USER, CHAT)!;
    const beforeDisk = join(b.app.paths.files, "chats", folders.character, folders.chat);
    const [session] = await readdir(join(beforeDisk, "sessions"));
    const beforeFile = join(beforeDisk, "sessions", session!, "rph.sqlite");
    await b.turns.harness.sessions.copyStore({ user: USER, chat: CHAT }, beforeFile);
    const before = await readFile(beforeFile);

    await b.restart();
    const chatDisk = join(b.app.paths.files, "chats", folders.character, folders.chat);
    const sessions = join(chatDisk, "sessions");
    const earlierFile = join(sessions, session!, "rph.sqlite");
    b.host.send(CHAT, "I ask about the birds.");
    const second = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(second.error).toBeNull();
    expect(second.reply?.content).toBe("Gulls wheel over the lamp room.");
    const secondTurn = await settledTurn(b, second.generationId!);
    expect(secondTurn).toMatchObject({ status: "done" });

    // The chat's database sits at chat root, no trace.jsonl is written for durable turns, while the earlier per-session database stays byte-for-byte untouched.
    expect(await filesUnder(chatDisk)).toContain("rph.sqlite");
    const held = await filesUnder(join(sessions, session!));
    const secondFolder = held.filter((f) => /^turns\/turn-2-[^/]+\//.test(f));
    expect(secondFolder.some((f) => f.endsWith("/trace.jsonl"))).toBe(false);
    expect(Buffer.compare(await readFile(earlierFile), before)).toBe(0);

    // Full trace and agent traffic for the durable turn come back through both `trace.records` and the turn's API route.
    const scope = { user: USER, chat: CHAT, session: session!, turn: secondTurn.id };
    const records = await b.turns.trace.records(scope);
    expect(records.some((r) => r.event.kind === "call_ended" && r.event.text.includes("Gulls wheel over the lamp room."))).toBe(true);
    const page = await b.page<{ trace: { event: { kind: string; text?: string } }[] }>("GET", `/api/v1/chats/${CHAT}/turns/${secondTurn.id}`);
    expect(page.status).toBe(200);
    expect(page.body.trace.some((r) => r.event.kind === "call_ended" && r.event.text?.includes("Gulls wheel over the lamp room."))).toBe(true);

    const listed = await b.turns.harness.sessions.list(USER, CHAT);
    expect(listed.sessions.map((s) => ({ id: s.id, state: s.state, turns: s.turns }))).toEqual([{ id: session!, state: "open", turns: 2 }]);
  });

  test("a turn RPE stopped during, inside a tool call that waits for his word, ends interrupted with its record whole, and the chat's next turn plays on the seat", async () => {
    const b = await bed({
      global: "permissions:\n  engine: confirm\n",
      answers: [{ pieces: [{ text: "<intent>Two hours go by.</intent>" }, { call: "world_apply", args: { operations: [{ op: "pass_time", minutes: 120, source: { from: "prose" } }] } }] }, replying("The lamp turns over the dark sea.")],
    });
    b.host.send(CHAT, "I wait two hours.");
    const cut = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    // The engine's write waits for his word: RPE stops there, inside the tool call.
    const waiting = await b.until("the write to wait for his word", () => b.turns.approvals.waitingIn(USER, CHAT)[0]);
    expect(waiting.tool).toBe("world_apply");
    const turn = b.turns.runs.ofChat(USER, CHAT)[0]!.turn;
    await b.restart();
    expect((await cut).error).not.toBeNull();

    // The turn it was in ended interrupted, its run failed and its record kept.
    expect(b.turns.marks.ofTurn(USER, turn).map((m) => m.kind)).toContain("interrupted");
    expect(b.turns.runs.ofTurn(USER, turn).map((r) => r.status)).toEqual(["failed"]);
    expect(b.turns.store.user(USER).turn(turn)).not.toBeNull();

    // The chat's next turn plays, on the same scene's database.
    b.host.send(CHAT, "I look at the sea.");
    const next = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(next.error).toBeNull();
    expect(next.reply?.content).toBe("The lamp turns over the dark sea.");
    expect(await settledTurn(b, next.generationId!)).toMatchObject({ status: "done" });
  });

  test("a backup made while a turn's tool call is running holds that session's store, through RPH, sound and readable, and leaves nothing out", async () => {
    const b = await bed({
      global: "permissions:\n  engine: confirm\n",
      answers: [{ pieces: [{ text: "<intent>Two hours go by.</intent>" }, { call: "world_apply", args: { operations: [{ op: "pass_time", minutes: 120, source: { from: "prose" } }] } }] }],
    });
    b.host.send(CHAT, "I wait two hours.");
    void b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    // The engine's write waits for his word: the turn is inside its tool call, the chat's store held open by RPH's seat.
    await b.until("the write to wait for his word", () => b.turns.approvals.waitingIn(USER, CHAT)[0]);
    const folders = b.turns.chats.folders(USER, CHAT)!;
    const store = `files/chats/${folders.character}/${folders.chat}/rph.sqlite`;

    const plan = await b.page<{ skipped: unknown[] }>("GET", "/api/v1/backups/next");
    expect(plan.body.skipped).toEqual([]);
    const made = await b.page<BackupMadeReply>("POST", "/api/v1/backups");
    expect([made.status, made.body.skipped]).toEqual([200, []]);

    const files = await new Bun.Archive(await readFile(made.body.path)).files();
    expect([...files.keys()]).toContain(store);
    expect([...files.keys()].filter((k) => /-(?:wal|shm)$/.test(k))).toEqual([]);
    const copied = join(b.app.paths.backups, "store-read.sqlite");
    await writeFile(copied, (await files.get(store)?.bytes()) ?? new Uint8Array());
    const db = new Database(copied, { readonly: true });
    try {
      expect(db.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
      expect(db.query<{ n: number }, []>("SELECT count(*) AS n FROM sqlite_master").get()?.n).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  test("the Agents page's reads of a definition's tools answer on the seat for no chat as for a chat, after a turn was played", async () => {
    const b = await bed({ answers: [replying("The keeper trims the wick.")] });
    b.host.send(CHAT, "I watch the lamp.");
    await settledTurn(b, (await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET })).generationId!);
    for (const path of ["/api/v1/agents/author/tools", `/api/v1/agents/author/tools?chat=${CHAT}`]) {
      const read = await b.page<{ agent: string; declared: unknown[] }>("GET", path);
      expect([path, read.status, read.body.agent]).toEqual([path, 200, "author"]);
      expect(read.body.declared.length).toBeGreaterThan(0);
    }
  });
});
