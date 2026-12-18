// One who travels between realities, on the World page's tree (plan §6.6): in the reality they left they stay known, away, named with
// the reality they went to and drawn apart from those at the place they stood; in the one they reached they are there like anyone. They
// travel home, and it turns about. Every world, place and person here is invented.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import { STARTER_WORLDS } from "../../src/packs/index";
import type { WorldReply } from "../../src/shared/api";
import { hashJson } from "../../src/shared/hash";
import { type ChangeInput, STORE_OPS } from "../../src/store/types";
import { openStore } from "../../src/store";
import { turnRoutes, type TurnRoutesDeps } from "../../src/turn";
import { WORLD_START } from "../../src/ui/pages/world/read";
import { NodeTree } from "../../src/ui/pages/world/parts";
import { callRoute } from "../app/call";
import { elements, expand, textOf } from "../ui/vnodes";
import { CHAT, makeBed, USER } from "./bed";

const gmChange = (op: string, value: ChangeInput["value"]): ChangeInput => ({ lane: "engine", op, value, by: "gm", source: "gm" });

describe("one who travelled between realities, on the World page's tree", () => {
  test("is away in the reality left, named with where they went and apart from those at the place, and there in the one reached; home again, it turns about", async () => {
    const bed = await makeBed();
    const { doc } = await bed.plays("fantasy_town");
    // A second reality of another stored world: the same town with neither the point of view nor anything theirs or tied to them.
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
    const record = (change: ChangeInput) => bed.writes.run(() => s.record(s.writeTarget({ chat: CHAT }), [change]));
    await record(gmChange(STORE_OPS.realityOpen, { name: "The Mirror", world: { id: mirror.id, revision } }));

    // The world route reads only the store.
    // Register route listeners on a reader so unrelated background turn-end
    // lines are never scheduled against this test's partial turn service.
    const store = openStore({ db: bed.store.db, registry: bed.store.env.registry, worlds: bed.store.env.worlds });
    const route = turnRoutes({ turns: { store, files: {}, env: { log: {} } } } as unknown as TurnRoutesDeps).find((r) => r.path === "/api/v1/chats/:chat/world");
    if (route === undefined) throw new Error("RPE serves no world route");
    const place = `place:${at}`;
    const pov = `entity:${doc.pov}`;
    const tree = async (reality: string) => {
      const answer = (await callRoute(route, { params: { chat: CHAT }, query: { at: place, depth: "1", values: "none", reality }, user: USER })) as WorldReply;
      const byRef = new Map(answer.nodes.map((n) => [n.ref, n]));
      const drawn = expand(h(NodeTree, { node: byRef.get(place) as WorldReply["nodes"][number], byRef, root: true, query: { ...WORLD_START, at: place }, slots: {}, onQuery: () => undefined }));
      const awayFrom = elements(drawn).find((e) => "data-away-from" in e.props);
      return {
        away: byRef.get(pov)?.away ?? null,
        // Those drawn at the place, and those drawn apart from it, away, in the words the page shows.
        here: elements(drawn).filter((e) => typeof e.props["data-tree"] === "string" && e.props["data-tree"] !== place).map((e) => e.props["data-tree"]),
        apart: awayFrom === undefined ? null : textOf(awayFrom.props.children),
      };
    };

    await record(gmChange(STORE_OPS.travel, { who: doc.pov, from: "r1", to: "r2", at }));
    const left = await tree("r1");
    expect(left.away).toBe("The Mirror");
    expect(left.here).not.toContain(pov);
    expect(left.apart).toBe(`Away from here${doc.entities[doc.pov]?.name}away in The MirrorOpen`);
    const reached = await tree("r2");
    expect([reached.away, reached.here.includes(pov), reached.apart]).toEqual([null, true, null]);

    await record(gmChange(STORE_OPS.travel, { who: doc.pov, from: "r2", to: "r1", at }));
    const home = await tree("r1");
    expect([home.away, home.here.includes(pov), home.apart]).toEqual([null, true, null]);
    const there = await tree("r2");
    store.close();
    expect(there.away).toBe(doc.name);
    expect(there.here).not.toContain(pov);
    expect(there.apart).toContain(`away in ${doc.name}`);
  });
});
