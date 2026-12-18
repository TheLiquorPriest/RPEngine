// §4.58. Next-message policy and the changes staged before release.

import { afterEach, describe, expect, test } from "bun:test";
import { groupOf } from "../../src/app/setting-list";
import { ON_NEXT_MESSAGE, TURN_DEFAULTS, TURN_SETTINGS } from "../../src/turn";
import { world } from "../iface/rig";
import { AUTHOR_WINDOW, CHAT, openTurnBed, playsWorld, replying, type TurnBed, type TurnBedOptions, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(options: TurnBedOptions): Promise<TurnBed> {
  const b = await openTurnBed(options);
  beds.push(b);
  return b;
}


describe("turn.onNextMessage setting and grouping (4.58 (d))", () => {
  test("turn.onNextMessage is declared with exact 4.01 §4.2 words and grouped under The next message in Turns and replies", () => {
    const def = TURN_SETTINGS.find((s) => s.key === "turn.onNextMessage");
    expect(def).toBeDefined();
    expect(def!.default).toBe("ask");
    expect(TURN_DEFAULTS.onNextMessage).toBe("ask");
    expect(ON_NEXT_MESSAGE).toEqual(["ask", "wait", "stop", "go on"]);
    expect(def!.name).toBe("When you write before the last turn is recorded");
    expect(def!.about).toBe(
      "What happens to a message you send while the last turn's record is still being written. ask: you are asked each time, under the last reply, with what is still owed. wait: the message is held until nothing is owed. go on: the work still owed stops where it stands, what it recorded is kept, your message is played at once, and the rest is recorded after the new reply. Nothing owed is dropped either way.",
    );
    expect(groupOf(def!)).toMatchObject({ group: "The next message", section: "Turns and replies" });
  });
});

describe("next-message gate walk (4.01-workflows §11, 4.58 Done when)", () => {

  test("turn:staged keeps a posting without a journal annotation and excludes a later one by release ordinal", async () => {
    const b = await bed({ answers: [] });
    await playsWorld(b, world());
    const u = b.turns.store.user(USER);
    const post = (amount: number) => ({
      lane: "engine" as const, op: "post", by: "gm",
      value: { type: "post", memo: "toll", lines: [{ account: "acct_wren", amount: -amount }, { account: "economy.external:bram", amount }] },
    });
    const { turn, early, late } = await b.app.writes.run(async () => {
      const turn = await u.beginTurn({ chat: CHAT, kind: "new" });
      const target = { kind: "turn" as const, turn: turn.id };
      const early = (await u.record(target, [post(300)])).changes[0]!;
      await b.turns.ledger.captureReleaseWatermark(USER, turn.id, early.created);
      const late = (await u.record(target, [post(200)])).changes[0]!;
      await u.tieTurn(turn.id, { message: "m-toll", hash: "toll", date: 1000, status: "done" });
      return { turn, early, late };
    });
    const [staged] = await b.turns.given(
      { user: USER, chat: CHAT, session: "sess-toll", turn: turn.id },
      { id: "preview", definition: "clerk", key: "clerk" },
      ["turn:staged"], { task: "", preview: true },
    );
    expect(staged?.text).toContain(`"change":${early.id}`);
    expect(staged?.text).toContain('"amount":-300');
    expect(staged?.text).toContain('"account":"economy.external:bram"');
    expect(staged?.text).not.toContain(`"change":${late.id}`);
    expect(staged?.text).not.toContain('"amount":-200');
  });

  test("turn:staged computes per-move clock deltas relative to each preceding move rather than turn start", async () => {
    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      global: "offscreen:\n  on: false\n",
      answers: [replying("Two hours pass on the pier.")],
    });
    await playsWorld(b, world());
    const u = b.turns.store.user(USER);
    const turn = await b.app.writes.run(async () => {
      const t = await u.beginTurn({ chat: CHAT, kind: "new" });
      await u.record({ kind: "turn", turn: t.id }, [
        { lane: "engine", op: "clock", value: { type: "clock", minutes: 30 }, by: "gm" },
        { lane: "engine", op: "clock", value: { type: "clock", minutes: 45 }, by: "gm" },
      ]);
      await u.tieTurn(t.id, { message: "m-staged-delta", hash: "h-sd", date: 1000, status: "done" });
      return t;
    });
    const [stagedView] = await b.turns.given(
      { user: USER, chat: CHAT, session: "sess-delta", turn: turn.id },
      { id: "clerk-preview", definition: "clerk", key: "clerk" },
      ["turn:staged"],
      { task: "", preview: true },
    );
    const txt = stagedView?.text ?? "";
    expect(txt).toContain("8:00 AM to Sat 1 Mar 2031, 8:30 AM");
    expect(txt).toContain("8:30 AM to Sat 1 Mar 2031, 9:15 AM");
    expect(txt).not.toContain("8:00 AM to Sat 1 Mar 2031, 9:15 AM");
  });
});
