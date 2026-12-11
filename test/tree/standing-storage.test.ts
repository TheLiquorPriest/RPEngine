// A chat's standing sessions and shared windows against every prune the Storage page has: a chat with a closed scene's session, a
// standing session that has worked a stretch and has a payload waiting, a scene's window kept in the closed session's folder, and a
// window of the chat's own, played by RPH over the whole of RPE. With every setting keeping as little as it can, each prune there is
// runs, of the chat and of every chat, and Tidy now; then the standing session's record and both windows are whole, and a harness
// opened afresh on the data finds them. The owner's press on one window takes that window alone. Every name and text is invented.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { YAML } from "bun";
import { createHarness } from "rp-harness";
import type { Harness, PromptMessage, ReplySink, Scope } from "rp-harness/contract";
import { type KitHost, kitPlaySeed, type KitSeed } from "rp-harness/testing/kit";
import { type Answer, scriptedModel, scriptedSource } from "rp-harness/testing/rig";
import { dataPaths } from "../../src/app";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { CHATS_FOLDER, harnessReads, storeOwner, TreeChats, TreeSuggestions } from "../../src/tree/index";
import { planPrune, type PruneDeps, type PruneWhat } from "../../src/tree/prune";
import { rpeKitFactory } from "../turn/kit-host";

const calls = (call: string, args: Record<string, unknown>, id: string): Answer => ({ pieces: [{ call, args: args as never, id }] });
const reply = (text: string): Answer => ({ pieces: [{ text: `<reply>${text}</reply>` }] });
const words = (text: string): Answer => ({ pieces: [{ text }] });

const SINK: ReplySink = { progress: () => undefined, content: () => undefined, finish: () => undefined, error: () => undefined };
const PROMPT: PromptMessage[] = [
  { role: "system", content: "You are the narrator of a quiet harbor story." },
  { role: "user", content: "I count the boats from the quay.", name: "Tamsin" },
];

let place: string;
let seed: KitSeed;
let host: KitHost;
let harness: Harness;

/** A harness over a host made over the place, each kit definition answering from its script. */
async function open(scripts: Partial<Record<string, Answer[]>> = {}): Promise<void> {
  host = await rpeKitFactory(seed, place);
  const models = Object.fromEntries(["kit-chief", "kit-gm"].map((name) => [name, scriptedModel(scripts[name] ?? [], { contextWindow: 64_000, maxTokens: 4_000 })]));
  harness = createHarness(host.env, { models: scriptedSource(models, seed.scope.user) });
}

async function shut(): Promise<void> {
  await harness.close();
  await host.close();
}

async function turn(session: string, id: string, parent?: string): Promise<void> {
  const at = { ...seed.scope, session, turn: id };
  await host.plays?.turn(at, PROMPT, parent);
  await harness.answer({ scope: at, ...(parent !== undefined ? { parent } : {}), kind: "new", lead: "kit-chief", prompt: PROMPT, briefing: [], carry: "nothing", since: [] }, SINK, new AbortController().signal);
}

beforeAll(async () => {
  seed = await kitPlaySeed();
  place = await mkdtemp(join(tmpdir(), "rpe-standing-storage-"));
  await open({
    "kit-chief": [
      calls("window", { make: { name: "kit-shore", life: "scene", members: [{ who: "@kit-gm", as: "reader" }], parts: [{ name: "sky", text: "Kit sky: grey over the harbor." }] } }, "w-1"),
      calls("window", { make: { name: "kit-almanac", life: "chat", parts: [{ name: "tides", text: "Kit tides: two a day." }] } }, "w-2"),
      calls("say", { to: "@kit-gm", text: "Kit words: count the boats.", wait: true }, "s-1"),
      calls("say", { to: "@kit-gm", text: "Kit payload: the ferry is late.", wake: false }, "s-2"),
      reply("Three boats."),
      reply("The quay is quiet."),
    ],
    "kit-gm": [words("Kit ruling: three boats.")],
  });
  await turn("s-old", "t-1");
  await harness.sessions.close({ ...seed.scope, session: "s-old" }, { by: "user" });
  await turn("s-new", "t-2", "t-1");
  await shut();
}, 60_000);

afterAll(async () => {
  await rm(place, { recursive: true, force: true });
});

test("every prune there is passes over a standing session and the windows of a scene and of the chat, and a harness opened afresh finds them whole", async () => {
  const { user, chat } = seed.scope;
  await open();
  const paths = dataPaths(join(place, "rpe"));
  const db = openDatabase(paths.database, 5_000);
  const writes = new WriteQueue(db, 50);
  try {
    const chats = new TreeChats(db, writes, paths.files);
    const folders = chats.folders(user, chat);
    if (folders === null) throw new Error("The kit's chat was not placed.");
    const chatDisk = join(paths.files, CHATS_FOLDER, folders.character, folders.chat);
    // Every setting keeps as little as it can.
    const config = join(chatDisk, "RPE.yml");
    const doc = (existsSync(config) ? (YAML.parse(await readFile(config, "utf8")) as Record<string, unknown> | null) : null) ?? {};
    Object.assign(doc, { retention: { closedSessions: 0, turnFolders: 0, workspaceDays: 0 }, storage: { tidy: { emptyFolders: true } }, notes: { versionsKept: 0 }, suggestions: { decidedKept: 0 } });
    await writeFile(config, YAML.stringify(doc));
    const deps: PruneDeps = { files: paths.files, chats, backups: paths.backups, writes, now: () => Date.now() + 400 * 86_400_000, turning: () => false, ...harnessReads(harness), db, suggestions: new TreeSuggestions({ db, writes, now: Date.now }) };

    const gm = join(chatDisk, "rph.sqlite");
    const shore = join(chatDisk, "sessions", "s-old", "windows", "kit-shore", "record.jsonl");
    const almanac = join(chatDisk, "windows", "kit-almanac", "record.jsonl");
    for (const file of [gm, shore, almanac]) expect(existsSync(file)).toBe(true);
    const before = { shore: await readFile(shore, "utf8"), almanac: await readFile(almanac, "utf8") };

    const taken: string[] = [];
    const run = async (what: PruneWhat, of: string | null): Promise<void> => {
      const planned = await planPrune(deps, user, { what, chat: of });
      taken.push(...planned.items.map((i) => `${what}:${i.kind}:${i.path}`));
      await planned.take();
    };
    for (const what of ["turns", "closed-sessions", "sessions", "workspace", "empty-folders", "versions", "suggestions", "derived"] as const) await run(what, chat);
    for (const what of ["turns", "closed-sessions", "workspace", "empty-folders", "versions", "suggestions"] as const) await run(what, null);
    await run("tidy", null);
    await run("job-sessions", null);
    // The closed scene's session went (forgotten through RPH), its scene's windows aside; nothing of a standing session or of a window was ever planned.
    expect(taken.some((t) => t.startsWith("closed-sessions:session:") && t.endsWith("/sessions/s-old"))).toBe(true);
    expect(taken.filter((t) => t.includes("st-kit-gm") || t.includes("/windows"))).toEqual([]);
    // A living chat's folder and rows are not pruned whole.
    for (const what of ["chat", "rows"] as const) await expect(planPrune(deps, user, { what, chat })).rejects.toThrow("has not deleted");

    expect(existsSync(gm)).toBe(true);
    expect(await harness.sessions.get({ user, chat, session: "s-old" })).toBeUndefined();
    expect({ shore: await readFile(shore, "utf8"), almanac: await readFile(almanac, "utf8") }).toEqual(before);
  } finally {
    await writes.close();
    db.close();
    await shut();
  }

  // A harness opened afresh on the data finds the standing session's record and both windows.
  await open();
  try {
    const standing = await harness.sessions.standing(user, chat);
    expect(standing.map((s) => ({ key: s.key, session: s.session, stretches: s.stretches, waiting: s.waiting }))).toEqual([{ key: "kit-gm", session: "st-kit-gm", stretches: 1, waiting: { words: 0, payloads: 1 } }]);
    expect(standing[0]?.last?.words).toBe("Kit ruling: three boats.");
    const scene: Scope = { user, chat, session: "s-old" };
    expect((await harness.windows.read(scene, "kit-shore"))?.parts.map((p) => [p.name, p.versions.map((v) => v.text)])).toEqual([["sky", ["Kit sky: grey over the harbor."]]]);
    expect((await harness.windows.read({ user, chat, session: "s-new" }, "kit-almanac"))?.parts.map((p) => [p.name, p.versions.map((v) => v.text)])).toEqual([["tides", ["Kit tides: two a day."]]]);
  } finally {
    await shut();
  }
}, 120_000);

test("his press on one window takes that window alone, said before it goes; a backup copies the standing session's database through RPH", async () => {
  const { user, chat } = seed.scope;
  await open();
  const paths = dataPaths(join(place, "rpe"));
  const db = openDatabase(paths.database, 5_000);
  const writes = new WriteQueue(db, 50);
  try {
    const chats = new TreeChats(db, writes, paths.files);
    const deps: PruneDeps = { files: paths.files, chats, backups: paths.backups, writes, now: Date.now, turning: () => false, ...harnessReads(harness), db, suggestions: new TreeSuggestions({ db, writes, now: Date.now }) };
    const planned = await planPrune(deps, user, { what: "window", chat, name: "windows/kit-almanac/" });
    expect(planned.items.map((i) => [i.kind, i.path.split("/").slice(-2).join("/")])).toEqual([["window", "windows/kit-almanac"]]);
    expect(planned.files).toBeGreaterThan(0);
    await planned.take();
    // The chat's backups carry its chat database (holding its standing sessions) and any earlier stores: storeOwner names them cleanly, which RPH copies whole.
    const folders = chats.folders(user, chat);
    const chatDbOwner = folders === null ? null : storeOwner(`${CHATS_FOLDER}/${folders.character}/${folders.chat}/rph.sqlite`, user, chats.placed(user));
    expect(chatDbOwner).toEqual({ user, chat });
    if (chatDbOwner !== null) expect((await harness.sessions.copyStore(chatDbOwner, join(place, "chat-copy.sqlite"))).copied).toBe(true);
    const earlierOwner = folders === null ? null : storeOwner(`${CHATS_FOLDER}/${folders.character}/${folders.chat}/sessions/st-kit-gm/rph.sqlite`, user, chats.placed(user));
    expect<unknown>(earlierOwner).toEqual({ user, chat, session: "st-kit-gm", earlier: true });
    await expect(planPrune(deps, user, { what: "window", chat, name: "windows/kit-almanac/" })).rejects.toThrow("keeps no");
    expect(await harness.windows.read({ user, chat, session: "s-new" }, "kit-almanac")).toBeUndefined();
    expect((await harness.windows.read({ user, chat, session: "s-old" }, "kit-shore"))?.parts.length).toBe(1);
  } finally {
    await writes.close();
    db.close();
    await shut();
  }
}, 60_000);
