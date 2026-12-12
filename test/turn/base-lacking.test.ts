// The shipped reminder `base-lacking` (plan 3.2.2.4 §10.2): as the keeper's stretch starts, it is told who on stage this turn, cast as
// principal or supporting, has a base that lacks one or more of its six parts, by name with the parts; an extra on stage, who has a name
// and a line and no base, is not named. Played through the stand-in Lumiverse on the scripted model. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contract";
import type { Answer } from "rp-harness/testing/rig";
import { toldRows } from "../../src/turn/events";
import { CHAT, CONNECTION, openTurnBed, PRESET, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const WREN = "Wren Hale";
const TAM = "Tam Reed";

/** One answer that makes one tool call, after the intent record when one is given. */
function calling(call: string, args: JsonObject, intent?: string): Answer {
  return { pieces: [...(intent !== undefined ? [{ text: `<intent>${intent}</intent>` }] : []), { call, args }] };
}

async function play(b: TurnBed, said: string): Promise<string> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  return (await settledTurn(b, out.generationId!)).id;
}

/** The requests, the keeper's among them, that hold a line. */
const told = (b: TurnBed, line: string): number => b.model.requests.filter((r) => JSON.stringify(r.messages).includes(line)).length;

test("base-lacking: the keeper's stretch starts with who on stage is cast with a base that lacks a part, by name and by the parts; an extra on stage is not named", async () => {
  const b = await openTurnBed({ legacyAuthor: true, 
    // Only this reminder is this test's: the others the keeper would be given are off.
    off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
    answers: [
      // The first turn: the scene opens with both on stage, and the keeper casts them, Wren with four parts of her base. Nobody is cast yet where its stretch starts.
      calling("story_record", { operations: [{ op: "scene", new: true, title: "Night watch", place: "the lamp room", who: [WREN, TAM] }] }, "Wren answers; the keeper casts her."),
      calling("say", { to: "@keeper", text: "CAST Wren Hale and Tam Reed.", wait: true }),
      calling("cast_update", {
        operations: [
          { op: "cast", who: WREN, as: "principal", line: "The keeper of the light." },
          { op: "base", who: WREN, seed: "SEED She keeps the Gannet Rock light alone.", soul: "SOUL Patient and stubborn.", inner_voice: "VOICE Counts the turns of the lamp.", background: "BACKGROUND Raised on the rock." },
          { op: "cast", who: TAM, as: "extra", line: "Rings the harbour bell." },
        ],
      }),
      { pieces: [{ text: "Cast." }] },
      { pieces: [{ text: "<reply>Wren looks past you at the sea.</reply>" }, { call: "cast_query", args: {} }] },
      { pieces: [{ text: "Nothing more." }] },
      // The second turn: the reply goes out and the Author speaks to the keeper, whose stretch starts with the reminder.
      { pieces: [{ text: "<reply>The lamp turns.</reply>" }, { call: "say", args: { to: "@keeper", text: "SETTLE The reply is out.", wait: true } }] },
      { pieces: [{ text: "Settled." }] },
      { pieces: [{ text: "Nothing more." }] },
    ],
  });
  beds.push(b);
  const first = await play(b, "I ask whether the boat came.");
  // Nobody was cast where the keeper's first stretch began: nothing is told yet.
  expect(told(b, "have a base that lacks a part")).toBe(0);
  const second = await play(b, "I watch her work.");

  expect(told(b, `These characters on stage have a base that lacks a part: ${WREN}.`)).toBeGreaterThan(0);
  expect(told(b, `- ${WREN} (principal): appearance, lines`)).toBeGreaterThan(0);
  // The extra is on stage and has no base by design: no request names her in the reminder.
  expect(told(b, `- ${TAM} (extra)`)).toBe(0);
  expect(told(b, `lacks a part: ${WREN}, ${TAM}`)).toBe(0);
  // Every shipped rule in force passed the harness's check of what its text shows when the run began, the names an item of a list gives among them.
  expect(b.logged.filter((l) => l.message === "A rule cannot be used.")).toEqual([]);
  const rule = (turn: string): string[] => toldRows(b.app.db, USER, "rule", { turn }).map((r) => r.body.rule);
  expect(rule(first)).not.toContain("base-lacking");
  expect(rule(second).filter((name) => name === "base-lacking")).toHaveLength(1);
}, 60_000);
