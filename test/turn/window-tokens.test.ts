// The history window bounded in tokens (4.101): end-to-end through Lumiverse's stand-in, the light
// extension, the turn lane and RPH's `ModelsApi.count` against the lead's connection. Every name
// is invented.

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import type { Answer } from "rp-harness/testing/rig";
import type { ChatMessage } from "../standin/lumiverse";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

const LIMIT_MS = Number(process.env.RPE_TEST_LIMIT_MS ?? 30_000);

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(options: TurnBedOptions): Promise<TurnBed> {
  const b = await openTurnBed({ off: ["rules/unsourced"], contextWindow: 200_000, ...options });
  beds.push(b);
  return b;
}

/** Saves a default connection and a named connection for the Author so `models.count` runs against the lead's own connection. */
async function configureLeadConnection(b: TurnBed): Promise<{ leadId: string; defaultId: string }> {
  const def = await b.turns.harness.models.save(USER, { name: "Default Model", provider: "deepseek", auth: "key", model: "deepseek-chat" }, "sk-def-0123456789abcdef");
  const lead = await b.turns.harness.models.save(USER, { name: "Lead Model", provider: "deepseek", auth: "key", model: "deepseek-chat" }, "sk-lead-0123456789abcdef");
  await b.turns.harness.models.setDefault(USER, def.id);
  const dir = join(b.app.paths.files, ".agents", "author");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "config.yml"), `connection: ${lead.id}\n`, "utf8");
  return { leadId: lead.id, defaultId: def.id };
}

/** Plays a turn and waits for it to settle. */
async function play(b: TurnBed, said: string): Promise<string> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "normal" });
  expect(out.error).toBeNull();
  const turn = await settledTurn(b, out.generationId!);
  return turn.id;
}

/** Records a beat covering reply `message` (and optionally extra messages) in the story record. */
function beatAnswer(messages: readonly number[], replyText: string): Answer[] {
  return [
    {
      pieces: [
        { text: "<intent>Reply and record the beat.</intent>" },
        { text: `<reply>${replyText}</reply>` },
        { call: "story_record", args: { operations: messages.map((message) => ({ op: "beat", text: `Beat at message ${message}.`, message })) } },
      ],
    },
    { pieces: [{ text: "Recorded." }] },
  ];
}

function longMessage(tag: string, chars: number): string {
  const unit = `${tag} The lantern turns steadily above the wet basalt point while gulls circle. `;
  return unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars);
}

function shortMessage(tag: string): string {
  return `${tag} Quiet sea.`;
}

function keptHistoryIds(b: TurnBed, requestIndex: number): string[] {
  const req = b.requests[requestIndex]!;
  const carried = b.turns.prompts.carried(USER, req.scope.turn);
  return (carried?.layout.messages ?? []).flatMap((m) => m.parts.flatMap((p) => (p.kind === "history" && p.source !== undefined ? [p.source.id] : [])));
}

describe("the history window bounded in tokens", () => {
  test("a chat of long covered messages is cut at the token bound against the lead's connection while a chat of short messages with the same message count is not cut", async () => {
    const globalLong = ["tokens:", "  charsPerToken: 4", "history:", "  window: 40", "  windowTokens: 350", ""].join("\n");
    const longAnswers: Answer[] = [
      ...beatAnswer([0, 2], longMessage("R1", 400)),
      ...beatAnswer([4], longMessage("R2", 400)),
      ...beatAnswer([6], longMessage("R3", 400)),
      replying(longMessage("R4", 80)),
    ];
    const bLong = await bed({ answers: longAnswers, messages: [{ id: "m0", role: "assistant", content: longMessage("G0", 400) }], global: globalLong });
    const { leadId } = await configureLeadConnection(bLong);

    const countedConnections: (string | null)[] = [];
    const origCount = bLong.turns.harness.models.count.bind(bLong.turns.harness.models);
    bLong.turns.harness.models.count = async (scope, connection, prompt) => {
      countedConnections.push(connection);
      return origCount(scope, connection, prompt);
    };

    await play(bLong, longMessage("U1", 400));
    await play(bLong, longMessage("U2", 400));
    await play(bLong, longMessage("U3", 400));
    await play(bLong, longMessage("U4", 400));

    expect(countedConnections.length).toBeGreaterThan(0);
    expect(countedConnections.every((c) => c === leadId)).toBe(true);
    const reqLong = bLong.requests.at(-1)!;
    expect(reqLong.leftOut?.length ?? 0).toBeGreaterThan(0);
    const keptLong = keptHistoryIds(bLong, bLong.requests.length - 1);
    // At most 3 messages of 100 tokens fit within 350 tokens.
    expect(keptLong.length).toBeLessThanOrEqual(3);

    // Same message count (8 history messages before reply) with short messages fits under 350 tokens and is NOT cut.
    const shortAnswers: Answer[] = [
      ...beatAnswer([0, 2], shortMessage("R1")),
      ...beatAnswer([4], shortMessage("R2")),
      ...beatAnswer([6], shortMessage("R3")),
      replying(shortMessage("R4")),
    ];
    const bShort = await bed({ answers: shortAnswers, messages: [{ id: "m0", role: "assistant", content: shortMessage("G0") }], global: globalLong });
    await configureLeadConnection(bShort);
    await play(bShort, shortMessage("U1"));
    await play(bShort, shortMessage("U2"));
    await play(bShort, shortMessage("U3"));
    await play(bShort, shortMessage("U4"));

    const reqShort = bShort.requests.at(-1)!;
    expect(reqShort.leftOut).toEqual([]);
    expect(keptHistoryIds(bShort, bShort.requests.length - 1).length).toBe(8);
  }, LIMIT_MS);

  test("with the default (null), long covered messages are not cut", async () => {
    const globalDefault = ["tokens:", "  charsPerToken: 4", "history:", "  window: 40", ""].join("\n");
    const answers: Answer[] = [
      ...beatAnswer([0, 2], longMessage("R1", 400)),
      ...beatAnswer([4], longMessage("R2", 400)),
      ...beatAnswer([6], longMessage("R3", 400)),
      replying(longMessage("R4", 80)),
    ];
    const b = await bed({ answers, messages: [{ id: "m0", role: "assistant", content: longMessage("G0", 400) }], global: globalDefault });
    await configureLeadConnection(b);
    await play(b, longMessage("U1", 400));
    await play(b, longMessage("U2", 400));
    await play(b, longMessage("U3", 400));
    await play(b, longMessage("U4", 400));

    const req = b.requests.at(-1)!;
    expect(req.leftOut).toEqual([]);
    expect(keptHistoryIds(b, b.requests.length - 1).length).toBe(8);
  }, LIMIT_MS);

  test("uncovered messages are never cut even when exceeding the token bound", async () => {
    const globalTight = ["tokens:", "  charsPerToken: 4", "history:", "  window: 40", "  windowTokens: 250", ""].join("\n");
    const initial: ChatMessage[] = [{ id: "m0", role: "assistant", content: longMessage("G0", 400) }];
    const answers: Answer[] = [
      // Turn 1 records beats covering m0..m2 (greeting + U1 + R1).
      ...beatAnswer([0, 2], longMessage("R1", 400)),
      // Turns 2..4 record nothing -> m3..m7 are uncovered (~500 tokens > 250).
      replying(longMessage("R2", 400)),
      replying(longMessage("R3", 400)),
      replying(longMessage("R4", 80)),
    ];
    const b = await bed({ answers, messages: initial, global: globalTight });
    await configureLeadConnection(b);

    await play(b, longMessage("U1", 400));
    await play(b, longMessage("U2", 400));
    await play(b, longMessage("U3", 400));
    await play(b, longMessage("U4", 400));

    // Covered m0..m2 are cut; uncovered m3..m7 (5 messages * 100 tokens = 500 tokens > 250) are ALL kept.
    const kept = keptHistoryIds(b, b.requests.length - 1);
    const msgs = b.host.chats.get(CHAT)!.messages;
    expect(kept).toEqual([msgs[3]!.id, msgs[4]!.id, msgs[5]!.id, msgs[6]!.id, msgs[7]!.id]);

    // Window marker route reports the same first kept message.
    const marker = await b.page<{ on: boolean; first: string | null; above: number; uncovered: number }>("GET", `/api/v1/chats/${CHAT}/window`);
    expect(marker.status).toBe(200);
    expect(marker.body).toMatchObject({ on: true, first: msgs[3]!.id, above: 3, uncovered: 0 });
  }, LIMIT_MS);

  test("prompt front stays stable across consecutive turns between cuts when step is set", async () => {
    // Each message = 100 tokens (400 chars / 4). Bound = 600 tokens (6 messages), step = 3 (stride = 4).
    const globalStepped = ["tokens:", "  charsPerToken: 4", "history:", "  window: 40", "  step: 3", "  windowTokens: 600", ""].join("\n");
    const answers: Answer[] = [
      ...beatAnswer([0, 2], longMessage("R1", 400)),
      ...beatAnswer([4], longMessage("R2", 400)),
      ...beatAnswer([6], longMessage("R3", 400)),
      ...beatAnswer([8], longMessage("R4", 400)),
      ...beatAnswer([10], longMessage("R5", 400)),
      ...beatAnswer([12], longMessage("R6", 400)),
      replying(longMessage("R7", 80)),
    ];
    const initial: ChatMessage[] = [{ id: "m0", role: "assistant", content: longMessage("G0", 400) }];
    const b = await bed({ answers, messages: initial, global: globalStepped });
    await configureLeadConnection(b);

    await play(b, longMessage("U1", 400)); // m0, m1 (200t <= 600) -> front m0
    await play(b, longMessage("U2", 400)); // m0..m3 (400t <= 600) -> front m0
    await play(b, longMessage("U3", 400)); // m0..m5 (600t <= 600) -> front m0
    await play(b, longMessage("U4", 400)); // m0..m7 (800t > 600, minFirst=2 -> stride 4 -> m4)
    await play(b, longMessage("U5", 400)); // m4..m9 (600t <= 600) -> stays at m4
    await play(b, longMessage("U6", 400)); // m4..m11 (800t > 600, minFirst=6 -> stride 8 -> m8)
    await play(b, longMessage("U7", 400)); // m8..m13 (600t <= 600) -> stays at m8

    const msgs = b.host.chats.get(CHAT)!.messages;
    const fronts = b.requests.map((_, idx) => keptHistoryIds(b, idx)[0]);
    expect(fronts).toEqual([
      msgs[0]!.id,
      msgs[0]!.id,
      msgs[0]!.id,
      msgs[4]!.id,
      msgs[4]!.id,
      msgs[8]!.id,
      msgs[8]!.id,
    ]);
  }, LIMIT_MS);
});
