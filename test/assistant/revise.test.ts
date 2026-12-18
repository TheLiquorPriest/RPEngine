// The Assistant's `revisions` family (plan 3.2.2 build 4 §2.1.10, task 4.15): a talk of a chat is offered turn_revise,
// turn_revision_read, turn_revision_apply and turn_revision_discard, and each calls the turn lane's revisions as the routes read them:
// a revision started with his words runs the Author and adds its reply as a new swipe; one whose swipe Lumiverse refused waits to be
// pasted and is added when tried again; a failed one is discarded; an applied one is not, and every refusal reaches the Assistant whole,
// in RPE's own words. Played through the stand-in Lumiverse on the scripted model. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import type { Answer } from "../turn/bed";
import type { RevisionShown } from "../../src/turn/revise";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** A model call that fails at once: a revision's run made to end with no reply. */
const DOWN: Answer = { error: "The provider is down." };

/** A bed whose failed model calls are not tried again, so a revision made to fail fails its one call. */
async function bed(answers: Answer[]): Promise<TurnBed> {
  const b = await openTurnBed({ global: "calls:\n  retries: 0\n", answers });
  beds.push(b);
  return b;
}

/** The bed's chat plays a turn: its id and its message. */
async function play(b: TurnBed, said: string): Promise<{ id: string; message: string }> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  const turn = await settledTurn(b, out.generationId!);
  return { id: turn.id, message: turn.message! };
}

/** The revision an answer carried. */
function revisionIn(answer: ToolResult | undefined): RevisionShown {
  const first = dataOf(answer)[0] as JsonObject | undefined;
  if (first?.revision === undefined) throw new Error(`the answer carried no revision: ${linesOf(answer).join(" ")}`);
  return first.revision as unknown as RevisionShown;
}

/** Waits for a revision's run and its landing to be over. */
async function ended(b: TurnBed, id: string): Promise<void> {
  await b.until(`the revision ${id} to end`, async () => {
    const read = await b.page<RevisionShown>("GET", `/api/v1/chats/${CHAT}/revisions/${id}`);
    return read.status === 200 && read.body.status !== "running" && b.turns.runs.ofChat(USER, CHAT).length === 0 ? true : null;
  });
}

/** A message's swipes as Lumiverse holds them. */
function swipesOf(b: TurnBed, message: string): string[] {
  return JSON.parse(String(b.db.rows("SELECT swipes FROM messages WHERE id = ?", message)[0]!.swipes)) as string[];
}

test("a talk of a chat finds the four tools in the revisions family, and a turn's session does not", async () => {
  const b = await bed([]);
  const offer = await talkOffer(b, TALK_OF_CHAT);
  for (const name of ["turn_revise", "turn_revision_read", "turn_revision_apply", "turn_revision_discard"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "revisions" });
  expect((await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" })).names).not.toContain("turn_revise");
}, 60_000);

test("turn_revise starts a revision with his words, turn_revision_read follows it to its new swipe, and a discard of it is refused whole with how it is undone", async () => {
  const b = await bed([replying("The lamp turns."), replying("The lamp turns, and Wren waits on the stair.", "Wren is there.")]);
  const turn = await play(b, "I climb the stairs.");
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const started = await offer.call("turn_revise", { turn: turn.id, change: "Wren should be on the stair." });
  expect(started?.error).toBeUndefined();
  const begun = revisionIn(started);
  expect(begun).toMatchObject({ revises: turn.id, asked: "Wren should be on the stair." });
  expect(linesOf(started)[0]).toBe(`The revision ${begun.id} of turn ${turn.id} has started.`);
  expect(started?.details).toMatchObject({ receipt: { changed: [`chat:${CHAT}:revision:${begun.id}`], changes: [] } });
  await ended(b, begun.id);

  const read = await offer.call("turn_revision_read", { revision: begun.id });
  const applied = revisionIn(read);
  expect(applied).toMatchObject({ status: "applied", text: "The lamp turns, and Wren waits on the stair.", swipe: { message: turn.message, index: 1 } });
  expect(linesOf(read)[0]).toStartWith(`The revision ${begun.id} of turn ${turn.id} stands as a new swipe of message ${turn.message} (swipe 2), shown in the chat;`);
  expect(swipesOf(b, turn.message)).toEqual(["The lamp turns.", "The lamp turns, and Wren waits on the stair."]);

  const listed = await offer.call("turn_revision_read");
  expect(dataOf(listed)[0]).toMatchObject({ chat: CHAT, revisions: [{ id: begun.id, status: "applied" }] });

  const discard = await offer.call("turn_revision_discard", { revision: begun.id });
  expect(discard?.error).toBe(true);
  expect(linesOf(discard)).toEqual([`RPE did not do it, and nothing was changed: The revision ${begun.id} stands as a swipe of its reply (message ${turn.message}). To undo it, flip that message back to its earlier swipe in Lumiverse: the earlier reply and the turns after it show again.`]);
  expect(swipesOf(b, turn.message)).toHaveLength(2);
}, 60_000);

test("a swipe Lumiverse refuses waits to be pasted with the refusal, turn_revision_apply adds it once Lumiverse takes it, and a failed revision is discarded", async () => {
  const b = await bed([replying("The lamp turns."), replying("The lamp gutters.", "The lamp gutters."), DOWN]);
  const turn = await play(b, "I climb the stairs.");
  const offer = await talkOffer(b, TALK_OF_CHAT);
  b.server.refuseSwipes = "a content processor would not take it";

  const id = revisionIn(await offer.call("turn_revise", { turn: turn.id, change: "Let the lamp gutter." })).id;
  await ended(b, id);
  const waiting = await offer.call("turn_revision_read", { revision: id });
  expect(revisionIn(waiting)).toMatchObject({ status: "paste", text: "The lamp gutters.", swipe: null });
  expect(linesOf(waiting)[0]).toContain("its text waits for the user to paste it");
  expect(linesOf(waiting)[0]).toContain("a content processor would not take it");
  expect(swipesOf(b, turn.message)).toEqual(["The lamp turns."]);

  b.server.refuseSwipes = null;
  const apply = await offer.call("turn_revision_apply", { revision: id });
  expect(revisionIn(apply)).toMatchObject({ status: "applied", swipe: { message: turn.message } });
  expect(swipesOf(b, turn.message)).toEqual(["The lamp turns.", "The lamp gutters."]);
  const again = await offer.call("turn_revision_apply", { revision: id });
  expect(again?.error).toBe(true);
  expect(linesOf(again)).toEqual([`RPE did not do it, and nothing was changed: The revision ${id} already stands as a swipe of its reply.`]);

  const failing = revisionIn(await offer.call("turn_revise", { turn: revisionIn(apply).turn, change: "Darker still." })).id;
  await ended(b, failing);
  expect(revisionIn(await offer.call("turn_revision_read", { revision: failing })).status).toBe("failed");
  const discarded = await offer.call("turn_revision_discard", { revision: failing });
  expect(revisionIn(discarded).status).toBe("discarded");
  expect(linesOf(discarded)[0]).toBe(`The revision ${failing} of turn ${revisionIn(apply).turn} is discarded. What was asked and what came of it can still be read.`);
  expect(swipesOf(b, turn.message)).toEqual(["The lamp turns.", "The lamp gutters."]);
}, 60_000);

test("a revision RPE refuses reaches the Assistant whole, in RPE's own words, and nothing is begun", async () => {
  const b = await bed([replying("The lamp turns.")]);
  const turn = await play(b, "I climb the stairs.");
  await b.app.writes.run((db) => db.run('DELETE FROM turn_prompt WHERE "user" = $1 AND turn = $2', [USER, turn.id]));
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const pruned = await offer.call("turn_revise", { turn: turn.id, change: "Let the lamp gutter." });
  expect(pruned?.error).toBe(true);
  expect(linesOf(pruned)).toEqual([
    `RPE did not do it, and nothing was changed: Turn ${turn.id} cannot be revised: its own prompt was pruned from its folder, so its reply cannot be written again as the chat then stood. A chat keeps the prompts of as many of its newest turns as the setting retention.turnFolders keeps turn folders.`,
  ]);
  const none = await offer.call("turn_revision_read", { revision: "rev-none" });
  expect(linesOf(none)).toEqual(["RPE did not do it, and nothing was changed: This chat has no revision rev-none."]);
  expect(linesOf(await offer.call("turn_revision_read"))).toEqual([`The chat ${CHAT} has no revision of a past turn.`]);
  expect(await b.app.db.all('SELECT turn FROM turn_ledger WHERE "user"=?', [USER])).toHaveLength(1);
}, 60_000);
