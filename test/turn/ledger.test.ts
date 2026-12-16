// The turn ledger (patch 4.01 §4.1, 4.01-means.md §5.1, task 4.56):
// - A rig turn with an outline of 3 beats + end, 1 table, 1 helper, reply parts with beats, beat hours
//   from `turn.hoursWindow`, spots, inter-session speech, and clock movement with `offscreen.on`,
//   yielding a structured ledger with each beat (first line + people keys only), each piece + who woke
//   it, reply parts + beats + writer words, and owed items by rule (b).
// - Rule (b) edge cases: `engine` NOT owed when a person speaks as themselves with no engine staging or
//   promises; `offstage` NOT owed when the clock does not move or `offscreen.on` is false; Promises
//   read directly from the store record and held nowhere in the ledger.
// - Closing & reopening (c) + lifecycle states (d): `open` -> `replied` -> `settled`; a stopped or
//   failed piece closes nothing; a later turn's clean `owed` piece or person call closes items, and
//   swiping that later turn off the chat's path immediately reopens them and moves the turn back to
//   `replied`.
// - Kill make-up (4.87): deduplication of `(run, agent, call)` across a kill, killed run arriving under
//   its own id with its spend belonging to the turn, and cut-short calls keeping estimates as estimates
//   and never as money.
// - Ledger route (e): returns the ledger alone with no trace embedded, stays under a small fixed size
//   for a 50-piece turn, and piece trace is read separately by piece id.
// - Settings (f) & migration v30 -> v31: `turn.outlineWindow`, `turn.hoursWindow`, `turn.toldWindow`.
// Every name is invented.

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import type { AgentRef, JsonObject, TraceEvent, TraceRecord, Usage } from "rp-harness/contract";
import type { Answer } from "rp-harness/testing/rig";
import { migrate, Migrations } from "../../src/app/migrations";
import { landedItem } from "../../src/cast/perceive";
import { addCharacter } from "../../src/cast/record";
import { STORE_MIGRATIONS } from "../../src/store";
import { FoldAway } from "../../src/store/away";
import { groupOf } from "../../src/app/setting-list";
import type { ApiRoutes } from "../../src/shared/api";
import { extractPeopleKeys, HARNESS_MIGRATIONS, mergeCallsUsage, parseBeatFirstLine, pieceIdOf, TURN_DEFAULTS, TURN_SETTINGS, type TurnLedger } from "../../src/turn";
import { replyProblems } from "../app/call";
import { engine, tick } from "../store/fixtures";
import { world } from "../iface/rig";
import { AUTHOR_WINDOW, CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

type LedgerReply = ApiRoutes["GET /api/v1/chats/:chat/turns/:turn/ledger"]["reply"];
type PieceTraceReply = ApiRoutes["GET /api/v1/chats/:chat/turns/:turn/pieces/:piece/trace"]["reply"];

const call = (name: string, args: JsonObject, id: string): Answer => ({ pieces: [{ call: name, args, id }] });
const words = (text: string): Answer => ({ pieces: [{ text }] });

/** Recursively checks that no object anywhere in `value` carries a `trace` property. */
function hasTraceKey(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasTraceKey);
  for (const [k, v] of Object.entries(value)) {
    if (k === "trace") return true;
    if (hasTraceKey(v)) return true;
  }
  return false;
}

describe("turn ledger parsers, settings, and migration (4.56 (a), (f))", () => {
  test("extractPeopleKeys reads @character and @ensemble keys and ignores prose", () => {
    const text = "campfire weighty\n@character:c-wren argues with @ensemble:harbor-watch while @character:c-wren pours tea and @unknown:foo watches.";
    expect(parseBeatFirstLine(text)).toEqual({ firstLine: "campfire weighty", mode: "campfire", weighty: true });
    expect(extractPeopleKeys(text)).toEqual(["@character:c-wren", "@ensemble:harbor-watch"]);
  });

  test("turn.outlineWindow, turn.hoursWindow, and turn.toldWindow are declared with shipped defaults and grouped", () => {
    const byKey = new Map(TURN_SETTINGS.map((s) => [s.key, s]));
    expect(byKey.get("turn.outlineWindow")).toMatchObject({ default: "outline", name: "The window that holds a turn's outline" });
    expect(byKey.get("turn.hoursWindow")).toMatchObject({ default: "sandbox", name: "The window that holds each beat's hour" });
    expect(byKey.get("turn.toldWindow")).toMatchObject({ default: "told", name: "The window that holds what was settled for those who are told" });
    expect(TURN_DEFAULTS.outlineWindow).toBe("outline");
    expect(TURN_DEFAULTS.hoursWindow).toBe("sandbox");
    expect(TURN_DEFAULTS.toldWindow).toBe("told");
    for (const key of ["turn.outlineWindow", "turn.hoursWindow", "turn.toldWindow"]) {
      const def = byKey.get(key)!;
      expect(groupOf(def)).toMatchObject({ group: "Names RPE reads", section: "Turns and replies" });
    }
  });

  test("HARNESS_MIGRATIONS creates the v31 ledger and scopes its populated history in v39", () => {
    const db = new Database(":memory:");
    try {
      const m30 = new Migrations();
      m30.add("store", STORE_MIGRATIONS);
      m30.add("harness", HARNESS_MIGRATIONS.filter((m) => m.version <= 30));
      migrate(db, m30, { user: USER, version: "test", backups: null, now: () => 1000 });
      const m38 = new Migrations();
      m38.add("store", STORE_MIGRATIONS);
      m38.add("harness", HARNESS_MIGRATIONS.filter(m => m.version <= 38));
      const historyUpgrade = migrate(db, m38, { user: USER, version: "test", backups: null, now: () => 2000 });
      expect(historyUpgrade.applied.map(m => m.version)).toEqual([31, 32, 33, 34, 35, 36, 37, 38]);
      const tables = db
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'turn_ledger%' ORDER BY name")
        .all()
        .map((r) => r.name);
      expect(tables).toEqual([
        "turn_ledger",
        "turn_ledger_call",
        "turn_ledger_meta",
        "turn_ledger_owed",
        "turn_ledger_owed_close",
        "turn_ledger_part",
        "turn_ledger_piece",
        "turn_ledger_speech",
      ]);
      db.exec(`
        INSERT INTO call (rowid,user,run,agent,n,started,ended,definition,model,connection,input,cache_read,cache_write,output,stop,is_save,cost_known)
          VALUES (42,'u','r','a',1,2,3,'d','m','c',7,0,0,4,'end',1,1);
        INSERT INTO agent_sent (user,run,agent,started,ord,definition,name,tokens,chosen)
          VALUES ('u','r','a',1,0,'d','notes',8,'pin');
        INSERT INTO turn_ledger_piece (user,turn,id,run,agent,definition,state,started,ended)
          VALUES ('u','t','r::a','r','a','d','done',1,3);
        INSERT INTO turn_ledger_call (user,turn,run,agent,call,input,at)
          VALUES ('u','t','r','a',1,7,3);
        INSERT INTO turn_ledger_speech (seq,user,turn,run,"from","to",text,at)
          VALUES (13,'u','t','r','a','b','wave',3);
      `);
      const history = ["call", "agent_sent", "turn_ledger_piece", "turn_ledger_call", "turn_ledger_speech"];
      const before = history.map(table => db.query<Record<string, unknown>, []>(`SELECT rowid AS original, * FROM ${table}`).get());
      const latest = new Migrations();
      latest.add("store", STORE_MIGRATIONS);
      latest.add("harness", HARNESS_MIGRATIONS);
      const upgraded = migrate(db, latest, { user: USER, version: "test", backups: null, now: () => 3000 });
      expect(upgraded.applied.map(m => m.version)).toEqual([39, 40, 41, 42, 43, 44]);
      for (const [index, table] of history.entries()) {
        expect(db.query(`SELECT rowid AS original, * FROM ${table}`).all()).toEqual([
          { ...before[index], trace_scope: "", ...(table === "turn_ledger_speech" && { source_seq: null }) },
        ]);
      }
      expect(db.query("SELECT * FROM trace_projection").all()).toEqual([]);
      expect(db.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    } finally {
      db.close();
    }
  });
});

describe("turn ledger end-to-end rig turn (4.56 (a), (b), (e))", () => {
  test("a rig turn with 3 beats, 1 table, 1 helper, reply parts, hours, spots, and clock movement yields a complete ledger with no embedded trace", async () => {
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      global: "offscreen:\n  on: true\n",
      answers: [
        // 1. Author opens outline (3 beats + end), hours window (`sandbox`), and table window (`play/lantern`).
        call(
          "window",
          {
            make: {
              name: "outline",
              life: "turn",
              parts: [
                { name: "b01", text: "told\n@character:c-told leaves the lighthouse keys by the stove." },
                { name: "b02", text: "campfire weighty\n@character:c-wren and @ensemble:watchmen debate the signal." },
                { name: "b03", text: "asked\n@character:c-ask checks the harbor bell." },
                { name: "end", text: "ruled\n@character:c-wren latches the iron door." },
              ],
            },
          },
          "w-outline",
        ),
        // 2. Author opens sandbox window with a GM ruling `r01` (ignored as hour) and beat hour `b02`.
        call(
          "window",
          {
            make: {
              name: "sandbox",
              life: "turn",
              parts: [
                { name: "r01", text: "GM ruling: the wind holds steady." },
                { name: "b02", text: "08:15 — morning bell" },
              ],
            },
          },
          "w-sandbox",
        ),
        // 3. Author opens 1 table window (`play/lantern`) and wakes 1 standing session (`@gm`) via `say` (wait: true).
        call("window", { make: { name: "play/lantern", life: "turn", members: [{ who: "@gm", as: "writer" }], parts: [{ name: "scene", text: "Around the lantern table." }] } }, "w-table"),
        call("say", { to: "@gm", text: "Check the lantern table for b02.", wait: true }, "say-gm"),
        // 4. GM speaks into the table window and answers back.
        call("say", { to: "play/lantern", text: "The oil holds steady through the squall." }, "gm-table-say"),
        words("Table settled: lantern stays lit."),
        // 5. Author delegates to 1 helper (`reader`).
        call("delegate", { agent: "reader", brief: "Confirm the stove key note." }, "del-helper"),
        // 6. Helper (`reader`) answers.
        words("Confirmed: the stove key is brass."),
        // 7. Author moves the clock by 20 minutes via tool_use(world_apply) so `offstage` is owed (`offscreen.on` is true).
        call("tool_use", { name: "world_apply", args: { operations: [{ op: "pass_time", minutes: 20, source: "prose" }] } }, "wa-time"),
        // 8. Author drafts two reply parts naming their beats (`write_reply`) and releases them (`reply_release`).
        call("write_reply", { brief: "Write beats b01 and b02.", part: "p1", beats: ["b01", "b02"] }, "wr-1"),
        words("Bram leaves the key by the stove while Wren and the watchmen argue over the signal."),
        call("write_reply", { brief: "Write beat b03.", part: "p2", beats: ["b03"] }, "wr-2"),
        words("Tamsin checks the harbor bell and nods once."),
        call("reply_release", {}, "rr-1"),
        // 9. Author ends cleanly after release (closing `close`).
        words("Turn closed cleanly."),
      ],
    });
    beds.push(b);
    await playsWorld(b, world());

    b.host.send(CHAT, "I step into the lantern room and ask who holds the key.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn = await settledTurn(b, gen.generationId!);

    // The turn settles on release. The standing lead's final scripted call
    // belongs to its own stretch and can still be in flight at that point.
    await b.until("the standing lead to finish", () => !b.turns.harness.live.running(USER).some(run =>
      run.what === "stretch" && run.scope.turn === turn.id && run.agents.some(agent => agent.definition === "author")));

    // Record beat and table spots through 4.65 / 4.68 seams, plus understudy user-character play seam (4.73).
    await b.turns.ledger.setSpot(USER, turn.id, "beat", "b01", "quay");
    await b.turns.ledger.setSpot(USER, turn.id, "table", "play/lantern", "lantern-room", "b02");
    await b.turns.ledger.setUserCharacterPlay(USER, turn.id, "p1", "Marlow steadied the brass lamp.");

    const res = await b.page<LedgerReply>("GET", `/api/v1/chats/${CHAT}/turns/${turn.id}/ledger`);
    expect(res.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/turns/:turn/ledger", res.body)).toEqual([]);
    expect(hasTraceKey(res.body)).toBe(false);

    const ledger = res.body;
    expect(ledger.turn).toBe(turn.id);
    expect(ledger.chat).toBe(CHAT);
    expect(ledger.state).toBe("replied");
    expect(ledger.releasedAt).not.toBeNull();

    // Message header captured at intake.
    expect(ledger.message.kind).toBe("new");
    expect(ledger.message.whole).toBe(false);
    expect(ledger.message.text).toContain("I step into the lantern room");

    // Outline: 3 beats + end, first lines verbatim, people keys only (never prose).
    expect(ledger.outline.window).toBe("outline");
    expect(ledger.outline.present).toBe(true);
    expect(ledger.outline.beats.map((bt) => ({ part: bt.part, firstLine: bt.firstLine, mode: bt.mode, weighty: bt.weighty, people: bt.people, hour: bt.hour, spot: bt.spot }))).toEqual([
      { part: "b01", firstLine: "told", mode: "told", weighty: false, people: ["@character:c-told"], hour: null, spot: "quay" },
      { part: "b02", firstLine: "campfire weighty", mode: "campfire", weighty: true, people: ["@character:c-wren", "@ensemble:watchmen"], hour: "08:15 — morning bell", spot: null },
      { part: "b03", firstLine: "asked", mode: "asked", weighty: false, people: ["@character:c-ask"], hour: null, spot: null },
      { part: "end", firstLine: "ruled", mode: "ruled", weighty: false, people: ["@character:c-wren"], hour: null, spot: null },
    ]);

    // Hours & spots seams: `r01` (GM ruling) is skipped; `b02` hour and both spots are present.
    expect(ledger.hours).toEqual([{ beat: "b02", hour: "08:15 — morning bell", window: "sandbox" }]);
    expect(ledger.spots).toEqual([
      { kind: "beat", key: "b01", spot: "quay", beat: "b01" },
      { kind: "table", key: "play/lantern", spot: "lantern-room", beat: "b02" },
    ]);

    // Pieces: lead (`author`), standing session (`gm`), helper (`reader`), writer (`narrator`), each with `wokenBy` and usage.
    const defs = ledger.pieces.map((p) => p.definition);
    expect(defs).toContain("author");
    expect(defs).toContain("gm");
    expect(defs).toContain("reader");
    expect(defs).toContain("narrator");
    const authorPiece = ledger.pieces.find((p) => p.definition === "author")!;
    const helperPiece = ledger.pieces.find((p) => p.definition === "reader")!;
    const gmPiece = ledger.pieces.find((p) => p.definition === "gm")!;
    expect(authorPiece.wokenBy).toBe("user");
    expect(authorPiece.state).toBe("done");
    expect(helperPiece.wokenBy).toBe("author");
    expect(helperPiece.state).toBe("done");
    expect(gmPiece.wokenBy).toBe("author");
    expect(gmPiece.state).toBe("done");
    expect(ledger.usage.calls).toBeGreaterThanOrEqual(5);

    // Inter-session speech captured (author -> gm and gm -> play/lantern).
    expect(ledger.said.some((s) => s.from === "author" && s.to === "gm" && s.text.includes("Check the lantern table"))).toBe(true);
    expect(ledger.said.some((s) => s.from === "gm" && s.to === "play/lantern" && s.window === true && s.text.includes("oil holds steady"))).toBe(true);

    // Reply parts with writer, beats, release timestamp, writer ending words, and user-character play.
    expect(ledger.parts.map((pt) => ({ part: pt.part, beats: pt.beats, writer: pt.by?.definition, playedForUser: pt.playedForUser }))).toEqual([
      { part: "p1", beats: ["b01", "b02"], writer: "narrator", playedForUser: "Marlow steadied the brass lamp." },
      { part: "p2", beats: ["b03"], writer: "narrator", playedForUser: null },
    ]);
    expect(ledger.parts[0]!.releasedAt).not.toBeNull();
    expect(ledger.parts[0]!.writerWords).toContain("Bram leaves the key");
    expect(ledger.parts[1]!.writerWords).toContain("Tamsin checks the harbor bell");

    // Owed items by rule (b):
    const owedByItem = new Map(ledger.owed.map((o) => [o.item, o]));
    expect(owedByItem.get("story")).toMatchObject({ lane: "keeper", status: "open" });
    expect(owedByItem.get("cast")).toMatchObject({ lane: "keeper", status: "open" });
    expect(owedByItem.get("landed:character:c-told")).toMatchObject({ lane: "keeper", person: "character:c-told", status: "open" });
    expect(owedByItem.get("landed:character:c-wren")).toMatchObject({ lane: "keeper", person: "character:c-wren", status: "open" });
    expect(owedByItem.get("landed:ensemble:watchmen")).toMatchObject({ lane: "keeper", person: "ensemble:watchmen", status: "open" });
    expect(owedByItem.get("landed:character:c-ask")).toMatchObject({ lane: "keeper", person: "character:c-ask", status: "open" });
    expect(owedByItem.get("take-in:character:c-told")).toMatchObject({ person: "character:c-told", status: "open" });
    expect(owedByItem.get("take-in:character:c-wren")).toMatchObject({ person: "character:c-wren", status: "open" });
    expect(owedByItem.get("take-in:ensemble:watchmen")).toMatchObject({ person: "ensemble:watchmen", status: "open" });
    expect(owedByItem.get("take-in:character:c-ask")).toMatchObject({ person: "character:c-ask", status: "open" });
    expect(owedByItem.get("engine")).toMatchObject({ lane: "clerk", status: "open" });
    expect(owedByItem.get("offstage")).toMatchObject({ lane: "director", status: "open" });
    // Author ended cleanly after release, closing its own `close` item.
    expect(owedByItem.get("close")).toMatchObject({ lane: "author", status: "closed", closedBy: { turn: turn.id, piece: authorPiece.id } });

    // Piece trace route returns that piece's trace alone.
    const pieceTrace = await b.page<PieceTraceReply>("GET", `/api/v1/chats/${CHAT}/turns/${turn.id}/pieces/${encodeURIComponent(helperPiece.id)}/trace`);
    expect(pieceTrace.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/turns/:turn/pieces/:piece/trace", pieceTrace.body)).toEqual([]);
    expect(pieceTrace.body.piece).toBe(helperPiece.id);
    expect(pieceTrace.body.trace.length).toBeGreaterThan(0);
    expect(pieceTrace.body.trace.every((rec) => rec.run === helperPiece.run && rec.agent?.id === helperPiece.agent)).toBe(true);
  }, { timeout: 15_000 });

  test("engine is not owed when a person speaks as themselves with nothing staged or promised; offstage is not owed when clock stays still or offscreen.on is false", async () => {
    const b = await openTurnBed({
      answers: [replying("The harbor stays quiet.")],
      global: "offscreen:\n  on: false\n",
    });
    beds.push(b);
    await playsWorld(b, world());

    // Create a turn directly in the store and drive release by a character speaking as themselves.
    const store = b.turns.store.user(USER);
    const turn = await b.app.writes.run(() => {
      const t = store.beginTurn({ chat: CHAT, kind: "new" });
      store.tieTurn(t.id, { message: "msg-self-1", hash: "h-self-1", date: 1000, status: "done" });
      return t;
    });
    const selfAgent: AgentRef = { id: "char-agent-1", definition: "character", key: "character:c-wren", plays: "c-wren" };
    await b.turns.ledger.onReleased({ user: USER, chat: CHAT, session: "sess-self", turn: turn.id }, { length: 17, form: "tags", by: selfAgent }, 1050);

    const ledger = await b.turns.ledger.read(USER, CHAT, turn.id);
    const items = ledger.owed.map((o) => o.item);
    expect(items).toContain("story");
    expect(items).toContain("cast");
    expect(items).toContain("close");
    expect(items).not.toContain("engine");
    expect(items).not.toContain("offstage");

    // Now test Promises read directly from the store record (never stored in ledger tables) also trigger `engine`.
    const turn2 = await b.app.writes.run(() => {
      const t = store.beginTurn({ chat: CHAT, kind: "new" });
      store.record({ kind: "turn", turn: t.id }, [
        {
          lane: "story",
          op: "store.fact",
          value: {
            id: "f-promise-1",
            about: "place:harbor-arch",
            key: "promised",
            value: JSON.stringify({ ref: "place:harbor-arch", name: "Harbor Arch", kind: "place", settled: "north pier", owed: ["details"] }),
          },
          by: "author",
        },
      ]);
      store.tieTurn(t.id, { message: "msg-self-2", hash: "h-self-2", date: 2000, status: "done" });
      return t;
    });
    await b.turns.ledger.onReleased({ user: USER, chat: CHAT, session: "sess-self", turn: turn2.id }, { length: 21, form: "tags", by: selfAgent }, 2050);
    const ledger2 = await b.turns.ledger.read(USER, CHAT, turn2.id);
    expect(ledger2.owed.map((o) => o.item)).toContain("engine");
    expect(ledger2.promises).toMatchObject([{ ref: "place:harbor-arch", name: "Harbor Arch", kind: "place", settled: "north pier", owed: ["details"], delivered: false }]);
  });
});

describe("closing owed items, lifecycle states, and reopening on swipe (4.56 (c), (d))", () => {
  test("a restored swipe's player edit and strike outrank rejected landed revisions, even after reopening", async () => {
    const b = await openTurnBed({ answers: [replying("Bram waits by the stove.")] });
    beds.push(b);
    b.host.send(CHAT, "I open the door.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const target = (await settledTurn(b, gen.generationId!)).id;
    const u = b.turns.store.user(USER);
    const original = u.path(CHAT).map(({ message, user, hash, date, hidden }) => ({ id: message, user, hash, date, hidden }));
    const bram = await b.app.writes.run((db) => addCharacter(db, USER, CHAT, "Bram", 1000));
    const tie = (message: string, hash: string, swipe = false) => {
      const t = u.beginTurn({ chat: CHAT, kind: swipe ? "swipe" : "new", target: swipe ? message : null });
      return u.tieTurn(t.id, { message, hash }).id;
    };
    const item = (source: string) => landedItem(target, source, bram.id);
    const deliver = (message: string, text: string) => b.app.writes.run((db) => {
      const writer = tie(message, text);
      for (const [source, what] of [["a", text], ["aside", "Kettle."]] as const) {
        const mark = source === "a" ? "_replaces" : "_addition";
        u.addChanges(writer, [{ lane: "story", op: "cast.write", by: "keeper", value: {
          character: bram.id, part: "perception", item: item(source),
          value: { of: target, content: what, landed: true, [mark]: source },
        } }]);
        b.turns.ledger.recordLanded(db, USER, target, { who: `character:${bram.id}`, characterId: bram.id, what, source, writer });
      }
      return writer;
    });
    const accounts = async () => {
      const res = await b.page<LedgerReply>("GET", `/api/v1/chats/${CHAT}/turns/${target}/ledger`);
      expect(res.status).toBe(200);
      return res.body.landedOtherwise.map((a) => a.what).sort();
    };
    await deliver("two", "Changed.");
    expect(await accounts()).toEqual(["Changed.", "Kettle."]);
    const path = `/api/v1/chats/${CHAT}/cast/${bram.id}/perceptions`;
    expect((await b.page("POST", path, { id: item("a"), content: "Player." })).status).toBe(200);
    expect((await b.page("POST", path, { id: item("aside"), drop: true })).status).toBe(200);
    await b.app.writes.run(() => tie("two", "alternative", true));
    const third = await deliver("three", "Revised.");
    expect(await accounts()).toEqual([]);
    await b.app.writes.run(() => u.sync(CHAT, [
      ...original,
      { id: "two", hash: "Changed.", user: false, hidden: false },
      { id: "three", hash: "Revised.", user: false, hidden: false },
    ]));
    const missed = u.headState(CHAT).notApplied;
    expect(u.changes(third).map((c) => (missed.find((m) => m.change === c.id) ?? c).reports[0]?.code)).toEqual(["later_value", "later_value"]);
    expect(await accounts()).toEqual(["Player."]);
    await b.restart();
    expect(await accounts()).toEqual(["Player."]);
  });

  test("a stopped/failed piece closes nothing; a later turn's clean owed piece closes items, settling the turn; swiping that later turn reopens them", async () => {
    const b = await openTurnBed({
      global: "offscreen:\n  on: false\n",
      answers: [
        { pieces: [{ call: "tool_use", args: { name: "world_apply", args: { operations: [{ op: "pass_time", minutes: 10, source: "prose" }] } }, id: "wa-t1-clock" }] },
        replying("Wren opens the ledger book."),
        replying("Wren writes the evening entry."),
        replying("Wren closes the ledger book instead."),
      ],
    });
    beds.push(b);

    // Play Turn 1 with a staged engine change so story, cast, and engine are all owed.
    await playsWorld(b, world());
    b.host.send(CHAT, "I ask Wren to open the ledger.");
    const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn1 = await settledTurn(b, gen1.generationId!);

    // Turn 1 starts as `replied` with open `story`, `cast`, `engine` (`close` already closed by Author's clean end).
    const t1Initial = await b.turns.ledger.read(USER, CHAT, turn1.id);
    expect(t1Initial.state).toBe("replied");
    expect(t1Initial.owed.find((o) => o.item === "story")?.status).toBe("open");
    expect(t1Initial.owed.find((o) => o.item === "cast")?.status).toBe("open");
    expect(t1Initial.owed.find((o) => o.item === "engine")?.status).toBe("open");

    // Also add a person item (`landed:character:c-wren` & `take-in:character:c-wren`) on Turn 1 to verify call-level closure + swipe reopening.
    await b.app.writes.run((db) => {
      db.run("INSERT OR IGNORE INTO turn_ledger_owed (user, turn, chat, item, lane, person, created) VALUES (?, ?, ?, 'landed:character:c-wren', 'keeper', 'character:c-wren', 1)", [USER, turn1.id, CHAT]);
      db.run("INSERT OR IGNORE INTO turn_ledger_owed (user, turn, chat, item, lane, person, created) VALUES (?, ?, ?, 'take-in:character:c-wren', 'character:c-wren', 'character:c-wren', 1)", [USER, turn1.id, CHAT]);
    });

    // Play Turn 2.
    b.host.send(CHAT, "I ask Wren to note the tide.");
    const gen2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn2 = await settledTurn(b, gen2.generationId!);

    // Helper to emit synthetic trace records on Turn 2.
    let seq = 1;
    const emit = (run: string, agent: AgentRef, event: TraceEvent, at: number): void => {
      const rec: TraceRecord = { seq: seq++, at, run, scope: { user: USER, chat: CHAT, session: "sess-owed", turn: turn2.id }, agent, event };
      b.turns.ledger.record(rec);
    };

    const keeperAgent: AgentRef = { id: "keeper-1", definition: "keeper", key: "keeper" };
    const clerkAgent: AgentRef = { id: "clerk-1", definition: "clerk", key: "clerk" };
    const wrenAgent: AgentRef = { id: "wren-1", definition: "character", key: "character:c-wren", plays: "c-wren" };

    // 1. A keeper `owed` piece that ends `stopped` or `failed` MUST close NOTHING.
    emit("run-stopped-keeper", keeperAgent, { kind: "agent_started", definition: "keeper", connection: "c", model: "m", session: "s", given: [], for: "owed", operation: "stretch" }, 100);
    await b.turns.ledger.settled();
    await b.turns.ledger.recordOwedStart(USER, { run: "run-stopped-keeper", agent: keeperAgent.id, turns: [turn1.id, turn2.id] });
    emit("run-stopped-keeper", keeperAgent, { kind: "agent_ended", status: "stopped", usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } }, 110);

    emit("run-failed-clerk", clerkAgent, { kind: "agent_started", definition: "clerk", connection: "c", model: "m", session: "s", given: [], for: "owed", operation: "stretch" }, 120);
    await b.turns.ledger.settled();
    await b.turns.ledger.recordOwedStart(USER, { run: "run-failed-clerk", agent: clerkAgent.id, turns: [turn1.id] });
    emit("run-failed-clerk", clerkAgent, { kind: "agent_ended", status: "failed", usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } }, 130);

    const afterBadEnds = await b.turns.ledger.read(USER, CHAT, turn1.id);
    expect(afterBadEnds.state).toBe("replied");
    expect(afterBadEnds.owed.find((o) => o.item === "story")?.status).toBe("open");
    expect(afterBadEnds.owed.find((o) => o.item === "cast")?.status).toBe("open");
    expect(afterBadEnds.owed.find((o) => o.item === "engine")?.status).toBe("open");

    // 2. Clean `owed` pieces on Turn 2 + clean `perceive` & `remember` calls close ALL of Turn 1's owed items!
    emit("run-clean-keeper", keeperAgent, { kind: "agent_started", definition: "keeper", connection: "c", model: "m", session: "s", given: [], for: "owed", operation: "stretch" }, 200);
    await b.turns.ledger.settled();
    await b.turns.ledger.recordOwedStart(USER, { run: "run-clean-keeper", agent: keeperAgent.id, turns: [turn1.id, turn2.id] });
    emit("run-clean-keeper", keeperAgent, { kind: "tool_started", callId: "tc-perc", tool: "perceive", args: { who: "c-wren", turn: turn1.id } }, 205);
    emit("run-clean-keeper", keeperAgent, { kind: "tool_ended", callId: "tc-perc", tool: "perceive", ms: 5, clean: true, endedRun: false, result: { content: [] } }, 210);
    emit("run-clean-keeper", keeperAgent, { kind: "agent_ended", status: "done", usage: { calls: 1, input: 100, cacheRead: 0, cacheWrite: 0, output: 40 } }, 220);

    emit("run-clean-clerk", clerkAgent, { kind: "agent_started", definition: "clerk", connection: "c", model: "m", session: "s", given: [], for: "owed", operation: "stretch" }, 230);
    await b.turns.ledger.settled();
    await b.turns.ledger.recordOwedStart(USER, { run: "run-clean-clerk", agent: clerkAgent.id, turns: [turn1.id] });
    emit("run-clean-clerk", clerkAgent, { kind: "agent_ended", status: "done", usage: { calls: 1, input: 80, cacheRead: 0, cacheWrite: 0, output: 30 } }, 240);

    emit("run-clean-wren", wrenAgent, { kind: "agent_started", definition: "character", connection: "c", model: "m", session: "s", given: [], operation: "stretch" }, 250);
    emit("run-clean-wren", wrenAgent, { kind: "tool_started", callId: "tc-rem", tool: "remember", args: { text: "The ledger opened." } }, 255);
    emit("run-clean-wren", wrenAgent, { kind: "tool_ended", callId: "tc-rem", tool: "remember", ms: 5, clean: true, endedRun: false, result: { content: [] } }, 260);
    emit("run-clean-wren", wrenAgent, { kind: "agent_ended", status: "done", usage: { calls: 1, input: 90, cacheRead: 0, cacheWrite: 0, output: 20 } }, 270);

    const settledT1 = await b.turns.ledger.read(USER, CHAT, turn1.id);
    expect(settledT1.state).toBe("settled");
    for (const item of settledT1.owed) {
      expect(item.status).toBe("closed");
      expect(item.closedBy).not.toBeNull();
    }
    expect(settledT1.owed.find((o) => o.item === "story")?.closedBy?.turn).toBe(turn2.id);
    expect(settledT1.owed.find((o) => o.item === "engine")?.closedBy?.turn).toBe(turn2.id);
    expect(settledT1.owed.find((o) => o.item === "landed:character:c-wren")?.closedBy?.turn).toBe(turn2.id);
    expect(settledT1.owed.find((o) => o.item === "take-in:character:c-wren")?.closedBy?.turn).toBe(turn2.id);

    // 3. Now SWIPE Turn 2 in Lumiverse -> Turn 2 leaves the chat's path, replaced by Turn 2b!
    const swipeGen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe", message: turn2.message! });
    const turn2b = await settledTurn(b, swipeGen.generationId!);
    expect(turn2b.id).not.toBe(turn2.id);

    // Every item on Turn 1 that had been closed by Turn 2's pieces MUST now be open again, and Turn 1's state returns to `replied`!
    const reopenedT1 = await b.turns.ledger.read(USER, CHAT, turn1.id);
    expect(reopenedT1.state).toBe("replied");
    for (const name of ["story", "cast", "engine", "landed:character:c-wren", "take-in:character:c-wren"]) {
      const row = reopenedT1.owed.find((o) => o.item === name);
      expect(row).toMatchObject({ status: "open", closedBy: null });
    }
    // Turn 1's own `close` (closed by Turn 1's Author piece) remains closed because Turn 1 itself is still on the path.
    expect(reopenedT1.owed.find((o) => o.item === "close")).toMatchObject({ status: "closed", closedBy: { turn: turn1.id } });
  }, { timeout: 15_000 });
});

describe("kill make-up deduplication and cut-short estimate handling (4.87)", () => {
  test("a call told twice across a kill is counted once by (run, agent, call), a killed run arrives under its own id, and a cut-short call keeps its estimate as estimate never money", async () => {
    const b = await openTurnBed({ answers: [replying("The lamp flickers.")] });
    beds.push(b);

    b.host.send(CHAT, "I trim the wick.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn = await settledTurn(b, gen.generationId!);

    const keeperRef: AgentRef = { id: "agent-k", definition: "keeper", key: "keeper" };
    const pricedUsage: Usage = {
      calls: 1,
      input: 1000,
      cacheRead: 200,
      cacheWrite: 0,
      output: 250,
      cost: { input: 0.003, output: 0.005, cacheRead: 0.0002, cacheWrite: 0, total: 0.0082 },
    };

    // Emit the exact same `(run, agent, call)` twice across a kill boundary.
    const dupEvent: TraceEvent = { kind: "call_ended", call: 1, model: "model-test", text: "Kept.", toolCalls: [], stop: "stop", usage: pricedUsage, ms: 420 };
    b.turns.ledger.record({ seq: 1, at: 1000, run: "run-survive", scope: { user: USER, chat: CHAT, session: "s", turn: turn.id }, agent: keeperRef, event: { kind: "agent_started", definition: "keeper", connection: "c", model: "m", session: "s", given: [] } });
    b.turns.ledger.record({ seq: 2, at: 1420, run: "run-survive", scope: { user: USER, chat: CHAT, session: "s", turn: turn.id }, agent: keeperRef, event: dupEvent });
    b.turns.ledger.record({ seq: 3, at: 1421, run: "run-survive", scope: { user: USER, chat: CHAT, session: "s", turn: turn.id }, agent: keeperRef, event: dupEvent });

    // A different producer can reuse the run id on a Talk with no turn.
    b.turns.ledger.record({ seq: 4, at: 1422, run: "run-survive", scope: { user: USER, chat: CHAT, session: "other" },
      agent: keeperRef, event: { kind: "run_ended", outcome: { status: "released", released: true, usage: pricedUsage } } }, "separate");

    // Record a run ended by a kill arriving as a finished (`stopped`) run under its own id, with a cut-short call whose spend is unknown.
    const cutShortUsage: Usage = {
      calls: 1,
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      // Even if a caller mistakenly attaches a cost to an unknown cut-short call, 4.87 forbids counting it as money.
      cost: { input: 9.99, output: 9.99, cacheRead: 0, cacheWrite: 0, total: 19.98 },
      estimated: { calls: 1, input: 1800, output: 450 },
    };
    const killedRef: AgentRef = { id: "agent-killed", definition: "director", key: "director" };
    await b.turns.ledger.recordKilledRun({
      user: USER,
      turn: turn.id,
      run: "run-killed-42",
      agent: killedRef,
      wokenBy: "author",
      started: 2000,
      ended: 2900,
      status: "stopped",
      calls: [
        { call: 1, usage: pricedUsage, ms: 300, at: 2300 },
        // Duplicate call 1 in the killed run too: still counted once!
        { call: 1, usage: pricedUsage, ms: 300, at: 2300 },
        // Call 2 cut short with spend unknown: estimate only, never money!
        { call: 2, usage: cutShortUsage, cutShort: true, ms: 600, at: 2900 },
      ],
    });

    const ledger = await b.turns.ledger.read(USER, CHAT, turn.id);
    const survivePiece = ledger.pieces.find((p) => p.run === "run-survive" && p.agent === "agent-k")!;
    expect(survivePiece.state).toBe("working");
    expect(survivePiece.ended).toBeNull();
    expect(survivePiece.usage.calls).toBe(1);
    expect(survivePiece.usage.input).toBe(1000);
    expect(survivePiece.usage.output).toBe(250);
    expect(survivePiece.usage.cost?.total).toBeCloseTo(0.0082, 6);

    const killedPiece = ledger.pieces.find((p) => p.run === "run-killed-42" && p.agent === "agent-killed")!;
    expect(killedPiece).toBeDefined();
    expect(killedPiece.state).toBe("stopped");
    expect(killedPiece.ended).toBe(2900);
    expect(killedPiece.ms).toBe(900);
    expect(killedPiece.cutShort).toBe(1);
    // Call 1 (1000 in, 250 out, $0.0082) + Call 2 cut short (0 reported, estimate 1800/450, $0 money).
    expect(killedPiece.usage.calls).toBe(2);
    expect(killedPiece.usage.input).toBe(1000);
    expect(killedPiece.usage.output).toBe(250);
    expect(killedPiece.usage.cost?.total).toBeCloseTo(0.0082, 6);
    expect(killedPiece.usage.estimated).toEqual({ calls: 1, input: 1800, output: 450 });

    // Pure `mergeCallsUsage` check on a single unknown cut-short call: `cost` is absent (`undefined`), NEVER money.
    const onlyCutShort = mergeCallsUsage([
      {
        run: "r",
        agent: "a",
        call: 1,
        calls: 1,
        input: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        reasoning: null,
        imageOutput: null,
        cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 },
        estimated: { calls: 1, input: 600, output: 120 },
        cutShort: true,
        ms: 500,
        at: 100,
      },
    ]);
    expect(onlyCutShort.cutShort).toBe(1);
    expect(onlyCutShort.usage.cost).toBeUndefined();
    expect(onlyCutShort.usage.estimated).toEqual({ calls: 1, input: 600, output: 120 });
  });
});

describe("ledger route size bound for a 50-piece turn (4.56 (e))", () => {
  test("a 50-piece turn ledger route returns no trace and stays under 64 KB", async () => {
    const b = await openTurnBed({ answers: [replying("Fifty hands make light work.")] });
    beds.push(b);

    b.host.send(CHAT, "Call the whole watch to the pier.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn = await settledTurn(b, gen.generationId!);

    // Populate 49 additional pieces (total 50 pieces including the Author lead) with calls and speeches.
    await b.app.writes.run((db) => {
      for (let i = 1; i <= 49; i++) {
        const run = `run-watch-${i}`;
        const agent = `agent-watch-${i}`;
        const id = pieceIdOf(run, agent);
        db.run(
          `INSERT INTO turn_ledger_piece (user, turn, id, run, agent, definition, key, plays, operation, purpose, job, owed, woken_by, window, state, waiting_on, started, ended, error, listed_turns)
           VALUES (?, ?, ?, ?, ?, 'character', ?, ?, 'stretch', NULL, NULL, 0, 'author', 'play/pier', 'done', '[]', ?, ?, NULL, NULL)`,
          [USER, turn.id, id, run, agent, `character:c-watch-${i}`, `c-watch-${i}`, 10_000 + i * 10, 10_500 + i * 10],
        );
        db.run(
          `INSERT INTO turn_ledger_call (user, turn, run, agent, call, calls, input, cache_read, cache_write, output, reasoning, image_output, cost, estimated, cut_short, ms, at)
           VALUES (?, ?, ?, ?, 1, 1, 800, 100, 0, 120, NULL, NULL, '{"input":0.001,"output":0.002,"cacheRead":0,"cacheWrite":0,"total":0.003}', NULL, 0, 250, ?)`,
          [USER, turn.id, run, agent, 10_250 + i * 10],
        );
      }
    });

    const res = await b.page<LedgerReply>("GET", `/api/v1/chats/${CHAT}/turns/${turn.id}/ledger`);
    expect(res.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/turns/:turn/ledger", res.body)).toEqual([]);
    expect(hasTraceKey(res.body)).toBe(false);
    expect(res.body.pieces.length).toBe(50);

    const bytes = Buffer.byteLength(JSON.stringify(res.body), "utf8");
    expect(bytes).toBeLessThan(64 * 1024);

    // Non-existent piece returns 404.
    const missing = await b.page("GET", `/api/v1/chats/${CHAT}/turns/${turn.id}/pieces/no-such-piece/trace`);
    expect(missing.status).toBe(404);
  });

  test("custom turn.outlineWindow and turn.hoursWindow settings direct the ledger to read those windows", async () => {
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      global: "turn:\n  outlineWindow: plan-sheet\n  hoursWindow: clock-sheet\n",
      answers: [
        call("window", { make: { name: "plan-sheet", life: "turn", parts: [{ name: "b01", text: "asked\n@character:c-bram weighs anchor." }] } }, "w-plan"),
        call("window", { make: { name: "clock-sheet", life: "turn", parts: [{ name: "b01", text: "06:00 — dawn fog" }] } }, "w-clock"),
        replying("Bram weighs anchor in the dawn fog."),
      ],
    });
    beds.push(b);

    b.host.send(CHAT, "Set sail at dawn.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn = await settledTurn(b, gen.generationId!);

    const res = await b.page<LedgerReply>("GET", `/api/v1/chats/${CHAT}/turns/${turn.id}/ledger`);
    expect(res.status).toBe(200);
    expect(res.body.outline.window).toBe("plan-sheet");
    expect(res.body.outline.present).toBe(true);
    expect(res.body.outline.beats).toEqual([
      { part: "b01", order: 1, firstLine: "asked", mode: "asked", weighty: false, people: ["@character:c-bram"], locked: false, version: 1, hour: "06:00 — dawn fog", spot: null },
    ]);
    expect(res.body.hours).toEqual([{ beat: "b01", hour: "06:00 — dawn fog", window: "clock-sheet" }]);
    expect(res.body.owed.some((o) => o.item === "landed:character:c-bram")).toBe(true);
  });

  test("a character piece with purpose 'take-in' ending cleanly with 0 write calls closes take-in:character:<id> on the ledger", async () => {
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      answers: [
        call("window", { make: { name: "outline", life: "turn", parts: [{ name: "b01", text: "asked\n@character:c-20 checks the ledger." }] } }, "w-outline"),
        replying("Character c-20 checks the ledger."),
      ],
    });
    beds.push(b);

    b.host.send(CHAT, "Ask c-20 to check the ledger.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn = await settledTurn(b, gen.generationId!);

    const before = await b.turns.ledger.read(USER, CHAT, turn.id);
    const takeInBefore = before.owed.find((o) => o.item === "take-in:character:c-20");
    expect(takeInBefore?.status).toBe("open");

    const session = b.turns.runs.ofTurn(USER, turn.id)[0]!.session;
    const scope = { user: USER, chat: CHAT, session, turn: turn.id };
    const charAgent = { id: "char-c20-1", definition: "character", key: "character:c-20", plays: "c-20" };

    // A stopped or failed `take-in` piece must NOT close the owed item.
    b.turns.ledger.record({
      seq: 1,
      run: "run-takein-stopped",
      scope,
      at: 20_000,
      agent: charAgent,
      event: { kind: "agent_started", definition: "character", connection: "c", model: "m", session: "s-c20", for: "take-in", given: [] },
    });
    b.turns.ledger.record({
      seq: 2,
      run: "run-takein-stopped",
      scope,
      at: 20_100,
      agent: charAgent,
      event: { kind: "agent_ended", status: "stopped", usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, calls: 1 } },
    });
    await b.turns.ledger.settled();
    const afterStop = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(afterStop.owed.find((o) => o.item === "take-in:character:c-20")?.status).toBe("open");

    // A clean `take-in` piece (`status: "done"`) with 0 write calls closes `take-in:character:c-20`.
    b.turns.ledger.record({
      seq: 1,
      run: "run-takein-clean",
      scope,
      at: 21_000,
      agent: charAgent,
      event: { kind: "agent_started", definition: "character", connection: "c", model: "m", session: "s-c20", for: "take-in", given: [] },
    });
    b.turns.ledger.record({
      seq: 2,
      run: "run-takein-clean",
      scope,
      at: 21_200,
      agent: charAgent,
      event: { kind: "agent_ended", status: "done", usage: { input: 200, output: 40, cacheRead: 0, cacheWrite: 0, calls: 2 } },
    });
    await b.turns.ledger.settled();

    const afterClean = await b.turns.ledger.read(USER, CHAT, turn.id);
    const takeInAfter = afterClean.owed.find((o) => o.item === "take-in:character:c-20");
    expect(takeInAfter?.status).toBe("closed");
    expect(takeInAfter?.closedBy?.agent).toBe("char-c20-1");
    expect(afterClean.owed.filter((o) => o.item === "take-in:character:c-20" && o.status === "open")).toEqual([]);
  });

  test("clean 0-write take-in completion on turn 2 also closes carried-forward open take-in:<person> from turn 1 on the same path without overwriting already-closed turns", async () => {
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      answers: [
        call("window", { make: { name: "outline", life: "turn", parts: [{ name: "b01", text: "asked\n@character:c-20 notices the cracked compass." }] } }, "w-outline-1"),
        replying("Character c-20 studies the cracked compass."),
        call("window", { make: { name: "outline", life: "turn", parts: [{ name: "b01", text: "asked\n@character:c-20 hears the foghorn." }] } }, "w-outline-2"),
        replying("Character c-20 turns toward the foghorn."),
        call("window", { make: { name: "outline", life: "turn", parts: [{ name: "b01", text: "asked\n@character:c-20 steps back inside." }] } }, "w-outline-3"),
        replying("Character c-20 steps back inside."),
      ],
    });
    beds.push(b);

    // Turn 1 leaves `take-in:character:c-20` open (e.g. player went on before take-in ran).
    b.host.send(CHAT, "Show c-20 the cracked compass.");
    const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn1 = await settledTurn(b, gen1.generationId!);

    // Turn 2 on the same path also has `take-in:character:c-20` open.
    b.host.send(CHAT, "Sound the foghorn.");
    const gen2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn2 = await settledTurn(b, gen2.generationId!);

    const t1Before = await b.turns.ledger.read(USER, CHAT, turn1.id);
    const t2Before = await b.turns.ledger.read(USER, CHAT, turn2.id);
    expect(t1Before.owed.find((o) => o.item === "take-in:character:c-20")?.status).toBe("open");
    expect(t2Before.owed.find((o) => o.item === "take-in:character:c-20")?.status).toBe("open");

    // Turn 2 runs a clean `for: "take-in"` piece for `character:c-20` with 0 write calls.
    const session2 = b.turns.runs.ofTurn(USER, turn2.id)[0]!.session;
    const charAgent2 = { id: "char-c20-2", definition: "character", key: "character:c-20", plays: "c-20" };
    b.turns.ledger.record({
      seq: 1,
      run: "run-takein-t2",
      scope: { user: USER, chat: CHAT, session: session2, turn: turn2.id },
      at: 30_000,
      agent: charAgent2,
      event: { kind: "agent_started", definition: "character", connection: "c", model: "m", session: "s-c20", for: "take-in", given: [] },
    });
    b.turns.ledger.record({
      seq: 2,
      run: "run-takein-t2",
      scope: { user: USER, chat: CHAT, session: session2, turn: turn2.id },
      at: 30_200,
      agent: charAgent2,
      event: { kind: "agent_ended", status: "done", usage: { input: 200, output: 30, cacheRead: 0, cacheWrite: 0, calls: 1 } },
    });
    await b.turns.ledger.settled();

    // BOTH turn 1 and turn 2 now have `take-in:character:c-20` closed by turn 2's clean piece!
    const t1After = await b.turns.ledger.read(USER, CHAT, turn1.id);
    const t2After = await b.turns.ledger.read(USER, CHAT, turn2.id);
    expect(t1After.owed.find((o) => o.item === "take-in:character:c-20")).toMatchObject({
      status: "closed",
      closedBy: { turn: turn2.id, agent: "char-c20-2" },
    });
    expect(t2After.owed.find((o) => o.item === "take-in:character:c-20")).toMatchObject({
      status: "closed",
      closedBy: { turn: turn2.id, agent: "char-c20-2" },
    });
    expect(b.turns.ledger.owedOnPath(USER, CHAT).filter((o) => o.item === "take-in:character:c-20")).toEqual([]);

    // Turn 3's subsequent clean `take-in` piece closes turn 3 without overwriting turn 1/2's existing turn-2 closer.
    b.host.send(CHAT, "Bring c-20 back inside.");
    const gen3 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn3 = await settledTurn(b, gen3.generationId!);
    const session3 = b.turns.runs.ofTurn(USER, turn3.id)[0]!.session;
    const charAgent3 = { id: "char-c20-3", definition: "character", key: "character:c-20", plays: "c-20" };
    b.turns.ledger.record({
      seq: 1,
      run: "run-takein-t3",
      scope: { user: USER, chat: CHAT, session: session3, turn: turn3.id },
      at: 40_000,
      agent: charAgent3,
      event: { kind: "agent_started", definition: "character", connection: "c", model: "m", session: "s-c20", for: "take-in", given: [] },
    });
    b.turns.ledger.record({
      seq: 2,
      run: "run-takein-t3",
      scope: { user: USER, chat: CHAT, session: session3, turn: turn3.id },
      at: 40_200,
      agent: charAgent3,
      event: { kind: "agent_ended", status: "done", usage: { input: 200, output: 30, cacheRead: 0, cacheWrite: 0, calls: 1 } },
    });
    await b.turns.ledger.settled();

    const t1Final = await b.turns.ledger.read(USER, CHAT, turn1.id);
    const t2Final = await b.turns.ledger.read(USER, CHAT, turn2.id);
    const t3Final = await b.turns.ledger.read(USER, CHAT, turn3.id);
    expect(t1Final.owed.find((o) => o.item === "take-in:character:c-20")?.closedBy?.turn).toBe(turn2.id);
    expect(t2Final.owed.find((o) => o.item === "take-in:character:c-20")?.closedBy?.turn).toBe(turn2.id);
    expect(t3Final.owed.find((o) => o.item === "take-in:character:c-20")).toMatchObject({
      status: "closed",
      closedBy: { turn: turn3.id, agent: "char-c20-3" },
    });
  });

  test("a pure ruling settles even with the Author's intent record, while a real change opens owed work", async () => {
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      answers: [replying("Out of character: the ferry leaves at dawn.")],
    });
    beds.push(b);

    // Seed world on chat so store/cast/story reads work normally.
    await playsWorld(b, world());
    const u = b.turns.store.user(USER);
    const authorRef: AgentRef = { id: "author-1", definition: "author", key: "author" };
    const release = { by: authorRef, form: "tags" as const, length: 11 };

    const intent = (turn: string) => ({
      lane: "story" as const, op: "story.write", by: "author",
      value: { part: "record", item: `rec:${turn}`, value: { intent: "Answer out of character.", decided: "The ferry leaves at dawn.", why: "The timetable.", rulings: "None." } },
    });
    // Case 1: The composer chose ruling and the Author wrote the reply's own record.
    const t1 = await b.app.writes.run((db) => {
      const begun = u.beginTurn({ chat: CHAT, kind: "new" });
      u.addChanges(begun.id, [intent(begun.id)]);
      b.turns.ledger.beginTurn(db, {
        user: USER,
        turn: begun.id,
        chat: CHAT,
        session: "s-ruling-1",
        message: { text: "((When does the ferry leave?))", id: "m-r1", kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: "ruling", feedback: null, received: 10_000 },
      });
      return begun;
    });
    expect(u.changes(t1.id).map((c) => c.applied)).toEqual([true]);
    await b.turns.ledger.onReleased({ user: USER, chat: CHAT, session: "s-ruling-1", turn: t1.id }, release, 10_500);
    await b.turns.ledger.settled();
    const l1 = await b.turns.ledger.read(USER, CHAT, t1.id);
    expect(l1.owed).toEqual([]);
    expect(l1.state).toBe("settled");
    expect(b.turns.ledger.untoldOwedLanes(USER, CHAT, t1.id)).toEqual([]);

    // Case 2: Intake had `workflow: null`, lead selected `ruling` via `workflow` tool call (`{ workflow: "ruling" }`).
    const t2 = await b.app.writes.run((db) => {
      const begun = u.beginTurn({ chat: CHAT, kind: "new" });
      b.turns.ledger.beginTurn(db, {
        user: USER,
        turn: begun.id,
        chat: CHAT,
        session: "s-ruling-2",
        message: { text: "((How many silver marks is a lantern?))", id: "m-r2", kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: null, feedback: null, received: 20_000 },
      });
      return begun;
    });
    const scope2 = { user: USER, chat: CHAT, session: "s-ruling-2", turn: t2.id };
    b.turns.ledger.record({ seq: 1, run: "run-r2", scope: scope2, at: 20_100, agent: authorRef, event: { kind: "tool_started", callId: "wf-1", tool: "workflow", args: { workflow: "ruling" } } });
    b.turns.ledger.record({ seq: 2, run: "run-r2", scope: scope2, at: 20_120, agent: authorRef, event: { kind: "tool_ended", callId: "wf-1", tool: "workflow", result: { content: [] }, clean: true, endedRun: false, ms: 20 } });
    await b.turns.ledger.onReleased(scope2, release, 20_500);
    await b.turns.ledger.settled();
    const l2 = await b.turns.ledger.read(USER, CHAT, t2.id);
    expect(l2.owed).toEqual([]);
    expect(l2.state).toBe("settled");
    expect(b.turns.ledger.untoldOwedLanes(USER, CHAT, t2.id)).toEqual([]);

    // Case 3: Intake had `workflow: null`, lead emitted RPH `workflow` trace event (`{ kind: "workflow", workflow: "ruling", by: "chosen" }`).
    const t3 = await b.app.writes.run((db) => {
      const begun = u.beginTurn({ chat: CHAT, kind: "new" });
      b.turns.ledger.beginTurn(db, {
        user: USER,
        turn: begun.id,
        chat: CHAT,
        session: "s-ruling-3",
        message: { text: "((Does my character know the harbor master?))", id: "m-r3", kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: null, feedback: null, received: 30_000 },
      });
      return begun;
    });
    const scope3 = { user: USER, chat: CHAT, session: "s-ruling-3", turn: t3.id };
    b.turns.ledger.record({ seq: 1, run: "run-r3", scope: scope3, at: 30_100, agent: authorRef, event: { kind: "workflow", workflow: "ruling", by: "chosen" } });
    await b.turns.ledger.onReleased(scope3, release, 30_500);
    await b.turns.ledger.settled();
    const l3 = await b.turns.ledger.read(USER, CHAT, t3.id);
    expect(l3.owed).toEqual([]);
    expect(l3.state).toBe("settled");
    expect(b.turns.ledger.untoldOwedLanes(USER, CHAT, t3.id)).toEqual([]);

    // Case 4: A `ruling` turn that DOES record an engine/world change keeps normal owed items.
    const t4 = await b.app.writes.run((db) => {
      const begun = u.beginTurn({ chat: CHAT, kind: "new" });
      u.addChanges(begun.id, [intent(begun.id)]);
      u.addChanges(begun.id, engine(tick(10)));
      b.turns.ledger.beginTurn(db, {
        user: USER,
        turn: begun.id,
        chat: CHAT,
        session: "s-ruling-4",
        message: { text: "((Advance ten minutes and answer))", id: "m-r4", kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: "ruling", feedback: null, received: 40_000 },
      });
      return begun;
    });
    await b.turns.ledger.onReleased({ user: USER, chat: CHAT, session: "s-ruling-4", turn: t4.id }, release, 40_500);
    await b.turns.ledger.settled();
    const l4 = await b.turns.ledger.read(USER, CHAT, t4.id);
    expect(l4.owed.map((o) => o.item)).toEqual(expect.arrayContaining(["story", "cast", "engine", "close"]));
    expect(l4.state).toBe("replied");
    expect(b.turns.ledger.untoldOwedLanes(USER, CHAT, t4.id)).toEqual(expect.arrayContaining(["keeper", "clerk"]));

    // Writing an earlier turn's record is a change to the story, even by the Author.
    const t5 = await b.app.writes.run((db) => {
      const begun = u.beginTurn({ chat: CHAT, kind: "new" });
      u.addChanges(begun.id, [intent(t1.id)]);
      b.turns.ledger.beginTurn(db, {
        user: USER, turn: begun.id, chat: CHAT, session: "s-ruling-5",
        message: { text: "((Correct the first entry))", id: "m-r5", kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: "ruling", feedback: null, received: 50_000 },
      });
      return begun;
    });
    await b.turns.ledger.onReleased({ user: USER, chat: CHAT, session: "s-ruling-5", turn: t5.id }, release, 50_500);
    await b.turns.ledger.settled();
    expect((await b.turns.ledger.read(USER, CHAT, t5.id)).owed.map((o) => o.item)).toEqual(expect.arrayContaining(["story", "cast", "close"]));
  });
});

describe("Patch 3.2.2.4.03 regressions: owesEngine gating, operation:save clobber, and #perceivePeople name resolution", () => {
  test("quiet Author/Narrator turn with zero world movement does NOT owe engine; operation:save does not overwrite done; perceive by name closes landed:character:<id>", async () => {
    const b = await openTurnBed({
      answers: [replying("The lantern swings gently in the harbor breeze.")],
      global: "offscreen:\n  on: false\n",
    });
    beds.push(b);
    await playsWorld(b, world());

    // 1. Quiet Author turn with zero engine writes, zero clock movement, zero promises -> engine NOT owed!
    b.host.send(CHAT, "I listen to the gulls.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn = await settledTurn(b, gen.generationId!);
    const ledQuiet = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(ledQuiet.owed.map((o) => o.item)).toContain("story");
    expect(ledQuiet.owed.map((o) => o.item)).toContain("cast");
    expect(ledQuiet.owed.map((o) => o.item)).not.toContain("engine");

    // 2. Completed stretch piece (`done`) MUST NOT be overwritten to `failed`/`stopped` by a later `operation: "save"` event on the same `(run, agent)`.
    const scope = { user: USER, chat: CHAT, session: b.turns.runs.ofTurn(USER, turn.id)[0]!.session, turn: turn.id };
    const cwRef: AgentRef = { id: "cw-stretch-1", definition: "co-writer", key: "co-writer" };
    b.turns.ledger.record({ seq: 1, at: 1_000, run: "run-save-test", scope, agent: cwRef, event: { kind: "agent_started", definition: "co-writer", connection: "c", model: "m", session: "s", given: [], operation: "stretch" } });
    b.turns.ledger.record({ seq: 2, at: 1_100, run: "run-save-test", scope, agent: cwRef, event: { kind: "agent_ended", status: "done", usage: { calls: 1, input: 100, cacheRead: 0, cacheWrite: 0, output: 50 } } });
    // Now emit `operation: "save"` (`save-before-compaction`) failing/stopping on the same `(run, agent)`!
    b.turns.ledger.record({ seq: 3, at: 1_200, run: "run-save-test", scope, agent: cwRef, event: { kind: "agent_started", definition: "co-writer", connection: "c", model: "m", session: "s", given: [], operation: "save" } });
    b.turns.ledger.record({ seq: 4, at: 1_300, run: "run-save-test", scope, agent: cwRef, event: { kind: "agent_ended", status: "failed", usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } } });
    await b.turns.ledger.settled();
    const afterSave = await b.turns.ledger.read(USER, CHAT, turn.id);
    const cwPiece = afterSave.pieces.find((p) => p.run === "run-save-test" && p.agent === "cw-stretch-1");
    expect(cwPiece?.state).toBe("done");

    // 3. `perceive` tool call naming a character by display name ("Wren Hale") resolves to `character:<id>` and closes `landed:character:<id>`!
    const wren = await b.app.writes.run((db) => addCharacter(db, USER, CHAT, "Wren Hale", Date.now()), "adding Wren Hale");
    await b.app.writes.run((db) => {
      db.run("INSERT OR IGNORE INTO turn_ledger_owed (user, turn, chat, item, lane, person, created) VALUES (?, ?, ?, ?, 'keeper', ?, 1)", [USER, turn.id, CHAT, `landed:character:${wren.id}`, `character:${wren.id}`]);
    });
    const keeperRef: AgentRef = { id: "keeper-perc-1", definition: "keeper", key: "keeper" };
    b.turns.ledger.record({ seq: 5, at: 2_000, run: "run-perc", scope, agent: keeperRef, event: { kind: "agent_started", definition: "keeper", connection: "c", model: "m", session: "s", given: [], for: "owed", operation: "stretch" } });
    b.turns.ledger.record({ seq: 6, at: 2_010, run: "run-perc", scope, agent: keeperRef, event: { kind: "tool_started", callId: "p-1", tool: "perceive", args: { who: "Wren Hale", text: "Saw the lantern sway." } } });
    b.turns.ledger.record({ seq: 7, at: 2_020, run: "run-perc", scope, agent: keeperRef, event: { kind: "tool_ended", callId: "p-1", tool: "perceive", result: { content: [{ type: "text", text: "Recorded." }] }, clean: true, endedRun: false, ms: 10 } });
    await b.turns.ledger.settled();
    const afterPerc = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(afterPerc.owed.find((o) => o.item === `landed:character:${wren.id}`)?.status).toBe("closed");
  }, 15_000);

  test("canonicalizes display-name character references in onReleased and take-in closure to one deduplicated character:<id> pair", async () => {
    const b = await openTurnBed({
      answers: [replying("Alden Hale sets the lantern down.")],
      global: "offscreen:\n  on: false\n",
    });
    beds.push(b);
    await playsWorld(b, world());

    const alden = await b.app.writes.run((db) => addCharacter(db, USER, CHAT, "Alden Hale", Date.now()), "adding Alden Hale");

    const turn = await b.app.writes.run((db) => {
      const begun = b.turns.store.user(USER).beginTurn({ chat: CHAT, kind: "new" });
      b.turns.ledger.beginTurn(db, {
        user: USER,
        turn: begun.id,
        chat: CHAT,
        session: "s-canon-1",
        message: { text: "Ask Alden Hale about the tide.", id: "m-canon-1", kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: null, feedback: null, received: 10_000 },
      });
      return begun;
    });
    const scope = { user: USER, chat: CHAT, session: "s-canon-1", turn: turn.id };

    // 1. A character piece with `key: null` and `plays: "Alden Hale"` (display name only).
    const nameOnlyAgent: AgentRef = { id: "char-alden-name", definition: "character", plays: "Alden Hale" };
    b.turns.ledger.record({
      seq: 1,
      at: 10_100,
      run: "run-canon",
      scope,
      agent: nameOnlyAgent,
      event: { kind: "agent_started", definition: "character", connection: "c", model: "m", session: "s-alden", given: [] },
    });
    // 2. A speech record referencing canonical `character:<id>` (`alden.id`) AND one referencing `character:Alden Hale`.
    b.turns.ledger.record({
      seq: 2,
      at: 10_120,
      run: "run-canon",
      scope,
      agent: { id: "author-1", definition: "author", key: "author" },
      event: { kind: "spoke", to: `character:${alden.id}`, text: "What does the tide chart say?", wait: false, wake: false, urgent: false },
    });
    b.turns.ledger.record({
      seq: 3,
      at: 10_130,
      run: "run-canon",
      scope,
      agent: { id: "author-1", definition: "author", key: "author" },
      event: { kind: "spoke", to: "character:Alden Hale", text: "Check the second lantern.", wait: false, wake: false, urgent: false },
    });
    await b.turns.ledger.settled();

    await b.turns.ledger.onReleased(scope, { length: 34, form: "tags", by: { id: "author-1", definition: "author", key: "author" } }, 10_200);
    await b.turns.ledger.settled();

    const released = await b.turns.ledger.read(USER, CHAT, turn.id);
    const landedItems = released.owed.filter((o) => o.item.startsWith("landed:"));
    const takeInItems = released.owed.filter((o) => o.item.startsWith("take-in:"));

    // Exactly ONE deduplicated canonical `character:<id>` pair — zero `character:Alden Hale` duplicates!
    expect(landedItems.map((o) => o.item)).toEqual([`landed:character:${alden.id}`]);
    expect(takeInItems.map((o) => o.item)).toEqual([`take-in:character:${alden.id}`]);

    // An incoming `take-in` piece with `key: null, plays: "Alden Hale"` resolves to canonical `character:<id>` and closes the owed row!
    b.turns.ledger.record({
      seq: 4,
      at: 10_300,
      run: "run-takein-name",
      scope,
      agent: { id: "char-alden-takein", definition: "character", plays: "Alden Hale" },
      event: { kind: "agent_started", definition: "character", connection: "c", model: "m", session: "s-alden", for: "take-in", given: [] },
    });
    b.turns.ledger.record({
      seq: 5,
      at: 10_350,
      run: "run-takein-name",
      scope,
      agent: { id: "char-alden-takein", definition: "character", plays: "Alden Hale" },
      event: { kind: "agent_ended", status: "done", usage: { calls: 1, input: 100, cacheRead: 0, cacheWrite: 0, output: 20 } },
    });
    await b.turns.ledger.settled();

    const afterTakeIn = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(afterTakeIn.owed.find((o) => o.item === `take-in:character:${alden.id}`)?.status).toBe("closed");
  }, 15_000);

  test("forwarded clean completions wait for delayed queued piece writes across agent_ended, run_ended, and onJob while stopped/failed stay open", async () => {
    const b = await openTurnBed({
      answers: [replying("Alden Hale sets the lantern down.")],
      global: "offscreen:\n  on: false\n",
    });
    beds.push(b);
    await playsWorld(b, world());

    const alden = await b.app.writes.run((db) => addCharacter(db, USER, CHAT, "Alden Hale", Date.now()), "adding Alden Hale");
    const mara = await b.app.writes.run((db) => addCharacter(db, USER, CHAT, "Mara Fen", Date.now()), "adding Mara Fen");

    const turn = await b.app.writes.run((db) => {
      const begun = b.turns.store.user(USER).beginTurn({ chat: CHAT, kind: "new" });
      b.turns.store.user(USER).addChanges(begun.id, engine(tick(30)));
      b.turns.ledger.beginTurn(db, {
        user: USER,
        turn: begun.id,
        chat: CHAT,
        session: "s-held-1",
        message: { text: "Check the harbor tide.", id: "m-held-1", kind: "new", whole: false, speaker: null, target: null, swipe: null, workflow: null, feedback: null, received: 20_000 },
      });
      return begun;
    });
    const scope = { user: USER, chat: CHAT, session: "s-held-1", turn: turn.id };

    b.turns.ledger.record({
      seq: 1,
      at: 20_100,
      run: "run-held-base",
      scope,
      agent: { id: "author-1", definition: "author", key: "author" },
      event: { kind: "spoke", to: `character:${alden.id}`, text: "Check the latch.", wait: false, wake: false, urgent: false },
    });
    b.turns.ledger.record({
      seq: 2,
      at: 20_110,
      run: "run-held-base",
      scope,
      agent: { id: "author-1", definition: "author", key: "author" },
      event: { kind: "spoke", to: `character:${mara.id}`, text: "Watch the dock.", wait: false, wake: false, urgent: false },
    });
    await b.turns.ledger.settled();
    await b.turns.ledger.onReleased(scope, { length: 24, form: "tags", by: { id: "author-1", definition: "author", key: "author" } }, 20_200);
    await b.turns.ledger.settled();

    const whileHeld = async (record: () => Promise<unknown> | void): Promise<void> => {
      const gate = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      let tripped = false;
      const blocker = b.app.writes.run(() => {
        if (!tripped) {
          tripped = true;
          entered.resolve();
          throw new FoldAway({ user: USER, node: "held-ledger-test" }, 1, { awayFor: () => gate.promise });
        }
      }, "holding write queue for deterministic ledger completion test");
      let pendingWrite: Promise<unknown> | void;
      try {
        await entered.promise;
        pendingWrite = record();
        await new Promise<void>((resolve) => setImmediate(resolve));
      } finally {
        gate.resolve();
        await blocker;
      }
      if (pendingWrite !== undefined) await pendingWrite;
      await b.turns.ledger.settled();
    };

    const sampleUsage: Usage = { calls: 1, input: 50, cacheRead: 0, cacheWrite: 0, output: 10 };
    const clerkJob = (id: string, state: "running" | "done" | "failed", started: number, ended?: number) => ({
      id,
      agent: "clerk",
      key: "clerk",
      brief: "Record engine",
      for: "owed",
      owed: true as const,
      state,
      scope,
      startedBy: "user" as const,
      started,
      ...(ended !== undefined ? { ended } : {}),
      usage: state === "running" ? { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } : sampleUsage,
    });

    // 1. Stopped / failed pieces emitted while WriteQueue is held MUST leave all owed items open.
    await whileHeld(() => {
      b.turns.ledger.record({ seq: 3, at: 20_300, run: "run-stop-takein", scope, agent: { id: "char-mara-stop", definition: "character", plays: "Mara Fen" }, event: { kind: "agent_started", definition: "character", connection: "c", model: "m", session: "s-mara", for: "take-in", given: [] } });
      b.turns.ledger.record({ seq: 4, at: 20_310, run: "run-stop-takein", scope, agent: { id: "char-mara-stop", definition: "character", plays: "Mara Fen" }, event: { kind: "agent_ended", status: "stopped", usage: sampleUsage } });
      b.turns.ledger.record({ seq: 5, at: 20_320, run: "run-fail-keeper", scope, agent: { id: "keeper-fail", definition: "keeper", key: "keeper" }, event: { kind: "agent_started", definition: "keeper", connection: "c", model: "m", session: "s-keeper", for: "owed", given: [] } });
      b.turns.ledger.record({ seq: 6, at: 20_330, run: "run-fail-keeper", scope, event: { kind: "run_ended", outcome: { status: "failed", released: false, error: { code: "provider", detail: "boom" }, usage: sampleUsage } } });
      b.turns.ledger.onJob(scope, clerkJob("job-clerk-fail", "failed", 20_340, 20_350));
    });

    const afterFailures = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(afterFailures.owed.find((o) => o.item === `take-in:character:${mara.id}`)?.status).toBe("open");
    expect(afterFailures.owed.find((o) => o.item === `take-in:character:${alden.id}`)?.status).toBe("open");
    expect(afterFailures.owed.find((o) => o.item === "story")?.status).toBe("open");
    expect(afterFailures.owed.find((o) => o.item === "engine")?.status).toBe("open");

    // 2. Clean `agent_ended` while WriteQueue is held awaits its queued piece UPDATE before `#closeOnCleanEnd`.
    await whileHeld(() => {
      b.turns.ledger.record({ seq: 7, at: 20_400, run: "run-done-takein", scope, agent: { id: "char-alden-done", definition: "character", plays: "Alden Hale" }, event: { kind: "agent_started", definition: "character", connection: "c", model: "m", session: "s-alden", for: "take-in", given: [] } });
      b.turns.ledger.record({ seq: 8, at: 20_410, run: "run-done-takein", scope, agent: { id: "char-alden-done", definition: "character", plays: "Alden Hale" }, event: { kind: "agent_ended", status: "done", usage: sampleUsage } });
    });

    const afterAgentDone = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(afterAgentDone.owed.find((o) => o.item === `take-in:character:${alden.id}`)?.status).toBe("closed");
    expect(afterAgentDone.owed.find((o) => o.item === `take-in:character:${mara.id}`)?.status).toBe("open");

    // 3. Clean `run_ended` while WriteQueue is held awaits its queued piece UPDATE before `#closeOnCleanEnd`.
    await whileHeld(() => {
      b.turns.ledger.record({ seq: 9, at: 20_500, run: "run-done-keeper", scope, agent: { id: "keeper-done", definition: "keeper", key: "keeper" }, event: { kind: "agent_started", definition: "keeper", connection: "c", model: "m", session: "s-keeper", for: "owed", given: [] } });
      b.turns.ledger.record({ seq: 10, at: 20_510, run: "run-done-keeper", scope, event: { kind: "run_ended", outcome: { status: "no-reply", released: false, usage: sampleUsage } } });
    });

    const afterRunDone = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(afterRunDone.owed.find((o) => o.item === "story")?.status).toBe("closed");
    expect(afterRunDone.owed.find((o) => o.item === "cast")?.status).toBe("closed");
    expect(afterRunDone.owed.find((o) => o.item === "engine")?.status).toBe("open");

    // 4. Clean `onJob` while WriteQueue is held executes its piece SELECT ordered after queued INSERT/UPDATE writes.
    await whileHeld(() => {
      b.turns.ledger.onJob(scope, clerkJob("job-clerk-done", "running", 20_600));
      b.turns.ledger.record({ seq: 11, at: 20_610, run: "run-done-clerk", scope, agent: { id: "clerk-done", definition: "clerk", key: "clerk", job: "job-clerk-done" }, event: { kind: "agent_started", definition: "clerk", connection: "c", model: "m", session: "s-clerk", for: "owed", given: [] } });
      const simulatedDoneWrite = b.app.writes.run((db) => {
        db.run("UPDATE turn_ledger_piece SET state = 'done', ended = 20620 WHERE user = ? AND run = ? AND agent = ?", [USER, "run-done-clerk", "clerk-done"]);
      }, "simulating delayed clerk piece done write before onJob");
      b.turns.ledger.onJob(scope, clerkJob("job-clerk-done", "done", 20_600, 20_630));
      return simulatedDoneWrite;
    });

    const afterJobDone = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(afterJobDone.owed.find((o) => o.item === "engine")?.status).toBe("closed");
    expect(afterJobDone.owed.find((o) => o.item === `take-in:character:${mara.id}`)?.status).toBe("open");
  }, 15_000);
});
