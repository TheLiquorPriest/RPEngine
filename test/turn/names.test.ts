// One name, one session (plan 3.2.2.4, names): the Author's `say` to `@character:<name>` reaches the one session `character:<id>` however the
// character is named, and `@ensemble:<name>` the one session of the group; a name of nobody, one letter off a real one, makes no session
// and its answer holds the real name, which is the host's (`NamesPort.near`, given by the turn lane); the lines are the harness's. Played
// through the stand-in Lumiverse on the scripted model. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contract";
import type { Answer, RecordedRequest, Reply } from "rp-harness/testing/rig";
import { chatLine, findCharacter } from "../../src/cast";
import { CHAT, CONNECTION, openTurnBed, PRESET, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const WREN = "Wren Hale";
/** One letter off. */
const WREN_OFF = "Wrn Hale";
const HOUSEHOLD = "The Harlow Household";
const HOUSEHOLD_KEY = "the-harlow-household";
const HOUSEHOLD_OFF = "The Harlow Househod";

function calling(call: string, args: JsonObject, id?: string): Reply {
  return { pieces: [{ call, args, ...(id !== undefined ? { id } : {}) }] };
}

const saying = (to: string, id: string): Reply => calling("say", { to, text: `Where were you?`, wait: true }, id);

/** What a call was answered with, as the Author's next request holds it. */
function answered(b: TurnBed, id: string): string {
  for (const request of [...b.model.requests].reverse()) {
    for (const m of request.messages) if (m.role === "toolResult" && m.toolCallId === id) return m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
  }
  return "";
}

async function playedOut(): Promise<TurnBed> {
  const author: Reply[] = [
    calling("cast_update", { operations: [{ op: "cast", who: WREN, as: "principal" }, { op: "cast", who: "Ada Harlow", as: "supporting", group: HOUSEHOLD }, { op: "cast", who: "Bram Harlow", as: "supporting", group: HOUSEHOLD }] }),
    saying(`@character:${WREN}`, "say-wren"),
    saying(`@character:${WREN_OFF}`, "say-wren-off"),
    saying(`@ensemble:${HOUSEHOLD}`, "say-group"),
    saying(`@ensemble:${HOUSEHOLD_OFF}`, "say-group-off"),
    { pieces: [{ text: "<reply>Nobody answers but the house.</reply>" }] },
  ];
  const route: Answer = (request: RecordedRequest) => {
    // A character's, or a group's, request answers whoever spoke to it.
    if (request.tools.some((t) => t.name === "remember")) return { pieces: [{ text: "SESSION-ANSWER The lamp was out." }] };
    return author.shift() ?? { pieces: [{ text: "Done." }] };
  };
  const b = await openTurnBed({ legacyAuthor: true, 
    contextWindow: 200_000,
    off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
    answers: Array.from({ length: 40 }, () => route),
  });
  beds.push(b);
  b.host.send(CHAT, "I knock at the lamp room door.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  await settledTurn(b, out.generationId ?? "");
  return b;
}

test("say to a character or a group by its name reaches its one session, and a name of nobody makes none and is answered with the real name", async () => {
  const b = await playedOut();
  const wren = findCharacter(b.turns.store.db, USER, chatLine(b.turns.store.user(USER), CHAT), WREN)?.id ?? "";
  expect(wren).not.toBe("");
  // One session for the character and one for the group, and none for a name of nobody.
  const keys = (await b.turns.harness.sessions.standing(USER, CHAT)).map((s) => s.key).sort();
  expect(keys).toEqual([`character:${wren}`, `ensemble:${HOUSEHOLD_KEY}`].sort());
  // The sessions answered the names that found them.
  expect(answered(b, "say-wren")).toContain("SESSION-ANSWER");
  expect(answered(b, "say-group")).toContain("SESSION-ANSWER");
  // A name one letter off found nobody: no answer of a session, and the real name in the answer.
  expect(answered(b, "say-wren-off")).not.toContain("SESSION-ANSWER");
  expect(answered(b, "say-wren-off")).toContain(WREN);
  expect(answered(b, "say-group-off")).not.toContain("SESSION-ANSWER");
  expect(answered(b, "say-group-off")).toContain(HOUSEHOLD);
}, 120_000);
