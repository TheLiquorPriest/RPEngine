// Realities on the pages' routes (plan §6.6): a chat of one reality offers one and reads as it always did, the scene's reality named or
// not; another reality is looked into, its state view, GM view and maps its own, and one who travelled is away where they left, with
// where they went; and an edit says the reality the page showed, refused unless the scene is in it and recorded there when it is. Every
// world, place and person here is invented.

import { describe, expect, test } from "bun:test";
import { RouteError } from "../../src/app";
import { shippedTexts } from "../../src/iface/index";
import { mapRoutes } from "../../src/iface/map/routes";
import { STARTER_WORLDS } from "../../src/packs/index";
import { playRoutes } from "../../src/play";
import { gmRoutes } from "../../src/play/gm-read";
import { TAP_DEFAULTS } from "../../src/play/settings";
import { hashJson } from "../../src/shared/hash";
import { isRecord, type JsonObject, type JsonValue } from "../../src/shared/json";
import { MAP_DEFAULTS } from "../../src/shared/map-config";
import { type ChangeInput, STORE_OPS } from "../../src/store/types";
import { callRoute } from "../app/call";
import { type Bed, CHAT, makeBed, USER, words } from "./bed";

const gmChange = (op: string, value: ChangeInput["value"]): ChangeInput => ({ lane: "engine", op, value, by: "gm", source: "gm" });

/** The route of `list` at `path`, typed as itself. */
function routeAt<R extends { path: string }, P extends R["path"]>(list: readonly R[], path: P): Extract<R, { path: P }> {
  const found = list.find((r): r is Extract<R, { path: P }> => r.path === path);
  if (found === undefined) throw new Error(`no route ${path}`);
  return found;
}

/** The routes the pages read and write by, over the bed's store. */
function routesOf(bed: Bed) {
  const play = playRoutes(bed.service);
  const gm = gmRoutes({ store: bed.store, settings: async () => ({ dueItems: 50, editOps: 64, taps: TAP_DEFAULTS, map: MAP_DEFAULTS }), texts: () => shippedTexts(), writeChatSetting: async () => {} });
  const maps = mapRoutes({ store: bed.store, writes: bed.writes, live: bed.live, config: async () => MAP_DEFAULTS });
  return {
    realities: routeAt(play, "/api/v1/chats/:chat/realities"),
    taps: routeAt(play, "/api/v1/chats/:chat/taps"),
    part: routeAt(gm, "/api/v1/chats/:chat/gm/parts/:part"),
    grid: routeAt(maps, "/api/v1/chats/:chat/maps/:place"),
    moves: routeAt(maps, "/api/v1/chats/:chat/maps/:place/moves"),
    keep: routeAt(gm, "/api/v1/chats/:chat/made/keep"),
  };
}

/** The entries of a GM part's answer, as the page reads them. */
function entriesOf(answer: JsonValue): JsonObject[] {
  const value = isRecord(answer) ? answer.value : undefined;
  return Array.isArray(value) ? value.filter((v): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v)) : [];
}

/**
 * The chat plays an invented town, and a second reality is opened from another stored world (the same town, with neither the point of
 * view nor anything theirs or tied to them), where the point of view travels.
 */
async function twoRealities(bed: Bed) {
  const { doc } = await bed.plays("fantasy_town");
  const town = STARTER_WORLDS.fantasy_town?.("mirror_town", "Mirror Town");
  if (town === undefined) throw new Error("no starter town");
  const theirs = new Set([doc.pov]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [id, e] of Object.entries(town.entities)) {
      if (theirs.has(id) || !((e.relations ?? []).some((r) => theirs.has(r.to)) || (typeof e.fields?.owner === "string" && theirs.has(e.fields.owner)))) continue;
      theirs.add(id);
      grew = true;
    }
  }
  const mirror = { ...town, entities: Object.fromEntries(Object.entries(town.entities).filter(([id]) => !theirs.has(id))) };
  const revision = hashJson(mirror);
  const s = bed.store.user(USER);
  await bed.writes.run(() => s.putWorld(revision, mirror));
  const at = doc.entities[doc.pov]?.fields?.place;
  if (typeof at !== "string") throw new Error("the point of view stands nowhere");
  await bed.writes.run(() => s.record(s.writeTarget({ chat: CHAT }), [gmChange(STORE_OPS.realityOpen, { name: "The Mirror", world: { id: mirror.id, revision } })]));
  await bed.writes.run(() => s.record(s.writeTarget({ chat: CHAT }), [gmChange(STORE_OPS.travel, { who: doc.pov, from: "r1", to: "r2", at })]));
  return { doc, mirror, revision, at };
}

describe("a chat of one reality", () => {
  test("offers one reality, the scene's, and reads as it always did whether the page names it or not", async () => {
    const bed = await makeBed();
    const { doc } = await bed.plays("fantasy_town");
    await bed.turn();
    const routes = routesOf(bed);
    expect((await callRoute(routes.realities, { params: { chat: CHAT }, user: USER })).realities).toEqual([{ id: "r1", name: doc.name, world: doc.name, scene: true }]);
    expect(await bed.state({ reality: "r1" })).toEqual(await bed.state());
    expect("realities" in (await bed.state())).toBe(false);
    expect((await bed.state()).hud?.reality).toBeUndefined();
    const roster = async (query: Record<string, string>) => entriesOf(await callRoute(routes.part, { params: { chat: CHAT, part: "roster" }, query, user: USER }));
    const plain = await roster({});
    expect(plain.length).toBeGreaterThan(0);
    expect(await roster({ reality: "r1" })).toEqual(plain);
    expect(plain.filter((e) => "away" in e)).toEqual([]);
  });
});

describe("a chat of two realities", () => {
  test("each is looked into on its own: its state view, its GM view and its grids; one who travelled is away where they left, with where they went", async () => {
    const bed = await makeBed();
    const { doc, mirror, revision, at } = await twoRealities(bed);
    const routes = routesOf(bed);
    expect((await callRoute(routes.realities, { params: { chat: CHAT }, user: USER })).realities).toEqual([
      { id: "r1", name: doc.name, world: doc.name, scene: true },
      { id: "r2", name: "The Mirror", world: mirror.name, scene: false },
    ]);
    const there = await bed.state({ reality: "r2" });
    expect({ worldId: there.worldId, revision: there.revision }).toEqual({ worldId: mirror.id, revision });
    const scene = await bed.state();
    expect(scene.worldId).toBe(doc.id);
    // Each answer says how many realities the chat holds and the scene's, which the pages ask the list on.
    expect([scene.realities, there.realities]).toEqual([
      { count: 2, scene: "r1" },
      { count: 2, scene: "r1" },
    ]);
    const pov = async (query: Record<string, string>) => entriesOf(await callRoute(routes.part, { params: { chat: CHAT, part: "entities" }, query: { ...query, ids: doc.pov }, user: USER }))[0];
    const left = await pov({});
    expect({ away: left?.away, gone: left?.gone }).toEqual({ away: "r2", gone: true });
    const arrived = await pov({ reality: "r2" });
    expect({ away: arrived !== undefined && "away" in arrived, gone: arrived?.gone, place: arrived?.place }).toEqual({ away: false, gone: false, place: at });
    // A grid read in a reality the chat does not hold is refused, naming those it does.
    const unknown = await callRoute(routes.grid, { params: { chat: CHAT, place: at }, query: { reality: "r9" }, user: USER }).catch((error: unknown) => error);
    expect(unknown).toBeInstanceOf(RouteError);
    expect(unknown instanceof RouteError ? [unknown.status, unknown.message.includes("r2 (The Mirror)")] : null).toEqual([404, true]);
  });

  test("the HUD names the reality its values are of: the scene's, or the one looked into", async () => {
    const bed = await makeBed();
    const { doc } = await twoRealities(bed);
    expect((await bed.state()).hud?.reality).toEqual({ id: "r1", name: doc.name });
    expect((await bed.state({ reality: "r2" })).hud?.reality).toEqual({ id: "r2", name: "The Mirror" });
  });

  test("an edit says the reality the page showed: refused, with nothing recorded, unless the scene is in it, and recorded as the scene's when it is", async () => {
    const bed = await makeBed();
    const { doc } = await twoRealities(bed);
    const { taps } = routesOf(bed);
    const s = bed.store.user(USER);
    const before = (await s.ownerChanges(CHAT)).length;
    const edit = (reality: string) => callRoute(taps, { params: { chat: CHAT }, body: { kind: "edit", ops: [{ op: "set", at: "world", key: "lamps", as: "fact", value: "lit" }], reality }, user: USER });
    const refused = await edit("r2");
    expect({ applied: refused.applied, words: refused.words }).toEqual({ applied: false, words: words("reality_not_scene", { shown: "The Mirror", scene: doc.name }) });
    expect((await s.ownerChanges(CHAT)).length).toBe(before);
    const done = await edit("r1");
    expect({ applied: done.applied, words: done.words }).toEqual({ applied: true, words: "" });
    const made = (await s.ownerChanges(CHAT)).slice(before);
    expect(made.length).toBeGreaterThan(0);
    expect(made.every((c) => c.reality === "r1")).toBe(true);
  });

  test("a map's change and Keep in the world, sent for a reality the scene is not in, are refused with nothing recorded or answered", async () => {
    const bed = await makeBed();
    const { doc, at } = await twoRealities(bed);
    const { moves, keep } = routesOf(bed);
    const s = bed.store.user(USER);
    const before = (await s.ownerChanges(CHAT)).length;
    const refusal = (error: unknown) => (error instanceof RouteError ? error.status : error);
    expect(await callRoute(moves, { params: { chat: CHAT, place: at }, body: { who: doc.pov, square: [1, 1], reality: "r2" }, user: USER }).catch(refusal)).toBe(409);
    expect((await s.ownerChanges(CHAT)).length).toBe(before);
    const kept = (reality: string) => callRoute(keep, { params: { chat: CHAT }, body: { draft: { entities: {}, places: {} }, things: [], places: [], reality }, user: USER });
    expect(await kept("r2").catch(refusal)).toBe(409);
    expect(await kept("r1")).toMatchObject({ ops: [] });
  });
});
