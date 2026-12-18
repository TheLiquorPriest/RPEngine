// §4.56. Ledger settings, migrations, swipe precedence and the size of a ledger page.

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { migrate, Migrations } from "../../src/app/migrations";
import { landedItem } from "../../src/cast/perceive";
import { addCharacter } from "../../src/cast/record";
import { STORE_MIGRATIONS } from "../../src/store";
import { groupOf } from "../../src/app/setting-list";
import type { ApiRoutes } from "../../src/shared/api";
import { extractPeopleKeys, HARNESS_MIGRATIONS, parseBeatFirstLine, pieceIdOf, TURN_DEFAULTS, TURN_SETTINGS } from "../../src/turn";
import { replyProblems } from "../app/call";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

type LedgerReply = ApiRoutes["GET /api/v1/chats/:chat/turns/:turn/ledger"]["reply"];
type PieceTraceReply = ApiRoutes["GET /api/v1/chats/:chat/turns/:turn/pieces/:piece/trace"]["reply"];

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

});
