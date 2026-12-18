// A reading tool of RPE's asked a `question` (plan 3.2 §7.4): it answers as the call asks, whole where the call names no `how`,
// hands that answer to a reader through the door RPH gives the call, and gives back what the reader says, so its own answer reaches
// nobody's window. An answer that says the call could not be read stands as it is; a caller that can ask no reader is told so; and
// the tool's own code never sees the question. Every name here is made up.

import { describe, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contracts";
import type { ReaderSource, ToolCtx, ToolResult } from "../../src/shared/host-contracts";
import { LOOK } from "../../src/cast/look";
import { RECALL } from "../../src/cast/memories";
import { CAST_QUERY } from "../../src/cast/query";
import { SELF_READ } from "../../src/cast/self-read";
import { type AreaCall, type AreaSpec, hostTool, QUESTION, TEXT } from "../../src/iface/kit";
import { Lines } from "../../src/iface/texts";
import { STORY_QUERY } from "../../src/story/query";
import { CHAT, rig, type Rig, texts, USER } from "./rig";

/** What a reader was handed, each time one was asked. */
interface Asked {
  question: string;
  sources: readonly ReaderSource[];
}

/** A call of one of the rig's tools as RPH makes it for an agent that can ask a reader (`reader` given) or cannot. */
async function call(t: Rig, name: string, args: JsonObject, reader?: (asked: Asked) => ToolResult): Promise<ToolResult> {
  const tool = t.tools.get(name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  const ctx: ToolCtx = {
    scope: { user: USER, chat: CHAT, session: "s-1", turn: t.turn.id },
    agent: { id: "author-1", definition: "author" },
    run: "run-1",
    callId: "call-1",
    signal: new AbortController().signal,
    onUpdate: () => undefined,
    ...(reader !== undefined ? { reader: async (question: string, sources: readonly ReaderSource[]) => reader({ question, sources }) } : {}),
  };
  return tool.run(args, ctx);
}

const SAID: ToolResult = { content: [{ type: "text", text: "reader-1 read what you asked about and answers:\n\nThe mill stands at the north end." }] };

describe("world_query asked a question", () => {
  test("hands a reader everything beneath the point, under the call it is the answer of, and gives back the reader's answer and none of its own", async () => {
    const t = await rig({});
    const whole = texts(await call(t, "world_query", { at: "thornbury", depth: "full" })).join("\n");
    const asked: Asked[] = [];
    const answer = await call(t, "world_query", { at: "thornbury", question: "Where does the mill stand?" }, (one) => {
      asked.push(one);
      return SAID;
    });
    expect(answer).toEqual({ ...SAID, data: { answer: SAID.content[0]?.type === "text" ? SAID.content[0].text : "" } });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.question).toBe("Where does the mill stand?");
    // The source is the answer the call would have given whole, named by the call without its question.
    expect(asked[0]?.sources).toEqual([{ name: 'world_query {"at":"thornbury"}', text: whole }]);
  });

  test("reads as much as the call itself names: a depth or a how said holds", async () => {
    const t = await rig({});
    const top = texts(await call(t, "world_query", { at: "thornbury", depth: 0 })).join("\n");
    const asked: Asked[] = [];
    const keep = (one: Asked): ToolResult => {
      asked.push(one);
      return SAID;
    };
    await call(t, "world_query", { at: "thornbury", depth: 0, question: "What is here?" }, keep);
    await call(t, "world_query", { at: "thornbury", how: "gist", question: "What is here?" }, keep);
    expect(asked.map((one) => one.sources[0]?.text)).toEqual([top, top]);
  });

  test("an answer that says the call could not be read stands as it is, and no reader is asked", async () => {
    const t = await rig({});
    const asked: Asked[] = [];
    const refused = await call(t, "world_query", { at: "no-such-place-anywhere", question: "What is here?" }, (one) => {
      asked.push(one);
      return SAID;
    });
    expect(refused.error).toBe(true);
    expect(asked).toEqual([]);
    expect(refused).toEqual(await call(t, "world_query", { at: "no-such-place-anywhere" }));
  });

  test("a caller that can ask no reader is told so, and is given none of the answer", async () => {
    const t = await rig({});
    const told = await call(t, "world_query", { at: "thornbury", question: "Where does the mill stand?" });
    expect(told.error).toBe(true);
    expect(texts(told)).toEqual(["world_query handed your question to nobody: a question is answered by a reader, and you are given none (a reader has none of its own). Call it again without the question and read the answer yourself."]);
  });

  test("a question with no words in it is no question: the call answers as it would without one", async () => {
    const t = await rig({});
    const plain = await call(t, "world_query", { at: "thornbury" });
    expect(await call(t, "world_query", { at: "thornbury", question: "  " }, () => SAID)).toEqual(plain);
  });

  test("long reader source labels are capped with a SHA-256 suffix and a throwing reader returns a clean faultAnswer", async () => {
    const t = await rig({});
    const asked: Asked[] = [];
    const longAt = "thornbury";
    const extra = "x".repeat(250);
    const ok = await call(t, "world_query", { at: longAt, note: extra, question: "Summarize?" }, (one) => {
      asked.push(one);
      return SAID;
    });
    expect(ok.error).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.sources[0]!.name.length).toBeLessThanOrEqual(80);
    expect(asked[0]!.sources[0]!.name).toMatch(/-[0-9a-f]{12}$/);

    const faulted = await call(t, "world_query", { at: "thornbury", question: "Will this throw?" }, () => {
      throw new Error("reader boom");
    });
    expect(faulted.error).toBe(true);
    expect((faulted.details as JsonObject).fault).toMatchObject({ tool: "world_query", error: "reader boom" });
  });
});

test("the tools that take a question say so in their schemas, each with its file's words, and no other tool of the engine's does", async () => {
  const t = await rig({});
  const takes = [...t.tools.values()].filter((tool) => Object.hasOwn((tool.parameters.properties ?? {}) as JsonObject, "question")).map((tool) => tool.name);
  expect(takes).toEqual(["world_query", "promises"]);
  const described = ((t.tools.get("world_query")?.parameters.properties as JsonObject | undefined)?.question as JsonObject | undefined)?.description;
  expect(typeof described === "string" && described.startsWith("A question about what this call reads.")).toBe(true);
});

describe("hostTool parallel reads and parked reader source memoization", () => {
  test("read-only reading hostTools expose parallel: true while write and non-reading tools do not", async () => {
    const t = await rig({});
    for (const readName of ["world_query", "world_search", "promises", "weather_read", "ruleset_read"]) {
      const tool = t.tools.get(readName);
      expect(tool).toBeDefined();
      expect(tool?.reading).toBe(true);
      expect(tool?.parallel).toBe(true);
    }
    for (const writeName of ["world_apply", "trial", "roll"]) {
      const tool = t.tools.get(writeName);
      expect(tool).toBeDefined();
      expect(tool?.parallel).toBeUndefined();
    }
    // `friction` is `tier: "read"` with `reading: false` because it records onto the turn ledger: stays serialized.
    const friction = t.tools.get("friction");
    if (friction !== undefined) {
      expect(friction.reading).toBeUndefined();
      expect(friction.parallel).toBeUndefined();
    }
    // `recall` is `tier: "read"` without `replay: "safe"` because it mutates CastRecord: must stay serialized.
    const stubArea = { part: "test", lines: Lines.none(), call: (base: AreaCall) => base as never };
    const stubText = { description: "stub", arguments: {} };
    const recallTool = hostTool(RECALL, stubText, stubArea);
    expect(recallTool.reading).toBe(true);
    expect(recallTool.parallel).toBeUndefined();
    // Pure read cast/story tools (`replay: "safe"`) expose `parallel: true`.
    for (const pureSpec of [CAST_QUERY, SELF_READ, LOOK, STORY_QUERY] as readonly AreaSpec<never>[]) {
      const built = hostTool(pureSpec, stubText, stubArea);
      expect(built.reading).toBe(true);
      expect(built.parallel).toBe(true);
    }
  });

  test("parked-then-resumed hostTool with question calls spec.run once and evicts cache on settle or error", async () => {
    let runCount = 0;
    const spec: AreaSpec<AreaCall> = {
      name: "test_read",
      family: "state",
      tier: "read",
      replay: "safe",
      properties: { target: TEXT, ...QUESTION },
      required: ["target"],
      example: { target: "north" },
      async run(args, call) {
        runCount += 1;
        return call.reply().data({ target: args.target, runCount });
      },
    };
    const tool = hostTool(
      spec,
      { description: "Test read", arguments: { target: "Where", question: "Question" } },
      { part: "test", lines: Lines.none(), call: (base) => base },
    );
    expect(tool.parallel).toBe(true);
    expect(tool.reading).toBe(true);

    const makeCtx = (run: string, callId: string, reader: NonNullable<ToolCtx["reader"]>): ToolCtx => ({
      scope: { user: USER, chat: CHAT, session: "s-1", turn: "t-1" },
      agent: { id: "director-1", definition: "director" },
      run,
      callId,
      signal: new AbortController().signal,
      onUpdate: () => undefined,
      reader,
    });

    // 1. Initial call parks inside ctx.reader -> spec.run executes once, source cached.
    const parkSentinel = { kind: "sleep", signals: ["helper:0"], checkpoint: { rphHelper: 1 } };
    const seenSources: (readonly ReaderSource[])[] = [];
    const parked = await tool.run(
      { target: "mill", question: "Where is the mill?" },
      makeCtx("run-park-1", "call-park-1", async (_q, sources) => {
        seenSources.push(sources);
        return { content: [], park: parkSentinel } as unknown as ToolResult;
      }),
    );
    expect(runCount).toBe(1);
    expect((parked as unknown as Record<string, unknown>).park).toEqual(parkSentinel);

    // 2. Wake re-entry with same (run, callId) skips spec.run and passes cached source straight to ctx.reader.
    const woken = await tool.run(
      { target: "mill", question: "Where is the mill?" },
      makeCtx("run-park-1", "call-park-1", async (_q, sources) => {
        seenSources.push(sources);
        return SAID;
      }),
    );
    expect(runCount).toBe(1);
    expect(seenSources).toHaveLength(2);
    expect(seenSources[1]).toEqual(seenSources[0]);
    expect(woken).toEqual({ ...SAID, data: { answer: SAID.content[0]?.type === "text" ? SAID.content[0].text : "" } });

    // 3. After normal settlement, cache was evicted so a fresh call with the same key re-runs spec.run.
    const fresh = await tool.run(
      { target: "mill", question: "Where is the mill?" },
      makeCtx("run-park-1", "call-park-1", async () => SAID),
    );
    expect(runCount).toBe(2);
    expect(fresh.error).toBeUndefined();

    // 4. Parked then throwing on wake evicts the cache entry cleanly.
    await tool.run(
      { target: "mill", question: "Throw on wake?" },
      makeCtx("run-park-err", "call-park-err", async () => ({ content: [], park: parkSentinel }) as unknown as ToolResult),
    );
    expect(runCount).toBe(3);
    const failed = await tool.run(
      { target: "mill", question: "Throw on wake?" },
      makeCtx("run-park-err", "call-park-err", async () => {
        throw new Error("wake failed");
      }),
    );
    expect(runCount).toBe(3);
    expect(failed.error).toBe(true);
    await tool.run(
      { target: "mill", question: "After error?" },
      makeCtx("run-park-err", "call-park-err", async () => SAID),
    );
    expect(runCount).toBe(4);

    // Reusing identifiers in another chat or for a different selector cannot read the parked source.
    const args = { target: "mill", question: "Where is the mill?" };
    const held = makeCtx("shared", "call", async () => ({ content: [], park: parkSentinel }) as unknown as ToolResult);
    await tool.run(args, held);
    const active = makeCtx("shared", "call", async () => SAID);
    await tool.run(args, { ...active, scope: { ...active.scope, chat: "other" } });
    await tool.run({ ...args, target: "bridge" }, active);
    expect(runCount).toBe(7);
    await tool.run(args, active);
    expect(runCount).toBe(7);
  });
});
