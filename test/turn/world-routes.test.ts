// The World page's reads of the world state (plan §6.9, §6.8, §14): the Overview at the chat's head shows an edit of his made since
// the newest turn, where the turn's own does not; Between lists the changes along the path from one turn to another, or to the head;
// the search finds what `world_search` finds; Browse lists one sort of the tree, filtered and paged. Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { hashJson } from "../../src/shared/hash";
import type { ApiRoutes } from "../../src/shared/api";
import { replyProblems } from "../app/call";
import { inventedWorld, POV } from "../store/fixtures";
import { CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

type Overview = ApiRoutes["GET /api/v1/chats/:chat/state/overview"]["reply"];
type Between = ApiRoutes["GET /api/v1/chats/:chat/state/between"]["reply"];
type Search = ApiRoutes["GET /api/v1/chats/:chat/world/search"]["reply"];
type Kinds = ApiRoutes["GET /api/v1/chats/:chat/world/kinds/:kind"]["reply"];

/** His edit at the world's level, made between turns as a GM edit is. */
const EDIT = { lane: "engine", op: "store.value", value: { at: "world", key: "harbour_bell", value: "cracked" }, by: "player", source: "player" } as const;

async function played(b: TurnBed, words: string): Promise<string> {
  b.host.send(CHAT, words);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  return (await settledTurn(b, out.generationId!)).id;
}

describe("the world routes", () => {
  test("the overview at the head shows his edit since the newest turn, the overview at that turn does not, and Between lists it only through the head", async () => {
    const b = await openTurnBed({ answers: [replying("The lamp turns."), replying("The tide comes in.")] });
    beds.push(b);
    await playsWorld(b, inventedWorld());
    const first = await played(b, "I climb the stairs.");
    const second = await played(b, "I look out to sea.");
    const store = b.turns.store.user(USER);
    await b.app.writes.run(() => store.addOwnerChanges(CHAT, [EDIT]));

    await b.app.writes.run(async () => {
      const world = inventedWorld();
      for (let i = 0; i < 12; i++) {
        const doc = { ...world, name: "Harbour " + i };
        const revision = hashJson(doc);
        await store.putWorld(revision, doc);
        await b.turns.store.loadWorld(revision);
      }
    });
    const head = await b.page<Overview>("GET", `/api/v1/chats/${CHAT}/state/overview`);
    expect(head.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/state/overview", head.body)).toEqual([]);
    expect(head.body).toMatchObject({ turn: second, n: 2, head: true, sinceEdits: 1, budget: 16_000, missing: null });
    expect(head.body.sections.changed?.some((l) => l.kind === "changed_his")).toBe(true);

    const atTurn = await b.page<Overview>("GET", `/api/v1/chats/${CHAT}/state/overview?turn=${second}&tokens=4000`);
    expect(atTurn.body).toMatchObject({ turn: second, n: 2, head: false, sinceEdits: 0, budget: 4000, missing: null });
    expect(atTurn.body.sections.changed?.some((l) => l.kind === "changed_his")).toBe(false);

    const toHead = await b.page<Between>("GET", `/api/v1/chats/${CHAT}/state/between?from=${first}`);
    expect(toHead.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/state/between", toHead.body)).toEqual([]);
    expect(toHead.body.from).toEqual({ turn: first, n: 1 });
    expect(toHead.body.to).toEqual({ turn: second, n: 2, head: true });
    const world = toHead.body.rows.find((r) => r.ref === "world");
    expect(world?.changes.filter((c) => c.his)).toMatchObject([{ turn: "", n: 3, placed: true, op: "store.value", parts: ["harbour_bell"] }]);

    // Between two turns, in either order, holds the later turn's changes and nothing placed after it.
    const turns = await b.page<Between>("GET", `/api/v1/chats/${CHAT}/state/between?from=${second}&to=${first}`);
    expect(turns.body.to).toEqual({ turn: second, n: 2, head: false });
    expect(turns.body.rows.flatMap((r) => r.changes).every((c) => c.turn === second && !c.his)).toBe(true);
    expect((await b.page<Between>("GET", `/api/v1/chats/${CHAT}/state/between?from=turn-elsewhere`)).status).toBe(404);
    expect((await fetch(`${b.listening.url}/api/v1/chats/${CHAT}/state/overview`)).status).toBe(401);
  });

  test("Between keeps the perception but not its witness evidence or an unheard observation", async () => {
    const b = await openTurnBed({ answers: [replying("The bell rings."), replying("The boat leaves.")] });
    beds.push(b);
    const first = await played(b, "I wait.");
    const second = await played(b, "I watch.");
    const store = b.turns.store.user(USER);
    const fingerprint = "a".repeat(32);
    const grant = "87df09d2-b968-493b-9c97-f755c3706ff4";
    const perception = { character: "bram", part: "perception", item: "p-bell" };
    const visible = { of: second, content: "The boat leaves." };
    await b.app.writes.run(() => store.addChanges(second, [
      { lane: "story", op: "cast.observe", by: "keeper", value: [fingerprint] },
      { lane: "story", op: "cast.write", by: "keeper", value: { ...perception, value: {
        ...visible, _introduced: { bell: grant }, _lines: [fingerprint], _setup: 1, _cursors: {}, _cuts: {},
        _replaces: fingerprint, _addition: fingerprint,
      } }, cite: { _rpeTableGrant: grant } },
    ]));
    const result = await b.page<Between>("GET", `/api/v1/chats/${CHAT}/state/between?from=${first}`);
    expect(result.status).toBe(200);
    const changes = result.body.rows.flatMap((r) => r.changes);
    expect(changes.some((c) => c.op === "cast.observe")).toBe(false);
    expect(changes.find((c) => c.op === "cast.write" && c.by === "keeper")?.value).toEqual({ ...perception, value: visible });
    expect(JSON.stringify(result.body)).not.toContain(grant);
    expect(JSON.stringify(result.body)).not.toContain(fingerprint);
  });

  test("the search finds things and quests by their words, and Browse lists one sort of the tree, filtered and a page at a time", async () => {
    const b = await openTurnBed({ answers: [] });
    beds.push(b);
    await playsWorld(b, inventedWorld());

    const cider = await b.page<Search>("GET", `/api/v1/chats/${CHAT}/world/search?words=cider`);
    expect(cider.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/world/search", cider.body)).toEqual([]);
    expect(cider.body.hits[0]).toMatchObject({ ref: "entity:cask", kind: "thing", name: "Cask of cider", where: "place:cellar", whereName: "The Cellar" });
    const letter = await b.page<Search>("GET", `/api/v1/chats/${CHAT}/world/search?words=sealed%20letter&kind=quest`);
    expect(letter.body.hits.map((h) => [h.kind, h.name])).toEqual([["quest", "The sealed letter"]]);
    expect((await b.page<Search>("GET", `/api/v1/chats/${CHAT}/world/search?words=cider&kind=person`)).body.hits).toEqual([]);

    const people = await b.page<Kinds>("GET", `/api/v1/chats/${CHAT}/world/kinds/people`);
    expect(people.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/world/kinds/:kind", people.body)).toEqual([]);
    expect(people.body.items.map((r) => r.id).sort()).toEqual(["bram", "odile", "tam", POV].sort());
    const principal = await b.page<Kinds>("GET", `/api/v1/chats/${CHAT}/world/kinds/people?tier=principal&at=lamp_ladle`);
    expect(principal.body.items.map((r) => r.id).sort()).toEqual(["bram", POV].sort());
    expect(principal.body.items.find((r) => r.id === "bram")).toMatchObject({ where: "place:common_room", place: "place:common_room", placeName: "The Common Room", tier: "principal", gone: false });
    const carried = await b.page<Kinds>("GET", `/api/v1/chats/${CHAT}/world/kinds/things?held=${POV}`);
    expect(carried.body.items.map((r) => r.id).sort()).toEqual(["cloak", "purse", "satchel"]);
    // A page at a time: the first row, then the rest from where it ended.
    const first = await b.page<Kinds>("GET", `/api/v1/chats/${CHAT}/world/kinds/people?limit=1`);
    expect(first.body).toMatchObject({ kind: "people", total: 4 });
    const rest = await b.page<Kinds>("GET", `/api/v1/chats/${CHAT}/world/kinds/people?cursor=${encodeURIComponent(first.body.next ?? "")}`);
    expect([...first.body.items, ...rest.body.items]).toEqual(people.body.items);
    expect(rest.body.next).toBeNull();
    const quests = await b.page<Kinds>("GET", `/api/v1/chats/${CHAT}/world/kinds/quests`);
    expect(quests.body.items).toMatchObject([{ ref: "quest:errand", name: "The sealed letter", open: true, stage: "Asked" }]);
    expect((await b.page<Kinds>("GET", `/api/v1/chats/${CHAT}/world/kinds/dragons`)).status).toBe(404);
    expect((await fetch(`${b.listening.url}/api/v1/chats/${CHAT}/world/kinds/people`)).status).toBe(401);
  });
});
