// §5.5. Real migrations, turn and grid reducers, atomic writes and file-backed
// worker snapshots. The page grant, host proofs and all records are invented.
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ref, StockTraceEvent, TrustedScope } from "rp-harness/contract";
import { type CallAuth, lineLog } from "../../src/app";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import { Workers } from "../../src/app/workers/pool";
import { CAST_WRITE } from "../../src/cast/fold";
import { ENGINE_EVENTS } from "../../src/engine/engine-pack";
import { gridMoves } from "../../src/iface/map/moves";
import { drawnOf, NOTHING_MOVES, place } from "../../src/packs/space/core/grid-model";
import type { SceneQuery } from "../../src/shared/scene-events";
import { STORE_MIGRATIONS } from "../../src/store/schema";
import { FIRST_REALITY } from "../../src/store/types";
import { EvidenceService } from "../../src/turn/evidence";
import { RETENTION_MIGRATIONS } from "../../src/turn/retention-tables";
import { TREE_MIGRATIONS } from "../../src/tree/chats";
import { appendScene, type SceneAdmission, type SceneContext, type SceneSource } from "../../src/turn/scene-events";
import { sceneRead } from "../../src/turn/scene-events/read";
import { type SceneBinding, sceneRoutes } from "../../src/turn/scene-routes";
import { STORE_AREAS } from "../../src/turn/store-areas";
import { HARNESS_MIGRATIONS, PROMPT_MIGRATIONS } from "../../src/turn/tables";
import { INN, INN_ROWS, worldWith } from "../iface/map/fixtures";
import { engine, goTo, play, shown, testStore, USER } from "../store/fixtures";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
const ref = (id: string, rev = "1"): Ref => ({ id, space: "harbor", kind: "record", rev, digest: id + "-" + rev });
const work = { assignment: "trip", attempt: "first", talk: "desk" };
const auth: CallAuth = { user: USER, access: "page", listener: "tcp", credential: { kind: "page", hash: "reader", madeBy: null, until: 30000 } };
const context: SceneContext = {
  beat: "landing", trial: null, clock: null, stage: "actual", actor: null, playedBy: null, voice: null, understudy: null,
  audience: null, respondsTo: null, parallelGroup: null, changeRef: null, supersedes: null, roomRev: null,
};

async function fixture(openAt?: { file: string; turn: string }) {
  if (!openAt) {
    const dir = await mkdtemp(join(tmpdir(), "scene-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    openAt = { file: join(dir, "scene.db"), turn: "" };
  }
  const { file } = openAt;
  const db = openDatabase(file, 2000);
  const migrations = new Migrations();
  migrations.add("store", STORE_MIGRATIONS);
  migrations.add("prompt", PROMPT_MIGRATIONS);
  migrations.add("files", TREE_MIGRATIONS);
  migrations.add("harness", HARNESS_MIGRATIONS);
  migrations.add("retention", RETENTION_MIGRATIONS);
  migrate(db, migrations, { user: USER, version: "new", backups: null, now: () => 1 });
  const writes = new WriteQueue(db, 20);
  const workers = new Workers({ name: "scene", threads: 1, log: lineLog(() => {}) });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await workers.close();
    await writes.close();
    db.close();
  };
  cleanups.push(close);
  const { s, store, revision, world } = testStore({ db, areas: STORE_AREAS, world: worldWith(INN) });
  const chat = "c", scene = "inn", session = "s";
  const turn = openAt.turn || await writes.run(() => {
    s.createChat({ id: chat, revision });
    play(s, chat, "m1", "one", 1, []);
    return play(s, chat, "m2", "two", 2, []).id;
  });
  const node = s.path(chat).find(p => p.turn === turn)?.node;
  if (!node) throw Error("missing path");
  const state = { clock: 4, allowed: true, disclose: true, membershipRev: "members", memoryRev: "notes", grant: "1", node };
  const scope: TrustedScope = {
    host: "local", user: USER, principal: "owner", grant: ref("grant"), generation: "boot", chat,
    path: { space: "harbor", branch: "north", reality: FIRST_REALITY, epoch: "one", scene, turn, take: "first" },
  };
  const evidence = new EvidenceService({
    db, writes, scope, recipient: "viewer", store: "local", rows: 50, bytes: 32000, now: () => state.clock,
    authorize: (_, caller) => state.allowed && caller.grant.rev === state.grant,
    visible: (_, __, recipient, r) => recipient === "viewer" && r.id !== "hidden",
    provenance: (into, caller) => into === db && into.inTransaction && caller.chat === chat
      ? { complete: true, peers: [], sources: [{ chat, kind: "turn", item: turn }, { chat, kind: "session", item: session }] }
      : undefined,
    attest: () => true, observed: () => false, external: () => "current", producer: () => false, intake: () => undefined,
  });
  const cut = { evidence, node: state.node, current: () => s.path(chat).some(p => p.node === state.node && p.turn === turn) };
  const revoked = new AbortController();
  const binding: SceneBinding = {
    reads: { workers, store }, limits: { boardReadBytes: 16000, boardReadRows: 10 },
    snapshot: () => ({ ...cut, session, revoked: revoked.signal, membershipRev: state.membershipRev, memoryRev: state.memoryRev,
      permits: caller => caller.credential?.hash === "reader", disclose: event => state.disclose || event.kind !== "aside" }),
    run: packet => sceneRead(packet),
  };
  const [route] = sceneRoutes(binding);
  const read = async (query: Partial<SceneQuery> = {}, caller = auth, signal = new AbortController().signal) =>
    route.handle({ user: USER, auth: caller, signal, body: undefined, query: { turn, ...query }, params: { chat, scene } });
  function admission(id: string, source: SceneSource, fields: Partial<SceneContext> = {}, rev = "1"): SceneAdmission {
    const sourceRef = ref(id, rev);
    return {
      ...cut, source, context: { ...context, ...fields }, accepted: (_, __, reader) => reader === "viewer",
      revision: { origin: sourceRef.digest, material: { source: sourceRef, size: 12, unit: "utf16", mode: "reference" },
        author: "pilot", producer: work, fields: [], audience: ["viewer"], type: "observation",
        basis: { scope: scope.path, sources: [ref("basis")], reads: [], contracts: [] } },
    };
  }
  function trace(seq: number, event: StockTraceEvent): Extract<SceneSource, { type: "trace" }> {
    return { type: "trace", record: { run: "run", generation: "boot", path: scope.path, scope: { user: USER, chat, turn, session }, seq, at: 1, work, event } };
  }
  const write = (a: SceneAdmission) => writes.run(into => appendScene(into, a));
  return { chat, turn, s, world, store, file, close, state, binding, revoked, trace, read, admission, write, writes };
}

test("the reader reopens mid-ruling at a frozen cut and a replay cannot duplicate the result", async () => {
  const t = await fixture();
  const intent = t.admission("ask", { type: "table", fact: { kind: "intent", text: "cross" } }, { stage: "proposal" });
  const approval = t.admission("approval", { type: "table", fact: { kind: "decision", approved: true } },
    { stage: "approval", respondsTo: ref("ask") });
  await t.write(intent);
  await t.write(approval);
  t.binding.limits.boardReadRows = 1;
  const start = await t.read();
  await expect(t.read({ after: "01" })).rejects.toMatchObject({ status: 400 });
  await expect(t.read({ at: "99" })).rejects.toMatchObject({ status: 409 });
  expect(start).toMatchObject({ high: "2", through: "1", more: true, items: [{ kind: "intent", stage: "proposal", roomRev: null }] });
  const ruling = t.admission("resolve", { type: "table", fact: { kind: "ruling", decision: "allow", reason: "ready", at: null } },
    { respondsTo: ref("approval") });
  expect(await t.write(ruling)).toMatchObject([{ high: "3" }]);
  expect(await t.write(ruling)).toEqual([]);
  expect(await t.read({ cursor: start.next })).toMatchObject({ high: "2", through: "2", more: false, items: [{ kind: "decision" }] });
  await expect(t.read({ cursor: start.next, take: "other" })).rejects.toMatchObject({ status: 409 });
  expect(await t.read({ beat: "other" })).toMatchObject({ items: [], through: "1", more: true });
  await t.close();
  const cold = await fixture(t);
  expect(await cold.read({ at: start.high })).toMatchObject({ high: "2", through: "2", asOf: start.asOf });
  expect(await cold.read({ after: start.high })).toMatchObject({ items: [{ kind: "ruling", respondsTo: ref("approval") }], high: "3" });
  await cold.writes.run(db => db.run("DELETE FROM turn_ledger_meta WHERE kind LIKE 'scene:%' AND key='seq:2'"));
  await cold.writes.run(db => db.run("UPDATE turn_ledger_meta SET extra='bad' WHERE kind LIKE 'scene:%' AND key='seq:3'"));
  expect(await cold.read()).toMatchObject({ gaps: [{ seq: "2", reason: "missing" }, { seq: "3", reason: "unreadable" }], through: "3" });
});

test("private asides require current reader proof through delivery, independent of seat and voice", async () => {
  const t = await fixture();
  const aside = t.admission("aside", {
    ...t.trace(1, { kind: "spoke", window: true, to: "side", text: "private", wait: false, wake: false, urgent: false }),
    speech: { kind: "aside", to: ["bram"], returnBeat: "landing" },
  }, { audience: ["bram"], playedBy: { key: "group", definition: "cast", membershipRev: "old" },
    voice: "pilot", actor: "wren", understudy: true, parallelGroup: "knot" });
  await expect(t.write({ ...aside, accepted: () => false })).rejects.toThrow("forbidden");
  await expect(t.write({ ...aside, context: { ...aside.context, audience: null } })).rejects.toThrow("invalid");
  await expect(t.write(t.admission("activity", t.trace(2, { kind: "window_changed", window: "side", life: "scene", op: "opened" })))).rejects.toThrow();
  await expect(t.write({ ...aside, context: { ...aside.context, playedBy: { definition: "ensemble", key: "ensemble:g", membershipRev: "old" } } })).rejects.toThrow("stale");
  const old = t.trace(4, { kind: "spoke", window: true, to: "main", text: "prior", wait: false, wake: false, urgent: false });
  old.record.generation = "other";
  await expect(t.write(t.admission("old", { ...old, speech: { kind: "speech", to: null, returnBeat: null } }))).rejects.toThrow("stale");
  await t.write(aside);
  await t.write(t.admission("seat", { type: "table", fact: { kind: "seat", person: "guest", table: "main" } }));
  t.binding.limits.boardReadRows = 1;
  const start = await t.read();
  expect(start.items).toMatchObject([{ kind: "aside", audience: ["bram"], actor: "wren", voice: "pilot", understudy: true, returnBeat: "landing" }]);
  await expect(t.read({}, { ...auth, credential: { kind: "web", hash: "other", madeBy: null, until: null } })).rejects.toMatchObject({ status: 403 });
  await expect(t.read({}, { ...auth, user: "other" })).rejects.toThrow();
  t.state.membershipRev = "changed";
  await expect(t.read({ cursor: start.next })).rejects.toMatchObject({ status: 409 });
  t.state.membershipRev = "members";
  t.state.memoryRev = "edited";
  await expect(t.read({ cursor: start.next })).rejects.toMatchObject({ status: 409 });
  t.state.disclose = false;
  await expect(t.read()).rejects.toMatchObject({ status: 403 });
  expect((await t.read({ after: "1" })).items).toMatchObject([{ kind: "seat", audience: null }]);
  await expect(t.write(t.admission("missing", { type: "change", id: 99999 }, { changeRef: ref("99999") }))).rejects.toThrow("unavailable");
  t.state.disclose = true;
  const stop = new AbortController();
  t.binding.run = async packet => { stop.abort(Error("gone")); return sceneRead(packet); };
  await expect(t.read({}, auth, stop.signal)).rejects.toThrow("gone");
  t.binding.run = async packet => { t.state.allowed = false; return sceneRead(packet); };
  await expect(t.read()).rejects.toMatchObject({ status: 403 });
  t.state.allowed = true;
  t.binding.run = async packet => { t.state.clock = 30000; return sceneRead(packet); };
  await expect(t.read()).rejects.toMatchObject({ status: 403 });
  t.state.clock = 4;
  t.binding.run = async (packet, signal) => {
    t.revoked.abort();
    expect(signal.aborted).toBe(true);
    return sceneRead(packet);
  };
  await expect(t.read()).rejects.toMatchObject({ status: 403 });
});

test("recorded path, room and measurement stay at their accepted revision, including a filtered gap", async () => {
  const t = await fixture();
  const drawn = drawnOf(t.world, "common_room")!;
  expect(drawnOf(t.world, "market_square")).toBeNull();
  const moving = place(drawn, NOTHING_MOVES, "wren", [6, 5]).moving;
  const roomRev = ref("room");
  await t.write(t.admission("grid", { type: "grid", drawn, moving, exitDoors: new Set([5]) }, { roomRev, clock: 11 }));
  for (const column of [6, 9]) {
    const row = await t.writes.run(() => {
      const state = t.s.stateAt(t.turn).state;
      const result = gridMoves().place({ state, env: t.store.env, who: "wren", place: "common_room", square: [column, 5] });
      if (!("events" in result)) throw Error("move");
      return t.s.addChanges(t.turn, [{ lane: "engine", op: "space.pos", value: result.events[0] }]).changes[0];
    });
    expect(row.applied).toBe(true);
    await t.write(t.admission("move" + column, { type: "change", id: row.id }, { roomRev, changeRef: ref(String(row.id)) }));
  }
  const sight = t.trace(1, { kind: "tool_ended", tool: "map_measure", callId: "c", invocation: "i", clean: true, ms: 1,
    endedRun: false, resultRef: ref("basis"), result: { content: [], data: { from: { at: [6, 5] }, to: { at: [9, 5] }, sees: false, clear: true, lit: false } } });
  await t.write(t.admission("seen", sight, { actor: "wren", roomRev }));
  const page = await t.read();
  expect(page.items).toMatchObject([
    { kind: "room", room: { rows: INN_ROWS, exitsKnown: true, exits: [{ square: [6, 1] }], positions: [{ id: "wren", square: [6, 5] }] }, clock: 11 },
    { kind: "position", from: null, to: [6, 5], path: null },
    { kind: "position", path: [[6, 5], [7, 5], [8, 5], [9, 5]], roomRev },
    { kind: "sight", viewer: "wren", seen: false, lit: false, clear: true },
  ]);
  t.binding.limits.boardReadBytes = 650;
  const narrow = await t.read();
  expect(narrow.gaps[0]).toEqual({ seq: "1", reason: "oversize" });
  expect(Buffer.byteLength(JSON.stringify(narrow))).toBeLessThanOrEqual(650);
});

test("accepted changes retain both crossings, the precise witness and the roll without a ruling", async () => {
  const t = await fixture();
  const { changes } = await t.writes.run(() => t.s.addChanges(t.turn, [
    ...engine(goTo("bram", "cellar"), goTo("bram", "common_room")),
    { lane: "engine", op: ENGINE_EVENTS.check, value: { type: ENGINE_EVENTS.check, data: { actor: "bram", check: "test", total: 7, outcome: "passed" } } },
    { lane: "story", op: CAST_WRITE, value: { character: "bram", item: "p", part: "perception",
      value: { of: t.turn, _table: "main", _lines: [{ source: "l1", start: 0 }], content: "omitted" } } },
  ]));
  for (const [index, row] of changes.entries()) {
    expect(row.applied).toBe(true);
    const movement = index < 2 ? { previous: index ? "cellar" : "common_room", place: "common_room" } : undefined;
    await t.write(t.admission("change" + index, { type: "change", id: row.id, movement },
      { actor: "bram", audience: index === 3 ? ["bram"] : null, changeRef: ref(String(row.id)) }));
  }
  const page = await t.read();
  expect(page.items).toMatchObject([{ kind: "attendance", transition: "left" }, { kind: "attendance", transition: "arrived" },
    { kind: "roll", total: 7 }, { kind: "witness", person: "bram", lines: ["l1"] }]);
  expect(JSON.stringify(page)).not.toContain("omitted");
  const corrected = await t.writes.run(() => t.s.addChanges(t.turn, [
    { lane: "story", op: CAST_WRITE, value: { character: "bram", item: "p", part: "perception", value: { of: t.turn, _cuts: ["l1"] } } },
  ]).changes[0]);
  await t.write(t.admission("change3", { type: "change", id: corrected.id },
    { stage: "correction", supersedes: ref("change3"), changeRef: ref(String(corrected.id)) }, "2"));
  expect((await t.read({ after: "4" })).items).toMatchObject([{ kind: "correction", person: "bram", lines: ["l1"], supersedes: ref("change3") }]);
});

test("trial status is historical and an earlier swipe rebasing the same tail cannot borrow it", async () => {
  const t = await fixture();
  const trial = await t.writes.run(() => {
    const state = t.s.stateAt(t.turn).state;
    return t.s.trials.open({ chat: t.chat, turn: t.turn, owner: "desk", name: "crossing", who: "pilot",
      seed: "first", baseUpto: 0, openState: state, baseState: state, atClock: 11, atLabel: null,
      beat: "landing", purpose: null, isTable: true, now: 1 });
  });
  const fields = { trial: String(trial.id), clock: 11 };
  await t.write(t.admission("open", { type: "trial", action: "open", id: trial.id }, { ...fields, stage: "rehearsal" }));
  const practice = t.trace(1, { kind: "tool_ended", tool: "world_apply", callId: "trial", invocation: "first", clean: true,
    ms: 1, endedRun: false, resultRef: ref("basis"), result: { content: [], data: { operations: [
      { op: "act", n: 1, action: "step", applied: true, changes: [-1], roll: { rolled: 6, dice: "d6" }, outcome: "pass" },
    ] } } });
  const step = t.admission("practice", { ...practice, operation: { n: 1, part: "roll" } },
    { ...fields, stage: "rehearsal", actor: "pilot" });
  await expect(t.write({ ...step, context: { ...step.context, stage: "actual" } })).rejects.toThrow("invalid");
  await t.write(step);
  await t.writes.run(() => t.s.trials.setStatus(trial.id, "kept", 2));
  await t.write(t.admission("kept", { type: "trial", action: "keep", id: trial.id }, fields));
  expect((await t.read()).items).toMatchObject([{ kind: "trial", status: "open", stage: "rehearsal" },
    { kind: "roll", stage: "rehearsal", total: 6 }, { kind: "trial", status: "kept", stage: "actual" }]);
  await t.writes.run(() => {
    play(t.s, t.chat, "m1", "other", 3, [], { on: null, kind: "swipe" });
    t.s.sync(t.chat, shown(["u", "go"], ["m1", "other", 3], ["u2", "next"], ["m2", "two", 2]));
  });
  const rebased = t.s.path(t.chat).find(p => p.turn === t.turn)!;
  expect(rebased.own).toBe(false);
  await expect(t.read()).rejects.toMatchObject({ status: 409 });
  const previous = t.binding.snapshot;
  if (!rebased.node) throw Error("missing rebase");
  t.state.node = rebased.node;
  t.binding.snapshot = (...args) => ({ ...previous(...args), node: t.state.node });
  await expect(t.read()).rejects.toMatchObject({ status: 503 });
  const fresh = t.admission("fresh", { type: "table", fact: { kind: "reaction", text: "return" } });
  await t.write({ ...fresh, node: rebased.node });
  expect((await t.read()).items).toMatchObject([{ kind: "reaction", seq: "1" }]);
});

test("actual attempts, odds, consequences and reply stages link without promoting the prediction", async () => {
  const t = await fixture();
  const odds = t.trace(1, { kind: "tool_ended", tool: "checks_odds", callId: "c", invocation: "i", clean: true, ms: 1,
    endedRun: false, resultRef: ref("basis"), result: { content: [], data: { odds: { action: "jump", chances: { pass: 40 }, dc: 12 } } } });
  await t.write(t.admission("odds", odds, { stage: "proposal" }));
  const { changes } = await t.writes.run(() => t.s.addChanges(t.turn, [
    { lane: "engine", op: "combat.start", value: { type: "combat.start", data: { encounter: "race", place: "common_room",
      order: [{ id: "wren", side: "first", init: 10, left: {} }, { id: "bram", side: "second", init: 6, left: {} }] } } },
    { lane: "engine", op: "combat.act", value: { type: "combat.act", data: { encounter: "race", actor: "wren", target: "bram",
      action: "jump", outcome: "passed", reachable: false, roll: "test" } } },
    ...engine(goTo("bram", "cellar")),
  ]));
  const [, act, effect] = changes;
  expect(act.applied).toBe(true);
  const attempt = t.admission("act", { type: "change", id: act.id }, { actor: "wren", changeRef: ref(String(act.id)), respondsTo: ref("odds") });
  await t.write(attempt);
  await t.write(t.admission("result", { type: "change", id: effect.id }, { stage: "consequence", changeRef: ref(String(effect.id)), respondsTo: ref("act") }));
  const draft = t.trace(2, { kind: "reply_part", part: "end", order: 1, op: "written", by: { id: "p", definition: "player" }, length: 3, callId: "a" });
  await t.write(t.admission("draft", draft, { stage: "draft" }));
  await t.write(t.admission("draft", t.trace(3, { kind: "reply_part", part: "end", order: 1, op: "rewritten",
    by: { id: "p", definition: "player" }, length: 4, callId: "b" }), { stage: "replacement", supersedes: ref("draft") }, "2"));
  await t.write(t.admission("release", t.trace(4, { kind: "part_released", part: "end", order: 1, text: "done", final: true }),
    { stage: "release", respondsTo: ref("draft", "2") }));
  expect((await t.read({ take: "first" })).items).toMatchObject([
    { kind: "odds", chances: { pass: 40 } }, { kind: "attempt", reachable: false, result: "passed", roll: "test" },
    { kind: "consequence", op: "set", respondsTo: ref("act") }, { kind: "part", stage: "draft" },
    { kind: "part", stage: "replacement", supersedes: ref("draft") }, { kind: "part", stage: "release" },
  ]);
  await expect(t.write(t.admission("again", attempt.source, attempt.context))).rejects.toThrow("conflict");
  expect((await t.read()).high).toBe("6");
});
