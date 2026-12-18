// The Assistant's `worlds` family, Build's other doings: each of these tools is called once through a talk of no chat, as RPH calls a host tool, on a
// world made from a starter, and answers true: a ruleset profile brought into the draft, a shipped data table taken, the Sheet Designer's preview,
// the data updates, and the draft's things and a character. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { STARTER_WORLDS } from "../../src/packs/index";
import { openTurnBed, type TurnBed } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_NONE, talkOffer } from "./talk";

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

test("every tool of Build's other doings answers true when it is called once through a talk", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const doc = STARTER_WORLDS.modern_slice_of_life?.("modern_slice_of_life", "modern_slice_of_life");
  if (doc === undefined) throw new Error("no starter world");
  const offer = await talkOffer(b, TALK_OF_NONE);
  const made = await offer.call("world_create", { name: "The Fen", starter: "modern_slice_of_life" });
  expect(made?.error).toBeUndefined();
  const world = String(held(made).world);
  const read = await offer.call("world_draft_read", { world });
  const version = Number((held(read).draft as JsonObject).version);
  const table = Object.keys(doc.tables)[0] ?? "";

  const calls: [string, JsonObject][] = [
    ["world_updates", { world }],
    ["world_sheet_preview", { world, ruleset: doc.ruleset as unknown as JsonObject }],
    ["draft_things", { world, of: "list", offset: 0 }],
    ["draft_things", { world, of: "types", offset: 0 }],
    ["draft_things", { world, of: "find", words: "phone", offset: 0 }],
    ["draft_things", { world, of: "thing", entity: "pov_phone", offset: 0 }],
    ["draft_things", { world, of: "person", entity: "marcus_delgado", offset: 0 }],
    ["draft_character", { world, entity: "marcus_delgado", offset: 0 }],
    ["world_profile_apply", { world, profile: "modern", choices: {}, version }],
    ["world_shipped_take", { world, tables: [table] }],
  ];
  for (const [name, args] of calls) {
    expect({ name, family: offer.family(name) }).toEqual({ name, family: "worlds" });
    const answer = await offer.call(name, args);
    expect({ name, of: args.of, error: answer?.error, lines: linesOf(answer).length > 0, why: answer?.error ? linesOf(answer) : [] }).toEqual({ name, of: args.of, error: undefined, lines: true, why: [] });
  }
}, 30_000);
