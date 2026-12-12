// A character on its own standing session (plan 3.2 §6.1, §6.7), played through the stand-in Lumiverse on the scripted model: the
// Author calls a principal, who answers from what she perceived; RPE restarts; the next turn the same session goes on from its own
// work and is handed only what is new; a swipe of that turn takes back what was said to her under it; and a second character present
// is told nothing of what the first was told. An area's view is asked with the stretch's moment, and the Cast page's take-in press runs
// as her session. Her own tools are handed to her without `who`, which an ensemble's session alone takes. Every name and text is invented.

import { afterEach, expect, test } from "bun:test";
import type { AttachMoment, JsonObject } from "rp-harness/contract";
import type { Answer, RecordedRequest, Reply } from "rp-harness/testing/rig";
import { CastRecord, chatLine, findCharacter } from "../../src/cast";
import { castAt } from "../../src/cast/path";
import { CHAT, CONNECTION, openTurnBed, PRESET, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const WREN = "Wren Hale";
const BRAM = "Bram Coyle";

/** One answer that makes one tool call, after the intent record when one is given. */
function calling(call: string, args: JsonObject, intent?: string): Reply {
  return { pieces: [...(intent !== undefined ? [{ text: `<intent>${intent}</intent>` }] : []), { call, args }] };
}

const reply = (text: string): Reply => ({ pieces: [{ text: `<reply>${text}</reply>` }] });

/** What each brief is answered with by the character it was said to. */
const ANSWERS: Record<string, string> = {
  "BRIEF-W1": "WREN-ANSWER-1 I read the note: the boat is lost.",
  "BRIEF-W2": "WREN-ANSWER-2 The lamp is out. I go for the matches.",
  "BRIEF-W3": "WREN-ANSWER-3 The lamp is out, and I say nothing.",
  "BRIEF-B1": "BRAM-ANSWER-1 I watch the glass.",
};

/** The Author's calls, turn by turn: each list is taken in order by the Author's requests while that turn plays. */
const AUTHOR: Reply[][] = [
  [
    calling("cast_update", { operations: [{ op: "cast", who: WREN, as: "principal" }, { op: "cast", who: BRAM, as: "principal" }] }, "Ask both keepers about the boat."),
    calling("story_record", { operations: [{ op: "scene", new: true, title: "Night watch", place: "the lamp room", who: [WREN, BRAM] }] }),
    calling("perceive", {
      perceptions: [
        { who: WREN, moment: "At the door", reach: "whole", content: "PERCEIVED-W1 A note pushed under the door says the boat is lost.", knows: ["The boat is lost."] },
        { who: BRAM, moment: "At the glass", reach: "whole", content: "PERCEIVED-B1 The wind rattles the lamp's glass.", knows: ["The wind is rising."] },
      ],
    }),
    calling("delegate", { agent: "character", plays: WREN, brief: "BRIEF-W1 The player asks you whether the boat came." }),
    calling("delegate", { agent: "character", plays: BRAM, brief: "BRIEF-B1 The player looks at you and waits." }),
    reply("Wren folds a note away; Bram watches the glass."),
  ],
  [
    calling("perceive", { perceptions: [{ who: WREN, moment: "At the lamp", reach: "whole", content: "PERCEIVED-W2 The lamp gutters and goes out.", knows: ["The lamp is out."] }] }, "Ask Wren again."),
    calling("delegate", { agent: "character", plays: WREN, brief: "BRIEF-W2 The player asks what you will do." }),
    reply("Wren goes for the matches."),
  ],
  [calling("delegate", { agent: "character", plays: WREN, brief: "BRIEF-W3 The player asks what you will do now." }, "Ask Wren again, another way."), reply("Wren says nothing.")],
];

test("a character's session answers from what she perceived, goes on from its own work after a restart and is handed only what is new, a swipe takes back what was said to her under it, and the other character present is told none of it", async () => {
  let turnAt = 0;
  /** Each request a character's session made, with the brief it answered. */
  const asked: { brief: string; text: string }[] = [];
  const route: Answer = (request: RecordedRequest) => {
    const text = JSON.stringify(request.messages);
    if (request.tools.some((t) => t.name === "remember")) {
      // A character's request answers the newest brief its session was said.
      const brief = [...text.matchAll(/BRIEF-[WB]\d/g)].at(-1)?.[0] ?? "none";
      asked.push({ brief, text });
      return { pieces: [{ text: ANSWERS[brief] ?? "Nothing." }] };
    }
    return AUTHOR[turnAt]?.shift() ?? { pieces: [{ text: "Done." }] };
  };
  /** What an area's view was asked with, for her own views. */
  const moments: { key: string | undefined; stretch: AttachMoment["stretch"] }[] = [];
  const b = await openTurnBed({ legacyAuthor: true, 
    contextWindow: 200_000,
    off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
    answers: Array.from({ length: 60 }, () => route),
    areas: () => [
      {
        name: "moments",
        fills: {
          views: async (_scope, agent, ref, moment) => {
            if (agent.definition === "character" && ref.startsWith("cast:self(perceived-since")) moments.push({ key: agent.key, stretch: moment?.stretch });
            return null;
          },
        },
      },
    ],
  });
  beds.push(b);
  const play = async (said: string, type?: "swipe"): Promise<string> => {
    if (type === undefined) b.host.send(CHAT, said);
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, ...(type !== undefined ? { type } : {}) });
    expect(out.error).toBeNull();
    return (await settledTurn(b, out.generationId!)).id;
  };
  const of = (brief: string) => asked.filter((a) => a.brief === brief).map((a) => a.text);
  const times = (text: string, word: string) => text.split(word).length - 1;

  // The first turn: she answers from the note she perceived, on her session's first stretch, with the outline of her record.
  const first = await play("I ask whether the boat came.");
  const [wren1] = of("BRIEF-W1");
  expect(wren1).toContain("PERCEIVED-W1");
  expect(wren1).toContain("### The rest of what you have lived, in outline");
  expect(JSON.stringify(b.model.requests.at(-1)?.messages)).toContain("WREN-ANSWER-1");
  // Bram, there with her, is told nothing of what she was told or perceived.
  for (const text of of("BRIEF-B1")) for (const word of ["BRIEF-W1", "PERCEIVED-W1", "WREN-ANSWER-1"]) expect(text).not.toContain(word);
  expect(of("BRIEF-B1")[0]).toContain("PERCEIVED-B1");

  // RPE restarts: her session, its inbox and its work are found again from what was kept.
  await b.restart();
  turnAt = 1;
  await play("I ask what she will do.");
  // The second turn's stretch goes on from her own work: what was said to her and what she answered in the first is before her once,
  // and what is new is handed to her as new.
  const [wren2] = of("BRIEF-W2");
  expect(["BRIEF-W1", "WREN-ANSWER-1"].map((word) => times(wren2 ?? "", word))).toEqual([1, 1]);
  expect(wren2).toContain("PERCEIVED-W2");
  expect(wren2).toContain("What has reached you since you last worked");

  // A swipe of the second turn: her next stretch goes on from the first turn's, and nothing said to her or perceived under the swiped one is there.
  turnAt = 2;
  await play("", "swipe");
  const [wren3] = of("BRIEF-W3");
  expect(wren3).toContain("WREN-ANSWER-1");
  for (const word of ["BRIEF-W2", "WREN-ANSWER-2", "PERCEIVED-W2"]) expect(wren3).not.toContain(word);

  // An area's view of hers was told each of her stretches' moments: the first with nothing to go on from, the next ones going on from the first turn.
  const u = b.turns.store.user(USER);
  const wren = findCharacter(b.turns.store.db, USER, chatLine(u, CHAT), WREN);
  const stretches = moments.filter((m) => m.key === `character:${wren?.id}`).map((m) => m.stretch);
  expect(stretches).toHaveLength(3);
  expect(stretches[0]).toMatchObject({ first: true });
  expect(stretches[0]?.since).toBeUndefined();
  expect(stretches.slice(1).every((s) => s?.first === false && s.since === first && typeof s.sinceAt === "number")).toBe(true);

  // The Cast page's take-in press runs as her session: its job is keyed by her id.
  const pressed = await b.page<{ jobs: { job: { id: string } }[] }>("POST", `/api/v1/chats/${CHAT}/jobs/take-in`, { characters: [WREN] });
  const id = pressed.body.jobs[0]?.job.id;
  const job = await b.until("the take-in job to end", async () => (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.find((j) => j.id === id && j.ended !== undefined));
  expect(job.key).toBe(`character:${wren?.id}`);

  // What her first stretch was handed (the note she perceived, the outline of her record) is held in her own work at the next: it is
  // before her once, and not handed again.
  expect(["PERCEIVED-W1", "### The rest of what you have lived, in outline"].map((word) => times(wren2 ?? "", word))).toEqual([1, 1]);
}, 120_000);

/** A character's own tools that an ensemble's session alone is handed `who` on: the general files leave it out. */
const LEAVES_WHO = ["recall", "remember", "dream", "mind_set", "relate"];

test("a character's session is handed its own tools without who, its words with it; a call that sends who anyway runs without it and writes for the character herself", async () => {
  const author: Reply[] = [
    calling("cast_update", { operations: [{ op: "cast", who: WREN, as: "principal" }, { op: "cast", who: BRAM, as: "principal" }] }, "Ask Wren what she makes of it."),
    calling("story_record", { operations: [{ op: "scene", new: true, title: "Night watch", place: "the lamp room", who: [WREN, BRAM] }] }),
    calling("delegate", { agent: "character", plays: WREN, brief: "BRIEF-W1 The player asks you whether the boat came." }),
    reply("Wren folds a note away."),
  ];
  const wren: Reply[] = [calling("remember", { who: BRAM, memories: [{ text: "The boat did not come in tonight.", gist: "No boat tonight." }] }), { pieces: [{ text: "WREN-ANSWER-1 No boat." }] }];
  const asked: RecordedRequest[] = [];
  const route: Answer = (request: RecordedRequest) => {
    if (request.tools.some((t) => t.name === "remember")) {
      asked.push(request);
      return wren.shift() ?? { pieces: [{ text: "Nothing." }] };
    }
    return author.shift() ?? { pieces: [{ text: "Done." }] };
  };
  const b = await openTurnBed({ legacyAuthor: true, 
    contextWindow: 200_000,
    off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
    answers: Array.from({ length: 20 }, () => route),
  });
  beds.push(b);
  b.host.send(CHAT, "I ask whether the boat came.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  await settledTurn(b, out.generationId!);

  // Her requests declare each of the five without who, and hold none of its words.
  const [first, second] = asked;
  for (const name of LEAVES_WHO) {
    const tool = first?.tools.find((t) => t.name === name);
    expect(tool).toBeDefined();
    const schema: object | undefined = tool?.parameters;
    expect(schema !== undefined && "properties" in schema && typeof schema.properties === "object" && schema.properties !== null ? Object.keys(schema.properties) : []).not.toContain("who");
  }
  expect(JSON.stringify(first)).not.toContain("Only where you hold several people's minds at once");
  // Her call that named Bram ran without who, as the harness answers a left-out argument, and the memory is hers, none of it Bram's.
  expect(JSON.stringify(second?.messages)).toContain("remember ran without who");
  const u = b.turns.store.user(USER);
  const chats = chatLine(u, CHAT);
  const record = CastRecord.read(b.turns.store, USER, castAt(u, CHAT, null));
  expect(record.of(findCharacter(b.turns.store.db, USER, chats, WREN)?.id ?? "", "memory").map((m) => m.fields.gist)).toEqual(["No boat tonight."]);
  expect(record.of(findCharacter(b.turns.store.db, USER, chats, BRAM)?.id ?? "", "memory")).toEqual([]);
}, 60_000);
