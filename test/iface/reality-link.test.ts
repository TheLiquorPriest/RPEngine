// `reality_link` (plan 3.2.2.4 §2.1.9): a reality of the chat linked to another stored world or revision, as one change of the call's
// turn; what that world does not define the kind of is named, stays, and is listed by `realities`; a world or revision not stored is
// answered with those there are, and nothing is recorded. Every world, place and person here is invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { HostTool, ToolResult } from "../../src/shared/host-contracts";
import type { JsonObject } from "rp-harness/contracts";
import { WriteQueue } from "../../src/app/database";
import { hashJson } from "../../src/shared/hash";
import type { WorldDoc } from "../../src/shared/world";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { inReality } from "../../src/store/realities";
import { openStore } from "../../src/store/store";
import { STORE_OPS } from "../../src/store/types";
import { type EngineDeps, engineTools, shippedTexts, stateScan } from "../../src/iface/index";
import { openTestPgDb } from "../helpers/pg-test";
import { inventedWorld, POV, registry } from "../store/fixtures";
import { dataOf, PORTS, texts, wordsFromFiles } from "./rig";

/** The Grey Vale: the Hollow Vale's places, and no kind of its own, so none of its characters is of a kind it defines. */
function greyWorld(): WorldDoc {
  return { ...inventedWorld(), id: "world-grey", name: "The Grey Vale", kinds: {} };
}

/** The Hollow Vale as it stands later: a Glass Hall built in Thornbury. */
function laterWorld(): WorldDoc {
  const w = inventedWorld();
  return { ...w, places: { ...w.places, glass_hall: { id: "glass_hall", name: "Glass Hall", parent: "thornbury", fields: {} } } };
}

const SOURCE = { from: "prose", message: "m-0001" };
const said = (r: ToolResult): string => texts(r).join("\n");

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** A chat of the Hollow Vale at its first turn, its world stored with two revisions, and the Grey Vale beside it. */
async function table() {
  const main = inventedWorld();
  const later = laterWorld();
  const grey = greyWorld();
  const byRevision = new Map([main, later, grey].map((d) => [hashJson(d), d]));
  const pg = await openTestPgDb();
  const { db } = pg;
  const store = openStore({ db, registry: registry(), worlds: (r: string) => byRevision.get(r), areas: [STORY_STORE_AREA] });
  const writes = new WriteQueue(db, 10);
  closers.push(async () => {
    await writes.close();
    store.close();
    await pg.close();
  });
  const s = store.user("user-a");
  await writes.run(() => s.createChat({ id: "chat-a", world: main.id, revision: hashJson(main) }));
  const turn = await writes.run(() => s.beginTurn({ chat: "chat-a", kind: "new" }));
  const stored = [
    { id: main.id, name: main.name, head: hashJson(later), loreBookId: null, revisions: [hashJson(main), hashJson(later)] },
    { id: grey.id, name: grey.name, head: hashJson(grey), loreBookId: null, revisions: [hashJson(grey)] },
  ];
  const deps: EngineDeps = { store: s, env: store.env, writes, files: shippedTexts(), search: stateScan, ...PORTS, worlds: { list: async () => stored } as unknown as EngineDeps["worlds"] };
  const tools = new Map<string, HostTool>((await engineTools(deps)).map((t) => [t.name, t]));
  let calls = 0;
  const call = async (name: string, args: JsonObject): Promise<ToolResult> => {
    const tool = tools.get(name);
    if (tool === undefined) throw new Error(`no tool ${name}`);
    return tool.run(args, { scope: { user: "user-a", chat: "chat-a", session: "s-1", turn: turn.id }, agent: { id: "gm-1", definition: "gm", parent: "author-1" }, run: "run-1", callId: `call-${++calls}`, signal: new AbortController().signal, right: "yes", onUpdate: () => undefined });
  };
  return { s, turn, call, state: async () => (await s.stateAt(turn.id)).state, main: hashJson(main), later: hashJson(later), grey: hashJson(grey) };
}

describe("reality_link", () => {
  test("links a reality to its world's newest revision by default, as one change of the turn, and the call's reality alone", async () => {
    const t = await table();
    await t.call("reality_open", { name: "As it was", world: "world-grey", source: SOURCE });
    const r = await t.call("reality_link", { reality: "As it was", world: "The Hollow Vale", source: SOURCE });
    wordsFromFiles(r);
    expect(r.error).toBeUndefined();
    expect(said(r)).toContain(`As it was [r2] is linked to the world The Hollow Vale [world-thornbury] at revision ${t.later}, its newest: from now on its state is read against that world.`);
    expect(dataOf(r).reality).toEqual({ id: "r2", name: "As it was", world: { id: "world-thornbury", name: "The Hollow Vale" }, revision: t.later });
    const last = (await t.s.changes(t.turn.id)).at(-1);
    expect([last?.op, last?.applied, last?.value]).toEqual([STORE_OPS.realityLink, true, { id: "r2", world: { id: "world-thornbury", revision: t.later } }]);
    expect(inReality(await t.state(), "r2")?.world.revision).toBe(t.later);
    expect((await t.state()).world.revision).toBe(t.main);
    // Linked again to what it is read against, nothing is recorded.
    const again = await t.call("reality_link", { reality: "r2", world: "world-thornbury", revision: t.later, source: SOURCE });
    expect(said(again)).toContain("already: nothing was recorded.");
    expect((await t.s.changes(t.turn.id)).length).toBe(2);
    // Named, a revision of the world: the older one.
    await t.call("reality_link", { reality: "r2", world: "world-thornbury", revision: t.main, source: SOURCE });
    expect(inReality(await t.state(), "r2")?.world.revision).toBe(t.main);
  });

  test("what the world does not define the kind of is named, stays, and realities lists it as not applying", async () => {
    const t = await table();
    await t.call("reality_open", { name: "Home again", world: "The Hollow Vale", source: SOURCE });
    const r = await t.call("reality_link", { reality: "Home again", world: "The Grey Vale", source: SOURCE });
    wordsFromFiles(r);
    expect(r.error).toBeUndefined();
    expect(said(r)).toContain("The world defines no kind character, so ");
    expect(said(r)).toContain("Wren [wren]");
    expect((dataOf(r).not_applying as JsonObject).things).toContain(POV);
    expect(inReality(await t.state(), "r2")?.world.entities[POV]?.kind).toBe("character");
    const listed = dataOf(await t.call("realities", {})).realities as JsonObject[];
    expect(listed[1]).toMatchObject({ id: "r2", world: { id: "world-grey", name: "The Grey Vale" }, not_applying: { kinds: "character" } });
    // Listed where he looks: the agent's link carries its report.
    const link = (await t.s.changes(t.turn.id)).at(-1);
    expect((await t.s.unsettledOf("chat-a", t.turn.id)).find((u) => u.change.id === link?.id)?.why).toContain("reported");
  });

  test("the chat's own reality, a world or a revision not stored, or no reality named, is answered and nothing is recorded", async () => {
    const t = await table();
    for (const args of [{ world: "The Grey Vale" }, { world: "The Hollow Vale", revision: t.later }] as JsonObject[]) {
      const own = await t.call("reality_link", { reality: "r1", ...args, source: SOURCE });
      expect(own.error).toBe(true);
      expect(said(own)).toContain("The Hollow Vale [r1] is the chat's own reality: it follows the chat's world, which the player moves in Build. To play another world or revision, open a reality from it with reality_open. Nothing was changed.");
      wordsFromFiles(own);
    }
    await t.call("reality_open", { name: "As it was", world: "world-grey", source: SOURCE });
    const none = await t.call("reality_link", { reality: "r2", world: "The Lost Vale", source: SOURCE });
    expect(none.error).toBe(true);
    expect(said(none)).toContain("There is no stored world The Lost Vale. There are: The Hollow Vale [world-thornbury], The Grey Vale [world-grey].");
    wordsFromFiles(none);
    const old = await t.call("reality_link", { reality: "r2", world: "The Grey Vale", revision: "no-such-revision", source: SOURCE });
    expect(old.error).toBe(true);
    expect(said(old)).toContain(`The world The Grey Vale [world-grey] has no revision no-such-revision. Its newest: ${t.grey}.`);
    wordsFromFiles(old);
    const bare = await t.call("reality_link", { world: "The Grey Vale", source: SOURCE });
    expect(bare.error).toBe(true);
    expect(said(bare)).toContain("This call needs reality.");
    expect((await t.s.changes(t.turn.id)).map((c) => c.op)).toEqual([STORE_OPS.realityOpen]);
  });
});
