// The Assistant's `prompt_map` family: a talk of a chat and a talk of no chat are each offered prompt_map_edit and prompt_map_history, and
// each calls what the Prompt page's routes call: the user's five edits to the prompt map as found in a turn's prompt, kept as theirs,
// and each turn's prompt notices and front, newest first. An edit the map refuses is refused in the map's words, and one that is not
// complete is said not to be; a turn that was joined to another is answered with the turn it joined. Played through the stand-in Lumiverse
// on the scripted model, over a map saved for the preset. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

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

/** The markers of the slices a map shows. */
function markers(map: JsonValue | undefined): string[] {
  return isObject(map) && Array.isArray(map.slices) ? map.slices.flatMap((s) => (isObject(s) && typeof s.marker === "string" ? [s.marker] : [])) : [];
}

/** A bed over a map saved for its preset, where `turns` turns have been played: so the prompt is mapped, and its one slice is the main prompt's. */
async function mapped(turns: number): Promise<{ b: TurnBed; played: string[] }> {
  const b = await openTurnBed({ answers: Array.from({ length: 4 }, (_, i) => replying(`The light holds, the ${i + 1}th time.`)) });
  beds.push(b);
  await b.turns.prompts.saveMap(
    { user: USER, chat: CHAT, session: "a-session" },
    { format: 1, preset: { id: PRESET, name: "Lamp" }, slices: [{ marker: "preset.main", kind: "instructions", line: "How the narrator writes.", behaviour: "fixed", find: { block: "Main", role: "system" } }] },
    { id: "mapper-1", definition: "mapper" },
  );
  const played: string[] = [];
  for (let i = 0; i < turns; i++) {
    b.host.send(CHAT, `I light the lamp, the ${i + 1}th time.`);
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    played.push((await settledTurn(b, out.generationId!)).id);
  }
  return { b, played };
}

test("a talk of a chat and a talk of no chat each find the two tools in the prompt_map family", async () => {
  const { b } = await mapped(0);
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of ["prompt_map_edit", "prompt_map_history"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "prompt_map" });
  }
  const none = await talkOffer(b, TALK_OF_NONE);
  expect(linesOf(await none.call("prompt_map_edit", { edit: "rename", marker: "preset.main", to: "x" }))[0]).toStartWith("prompt_map_edit works on a chat");
  // A chat that has played no turn has no prompt kept.
  const offer = await talkOffer(b, TALK_OF_CHAT);
  expect(linesOf(await offer.call("prompt_map_history"))).toEqual(["RPE keeps no turn's prompt for this chat."]);
  const refused = await offer.call("prompt_map_edit", { edit: "rename", marker: "preset.main", to: "preset.narration" });
  expect(refused?.error).toBe(true);
  expect(linesOf(refused)).toEqual([`RPE did not do it, and nothing was changed: RPE keeps no turn's prompt for chat ${CHAT}.`]);
  expect(receiptOf(refused)).toBeUndefined();
});

test("prompt_map_history gives what the Prompt page's history gives: each turn's notices and front, newest first, a page at a time", async () => {
  const { b, played } = await mapped(2);
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const route = await b.page<{ items: { turn: string }[]; next: string | null }>("GET", `/api/v1/chats/${CHAT}/prompt/history`);
  expect(route.body.items.map((i) => i.turn)).toEqual([played[1]!, played[0]!]);

  const listed = await offer.call("prompt_map_history");
  expect(listed?.error).toBeUndefined();
  expect(linesOf(listed)).toEqual(["2 turns of prompt notices, newest first."]);
  expect(held(listed)).toEqual({ chat: CHAT, history: route.body as never });

  const first = await offer.call("prompt_map_history", { limit: 1 });
  expect(linesOf(first)).toEqual(["1 turn of prompt notices, newest first; older ones follow: give `next` as `after`."]);
  const page = await b.page<{ items: { turn: string }[]; next: string | null }>("GET", `/api/v1/chats/${CHAT}/prompt/history?limit=1`);
  // The page's own cursor is opaque; the tool's is the `next` it gives, which its own `after` takes.
  const history = held(first).history;
  if (!isObject(history)) throw new Error("the answer carried no history");
  expect(history.items).toEqual(page.body.items as never);
  expect(page.body.next).not.toBeNull();
  expect(typeof history.next).toBe("string");
  const second = await offer.call("prompt_map_history", { limit: 1, after: String(history.next) });
  expect(held(second).history).toMatchObject({ items: [{ turn: played[0] }], next: null });
});

test("prompt_map_edit makes the user's five edits as the page does, answers the map as found again, and refuses in the map's words what it cannot do", async () => {
  const { b, played } = await mapped(2);
  const offer = await talkOffer(b, TALK_OF_CHAT);

  // A rename, in the chat's newest turn's prompt: the answer is the map the page then shows.
  const renamed = await offer.call("prompt_map_edit", { edit: "rename", marker: "preset.main", to: "preset.narration" });
  expect(renamed?.error, linesOf(renamed).join(" ")).toBeUndefined();
  expect(linesOf(renamed)).toEqual(["The edit (rename) is made to the prompt map of the preset Lamp, kept as the user's for every chat on it. The map as found again is in the data."]);
  const shown = await b.page("GET", `/api/v1/chats/${CHAT}/prompt`);
  expect(held(renamed)).toEqual({ chat: CHAT, map: shown.body as never });
  expect(markers(held(renamed).map)).toEqual(["preset.narration"]);
  expect(receiptOf(renamed)).toEqual({ changed: [`prompt_map:${PRESET}`], changes: [] });
  // It is kept as the user's own: the slice is marked edited, and the map saved for the preset holds the new name.
  expect(JSON.stringify(shown.body)).toContain('"edited":true');
  expect((await b.turns.prompts.map({ user: USER, chat: CHAT, session: "a-session" }))?.slices.map((s) => s.marker)).toEqual(["preset.narration"]);

  // Split where given words begin, and merge them back, in an earlier turn named.
  const split = await offer.call("prompt_map_edit", { edit: "split", marker: "preset.narration", at: "one scene", second: "preset.scene", turn: played[0] });
  expect(split?.error).toBeUndefined();
  expect(markers(held(split).map)).toEqual(["preset.narration", "preset.scene"]);
  expect(held(split).map).toMatchObject({ slices: [
    { marker: "preset.narration", found: "block" },
    { marker: "preset.scene", found: "signature", text: expect.stringMatching(/^one scene/) },
  ] });
  const merged = await offer.call("prompt_map_edit", { edit: "merge", markers: ["preset.narration", "preset.scene"], as: "preset.main", turn: played[0] });
  expect(merged?.error).toBeUndefined();
  expect(markers(held(merged).map)).toEqual(["preset.main"]);

  // A line and a kind.
  const line = await offer.call("prompt_map_edit", { edit: "line", marker: "preset.main", line: "How the lighthouse is told." });
  expect(line?.error).toBeUndefined();
  expect(JSON.stringify(held(line).map)).toContain("How the lighthouse is told.");
  const kind = await offer.call("prompt_map_edit", { edit: "kind", marker: "preset.main", to: "style" });
  expect(kind?.error).toBeUndefined();
  expect(JSON.stringify(held(kind).map)).toContain('"kind":"style"');

  // What the map refuses is said as the page says it, and nothing is changed.
  const viaPage = await b.page<{ error: string }>("POST", `/api/v1/chats/${CHAT}/prompt/edit`, { edit: "rename", marker: "no-such", to: "x" });
  expect(viaPage.status).toBe(400);
  const refused = await offer.call("prompt_map_edit", { edit: "rename", marker: "no-such", to: "x" });
  expect(refused?.error).toBe(true);
  expect(linesOf(refused)).toEqual([`RPE did not do it, and nothing was changed: ${viaPage.body.error}`]);
  expect(receiptOf(refused)).toBeUndefined();
  const unknownTurn = await offer.call("prompt_map_edit", { edit: "rename", marker: "preset.main", to: "x", turn: "no-such-turn" });
  expect(linesOf(unknownTurn)).toEqual([`RPE did not do it, and nothing was changed: Chat ${CHAT} has no turn no-such-turn.`]);

  // An edit that is not complete is said not to be, and reaches the map not at all.
  const incomplete: JsonObject[] = [{ edit: "rename", marker: "preset.main" }, { edit: "merge", markers: ["preset.main"] }, { edit: "split", marker: "preset.main", at: "one scene" }, { edit: "line", marker: "preset.main" }, { edit: "kind", marker: "preset.main", to: "bogus" }];
  for (const args of incomplete) {
    const unfinished = await offer.call("prompt_map_edit", args);
    expect({ args, error: unfinished?.error }).toEqual({ args, error: true });
    expect(linesOf(unfinished)[0]).toStartWith("Nothing was changed, because the edit is not complete.");
  }
  expect(markers(held(await offer.call("prompt_map_edit", { edit: "kind", marker: "preset.main", to: "instructions" })).map)).toEqual(["preset.main"]);

  // A turn that was joined to another is answered with the turn it joined.
  await b.app.writes.run(() => b.turns.store.db.run("UPDATE turn SET joined = ? WHERE id = ?", ["turn-elsewhere", played[0]]));
  const joined = await offer.call("prompt_map_edit", { edit: "rename", marker: "preset.main", to: "x", turn: played[0] });
  expect(joined?.error).toBe(true);
  expect(linesOf(joined)).toEqual([`Turn ${played[0]} was joined to turn turn-elsewhere: ask for turn turn-elsewhere instead.`]);
}, 30_000);
