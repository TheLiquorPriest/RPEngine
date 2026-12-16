// §5.resiliency, §5.1–3. Real Stock standing documents and page credentials
// on the ordinary mounted server, with scripted turns and no external model.
import { expect, spyOn, test } from "bun:test";
import type { BoardRead } from "../../src/shared/board";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, USER, type TurnBed } from "./bed";

const chatPath = `/api/v1/chats/${CHAT}`;
const board = chatPath + "/board";
const generate = (b: TurnBed) => b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
// Stock caches the bound methods of its API proxy. Observe those public
// methods at the host boundary without replacing their implementations.
function observeSessions(b: TurnBed) {
  return b.turns.harness.sessions = { ...b.turns.harness.sessions };
}
async function read(b: TurnBed, url = board) {
  const reply = await b.page<BoardRead>("GET", url);
  expect(reply.status).toBe(200);
  return reply.body;
}

test("one bounded idle slice for 45 standing sessions, keyed controls and no standing walks", async () => {
  const b = await openTurnBed({ answers: [replying("The bell rings.")] });
  try {
    const keys = Array.from({ length: 44 }, (_, i) => "clerk" + i);
    await Promise.all(keys.map(key => Bun.write(`${b.app.paths.files}/.agents/${key}/agent.yml`,
      "description: Clerk\ntier: head\nlane: engine\nstanding: true\nenabled: true\n")));
    b.host.send(CHAT, "Ring the bell.");
    const turn = await settledTurn(b, (await generate(b)).generationId!);
    const { live } = b.turns.harness;
    await Promise.all(keys.map(key => live.tell(USER, CHAT, "@" + key, "Wait.", { wake: false, turn: turn.id })));
    const sessions = observeSessions(b);
    const walks = spyOn(sessions, "standing");
    const slices = spyOn(sessions, "standingPage");
    const keyed = spyOn(sessions, "standingSummary");
    const limits = b.app.config.live;
    const first = await read(b);
    expect(first.activeComplete).toBeTrue();
    expect(first.choices).toHaveLength(45);
    const choice = first.choices!.find(c => c.kind === "session" && c.key === "clerk42")!;
    const { press } = choice;
    expect(choice).toMatchObject({ idle: true, held: false });
    const request = slices.mock.calls[0]![2]!;
    expect(request.limit).toBe(limits.boardReadRows - first.rows.length);
    expect(request.bytes).toBeGreaterThan(0);
    expect(request.bytes).toBeLessThan(limits.boardReadBytes);
    expect(request.signal).toBeInstanceOf(AbortSignal);
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(limits.boardReadBytes);
    expect(first.next).toBeTruthy();
    const more = board + "?cursor=" + first.next;
    const next = await read(b, more);
    expect(next.asOf).toBe(first.asOf);
    expect(next.activeComplete).toBeUndefined();
    expect(next.choices).toBeUndefined();
    const { run, scope, generation } = first.runs[0]!;
    const query = new URLSearchParams({ chat: CHAT, session: scope.session, turn: turn.id, generation });
    const exact = await read(b, `/api/v1/runs/${run}/board?${query}`);
    expect(exact.activeComplete).toBeUndefined();
    expect(exact.choices).toBeUndefined();
    expect(slices).toHaveBeenCalledTimes(1);
    expect(keyed).not.toHaveBeenCalled();
    const pause = chatPath + "/sessions/clerk42/pause";
    const token = await b.app.auth.mintPageToken(USER, "extension");
    const wrongReader = await fetch(b.listening.url + pause, { method: "POST",
      headers: { authorization: "Bearer " + token.token, "content-type": "application/json" },
      body: JSON.stringify({ press: { ...press, op: "another" } }) });
    expect(wrongReader.status).toBe(409);
    await wrongReader.text();
    expect((await b.page("POST", pause, { press: { ...press, op: "old", sessionIncarnation: "earlier" } })).status).toBe(409);
    keyed.mockClear();
    const hold = { press: { ...press, op: "hold" } };
    const saved = await b.page("POST", pause, hold);
    expect(saved.body).toMatchObject({ done: true });
    expect(await b.page("POST", pause, hold)).toEqual(saved);
    expect(keyed).toHaveBeenCalledTimes(2);
    expect(keyed.mock.calls.every(([u, chat, key, signal]) =>
      u === USER && chat === CHAT && key === "clerk42" && signal instanceof AbortSignal)).toBeTrue();
    expect((await b.page("POST", pause, { press: { ...press, op: "stale" } })).status).toBe(409);
    expect(slices).toHaveBeenCalledTimes(1);
    const held = (await read(b)).choices!.find(c => c.kind === "session" && c.key === "clerk42")!;
    expect(held).toMatchObject({ held: true, press: { sessionIncarnation: press.sessionIncarnation } });
    expect(held.press.rev).not.toBe(press.rev);
    const { chat, ...stamp } = held.press;
    const release = chatPath + "/live/sessions/clerk42/let-go?" + new URLSearchParams({ ...stamp, op: "release" });
    expect((await b.page("POST", release)).body).toMatchObject({ done: true });
    limits.boardReadRows = first.rows.length + 2;
    const small = await read(b);
    expect(slices.mock.calls.at(-1)![2]!.limit).toBe(2);
    expect(small.choices).toHaveLength(2);
    const inbox = { press: { ...small.choices![0].press, op: "words" }, to: "@author", text: "Later.", wake: false };
    expect((await b.page("POST", chatPath + "/say", inbox)).body).toMatchObject({ became: "inbox" });
    expect(slices).toHaveBeenCalledTimes(3);
    expect(walks).not.toHaveBeenCalled();
  } finally { await b.close(); }
});

test("a delayed or unavailable idle source leaves status responsive and cannot hide active Stop", async () => {
  const b = await openTurnBed({ answers: [replying("Silence.")] });
  const gate = b.model.gate();
  const delay = Promise.withResolvers<void>();
  try {
    await Bun.write(b.app.paths.files + "/.agents/clerk/agent.yml",
      "description: Clerk\ntier: head\nlane: engine\nstanding: true\nenabled: true\n");
    b.host.send(CHAT, "Listen.");
    const turn = await settledTurn(b, (await generate(b)).generationId!);
    const sessions = observeSessions(b);
    const entered = Promise.withResolvers<void>();
    const idle = spyOn(sessions, "standingPage").mockImplementationOnce(async () => {
      entered.resolve();
      await delay.promise;
      throw Error("offline");
    });
    const pending = read(b);
    await entered.promise;
    expect((await b.page("GET", "/api/v1/status")).status).toBe(200);
    delay.resolve();
    const quiet = await pending;
    expect(quiet.activeComplete).toBeTrue();
    expect(quiet.runs[0]?.source).toBe("history");
    expect(quiet.choices).toBeUndefined();
    const prior = await read(b);
    const idlePress = prior.choices!.find(c => c.kind === "session" && c.key === "author")!.press;
    await b.app.writes.run(db => db.run("UPDATE turn_run SET trace_run=NULL WHERE user=? AND turn=?", [USER, turn.id]));
    expect((await b.page("GET", board + "?cursor=" + prior.next)).status).toBe(409);
    expect((await b.page("POST", chatPath + "/sessions/author/pause", { press: { ...idlePress, op: "changed" } })).status).toBe(409);
    expect(await read(b)).toMatchObject({ activeComplete: true, gaps: [{ reason: "unknown" }] });
    b.model.add({ pieces: [{ hold: gate }, { text: "A new bell." }] });
    b.host.send(CHAT, "Listen again.");
    const ongoing = generate(b);
    try {
      await b.model.received(2);
      idle.mockClear();
      // The adapter can precede its Stock head. Its absence here is
      // uncertain even when the only other gap belongs to history.
      const live = b.turns.harness.live = { ...b.turns.harness.live };
      const stock = spyOn(live, "running").mockReturnValue([]);
      try { expect((await read(b)).activeComplete).toBeFalse(); }
      finally { stock.mockRestore(); }
      const current = b.turns.runs.ofChat(USER, CHAT)[0];
      expect(await live.tell(USER, CHAT, "@clerk", "Wait.", { wake: false, turn: current.turn })).toBe("inbox");
      const together = await read(b);
      const clerk = together.choices!.find(c => c.kind === "session" && c.key === "clerk")!;
      expect(clerk).toMatchObject({ idle: true });
      expect(together.choices!.filter(c => c.kind === "session" && c.key === "author")).toMatchObject([{ idle: false }]);
      expect((await b.page("POST", chatPath + "/sessions/clerk/pause",
        { press: { ...clerk.press, op: "clerk" } })).body).toMatchObject({ done: true });
      const reader = "/api/v1/live/board-reader?chat=" + CHAT;
      expect((await b.page("GET", reader)).body).toMatchObject({ access: together.access, scope: together.scope });
      expect((await b.page("GET", reader + "&turn=" + turn.id)).body).toMatchObject({ scope: { turn: turn.id } });
      expect((await read(b, board + "?turn=" + turn.id)).scope.turn).toBe(turn.id);
      idle.mockClear();
      idle.mockImplementationOnce(async (_, __, request) => {
        await new Promise<void>(resolve => request!.signal!.addEventListener("abort", () => resolve(), { once: true }));
        throw request!.signal!.reason;
      });
      const active = await read(b);
      expect(active.scope).toEqual(together.scope);
      expect(active.scope).toMatchObject({ turn: current.turn, attempt: current.id });
      expect(idle.mock.calls[0][2]!.signal!.aborted).toBeTrue();
      expect(active.activeComplete).toBeTrue();
      expect(active.more).toBeTrue();
      const { chat, turn: id, ...stamp } = active.choices!.find(c => c.kind === "turn")!.press;
      expect(stamp.attempt).toBe(b.turns.runs.running(USER, id!)!.id);
      expect(active.runs[0]?.path.attempt).toBe(stamp.attempt);
      const history = await read(b, board + "?cursor=" + active.next);
      expect(history.gaps).toContainEqual({ reason: "unknown" });
      expect(idle).toHaveBeenCalledTimes(1);
      const author = active.runs[0]!.sessions!.find(s => s.key === "author")!;
      expect(stamp.sessionIncarnation).toBe(author.stretch);
      const stop = (op: string, attempt = stamp.attempt!) => b.page("POST", chatPath + "/turns/" + id + "/stop?"
        + new URLSearchParams({ ...stamp, confirmTurn: id!, op, attempt }));
      const stale = { ...stamp, chat, turn: id, confirmTurn: id, op: "replaced", generation: "replaced" };
      expect((await b.page("POST", "/api/v1/runs/" + stamp.run + "/stop", { kind: "turn", press: stale })).status).toBe(409);
      const replaced = { ...stale, generation: stamp.generation, op: "earlier", sessionIncarnation: "earlier" };
      expect((await b.page("POST", "/api/v1/runs/" + stamp.run + "/stop", { kind: "turn", press: replaced })).status).toBe(409);
      expect((await stop("wrong", "old")).status).toBe(409);
      expect((await stop("stop")).body).toMatchObject({ stopped: true, receipt: { state: "effective" } });
    } finally { gate.open(); await ongoing; }
  } finally { delay.resolve(); gate.open(); await b.close(); }
});
