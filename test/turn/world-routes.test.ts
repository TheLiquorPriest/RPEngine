// The World page's reads of the world state (plan §6.9, §14): the Overview at the chat's head shows an edit of his made since the
// newest turn, where the turn's own does not; Between lists the changes along the path from one turn to another, or to the head.

import { afterEach, describe, expect, test } from "bun:test";
import type { ApiRoutes } from "../../src/shared/api";
import { replyProblems } from "../app/call";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

type Overview = ApiRoutes["GET /api/v1/chats/:chat/state/overview"]["reply"];
type Between = ApiRoutes["GET /api/v1/chats/:chat/state/between"]["reply"];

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
    const first = await played(b, "I climb the stairs.");
    const second = await played(b, "I look out to sea.");
    const store = b.turns.store.user(USER);
    await b.app.writes.run(() => store.addOwnerChanges(CHAT, [EDIT]));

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
});
