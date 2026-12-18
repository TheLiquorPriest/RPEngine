// Commit (plan §6.3, §10.8, §10.10): a turn is tied to what its generation saved, read back from the
// swipe that generation wrote, whatever swipe the player looks at by then and whether or not the end
// was heard; and what a continue recorded leaves with it when it saves nothing new. Played through the
// stand-in Lumiverse as the player would, a continue sent and saved as Lumiverse does it, with the
// preset's own postfix: where a test leans on a single space, the bed's preset says it, as Lumiverse's
// default preset does (`src/auth/default-preset.ts:316`). Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { textHash } from "../../src/adapter/lumiverse/wire";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(options: TurnBedOptions): Promise<TurnBed> {
  const b = await openTurnBed({ global: `calls:\n  retries: 0\n${options.global ?? ""}`, ...options });
  beds.push(b);
  return b;
}

async function play(b: TurnBed, type: "normal" | "swipe" | "regenerate" | "continue", said?: string): Promise<string> {
  if (said !== undefined) b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type });
  expect(out.error).toBeNull();
  return out.generationId!;
}

/** Lumiverse's `GENERATION_ENDED` and `GENERATION_STOPPED` stop reaching RPE's sockets until the returned function is called: RPE misses them. */
function missEnds(b: TurnBed): () => void {
  const send = b.host.sockets;
  b.host.sockets = (event, payload, user) => {
    if (event !== "GENERATION_ENDED" && event !== "GENERATION_STOPPED") send?.(event, payload, user);
  };
  return () => {
    b.host.sockets = send;
  };
}

/**
 * Follows the chat on RPE's live hub as a page does, and gives what a page that reads again at each `state` push would find then:
 * `read` of the moment, once for each push.
 */
function onStatePush<T>(b: TurnBed, read: () => T): T[] {
  const found: T[] = [];
  b.app.live.follow(CHAT, {
    take: (batch) => {
      for (const event of batch.events) if (event.kind === "state") found.push(read());
      return true;
    },
  });
  return found;
}

/** What the Author was sent in the model's `n`th request, as one text. */

describe("a turn is tied to the swipe its generation wrote", () => {

  test("a page following the chat is told its state changed once the turn is tied, and reading again then finds the turn on the chat's path", async () => {
    const b = await bed({ answers: [replying("The lamp turns.")] });
    const store = b.turns.store.user(USER);
    const found = onStatePush(b, () => store.path(CHAT).then((entries) => entries.flatMap((e) => (e.turn === null ? [] : [e.turn]))));
    const turn = await settledTurn(b, await play(b, "normal", "I climb the stairs."));
    const snapshots = await Promise.all(found);
    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots.at(-1)).toEqual([turn.id]);
  });
});

describe("a turn whose preset has a prefill", () => {
  test("is tied to the message Lumiverse saved and announced with the prefill in front, by the hash of what was stored", async () => {
    const b = await bed({ answers: [replying("turns, and the sea is loud."), replying("Wren nods.")] });
    // Lumiverse sends the preset's start of the reply as a partial last message and saves it in front of the model's text (`generate.service.ts:3702-3722`, `:4161`, `:4189`).
    b.host.presets.get(PRESET)!.assistantPrefill = "The lamp ";
    const generation = await play(b, "normal", "I climb the stairs.");
    const turn = await settledTurn(b, generation);
    const saved = "The lamp turns, and the sea is loud.";
    const ended = b.host.events.find((e) => e.event === "GENERATION_ENDED")!.payload as { content: string; messageId: string };
    expect(ended.content).toBe(saved);
    expect(b.host.chats.get(CHAT)!.messages.at(-1)!).toMatchObject({ id: ended.messageId, content: saved });
    // RPE's own reply is the model's text alone; the turn is tied to what was stored, with the prefill in front.
    expect(turn).toMatchObject({ status: "done", message: ended.messageId, hash: textHash(saved) });
  });
});

describe("every step of the commit (plan §10.8)", () => {
  test("tied by the saved id: a new reply's turn is tied to the message id Lumiverse saved it under, with the saved text's hash", async () => {
    const b = await bed({ answers: [replying("The lamp turns.")] });
    const generation = await play(b, "normal", "I climb the stairs.");
    const turn = await settledTurn(b, generation);
    const saved = b.db.rows("SELECT id, content FROM messages WHERE chat_id = ? ORDER BY index_in_chat DESC LIMIT 1", CHAT)[0]!;
    expect(String(saved.content)).toBe("The lamp turns.");
    expect(turn).toMatchObject({ status: "done", message: String(saved.id), hash: textHash("The lamp turns.") });
    expect(await b.turns.runs.byGeneration(USER, generation)).toMatchObject({ saved: null });
  });

  test("a missed end tied at the next intake: a new reply whose end RPE never heard is tied to what Lumiverse saved when the next turn comes in", async () => {
    const b = await bed({ answers: [replying("The lamp turns."), replying("Wren nods.")] });
    const hear = missEnds(b);
    const first = await play(b, "normal", "I climb the stairs.");
    await b.until("the first run to be over", async () => (await b.turns.runs.ofChat(USER, CHAT)).length === 0);
    const store = b.turns.store.user(USER);
    const firstTurn = (await b.turns.runs.byGeneration(USER, first))!.turn;
    expect((await store.turn(firstTurn))?.status).toBe("open");
    hear();

    await settledTurn(b, await play(b, "normal", "I wait for the light."));
    const saved = b.db.rows("SELECT id FROM messages WHERE chat_id = ? AND content = ?", CHAT, "The lamp turns.")[0]!;
    expect(await store.turn(firstTurn)).toMatchObject({ status: "done", message: String(saved.id), hash: textHash("The lamp turns.") });
    expect((await b.turns.runs.byGeneration(USER, first))?.settled).not.toBeNull();
  });

  test("a missed continue end tied at the next intake: the continue's turn is tied to the joined text Lumiverse saved when the next turn comes in", async () => {
    const b = await bed({ answers: [replying("The lamp turns."), replying("Then it stops."), replying("Wren nods.")] });
    const turn = await settledTurn(b, await play(b, "normal", "I climb the stairs."));
    b.host.presets.get(PRESET)!.continuePostfix = " ";
    const hear = missEnds(b);
    const goneOn = await play(b, "continue");
    await b.until("the continue's run to be over", async () => (await b.turns.runs.ofChat(USER, CHAT)).length === 0);
    const store = b.turns.store.user(USER);
    expect((await b.turns.runs.byGeneration(USER, goneOn))?.settled).toBeNull();
    expect((await store.turn(turn.id))?.hash).toBe(textHash("The lamp turns."));
    hear();

    await settledTurn(b, await play(b, "normal", "I wait for the light."));
    expect(await store.turn(turn.id)).toMatchObject({ status: "done", message: turn.message, hash: textHash("The lamp turns. Then it stops.") });
    expect((await b.turns.runs.byGeneration(USER, goneOn))?.settled).not.toBeNull();
  });
});
