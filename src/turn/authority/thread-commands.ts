// A page selection locates a head. Only the mounted writer can sign an
// original, and only Harness can decide whether that command took effect.
import type { Database } from "bun:sqlite";
import type { App } from "../../app";
import { observePageIssues } from "../../app/auth";
import { removing, unplaced } from "../../app/retained";
import { nonblank } from "../evidence/journal";
import { digest, encode, requireEvidence, same } from "../evidence/scope";
import type { SteerCall } from "../steer-binding";
import type { EnrollmentOwner } from "./enrollment";
import { authenticated, sameScope } from "./owner";
import type { Original, PressHold, PressRequest, TalkActor, ThreadOwner, ThreadWriter } from "./types";

type Location = NonNullable<Original["close"]>;
type SignedPress = {
  op: string; rev: string; place: Location; owner: string; registry: string; issuedBy: string;
  continuity?: { revision: string; proof: string };
  stop?: TalkActor;
};
type Inputs = Omit<EnrollmentOwner, "retain"> & { thread?: ThreadOwner["open"] };
type Place = (db: Database, location: Location, run: string | undefined, row: number | bigint) => void;

// Only the installed thread issuer can pair a Stop with the physical
// placement it just checked. Keep a reader, never its result. Delegated
// presses continue through the independent destination checks.
type StopSample = { original: Original; place: Location };
const stops = new WeakMap<PressHold, (observe: ThreadWriter["current"]) => StopSample | undefined>();

export function stopReader(hold: PressHold, observe: ThreadWriter["current"]) {
  const read = stops.get(hold);
  if (read) return () => read(observe);
}

// UUIDs name submissions. A separate key space in the same authorization
// table names immutable command approvals. No synthetic task or receipt.
const key = (op: string) => "press:" + digest(op);

function project(record: SignedPress, place: Location): Original {
  const { op, rev, stop } = record;
  const { scope, store, writer } = place;
  const { session, generation, path: { epoch, attempt } } = scope;
  const target = { kind: "talk", id: session, session, chat: scope.chat ?? null, generation, rev };
  const control = { op, epoch, attempt, expectedRev: rev };
  if (!stop) return { target, control, close: place,
    variant: { kind: "closeTalk", target: { id: session, generation, rev, run: null } } };
  const { member, custody } = stop;
  const run = member.run;
  return { target: { ...target, run }, control: { ...control, run },
    variant: { kind: "stopTalk", session, run, generation, rev },
    live: { scope, writer, store, custody, action: { kind: "stopTalk", session, run },
      head: { target: session, members: [member], run, generation, epoch, attempt, rev } } };
}

function matches(call: PressRequest, original: Original) {
  const { target, control } = original;
  const { chat, generation, rev, run } = target;
  const { epoch, attempt, op } = control;
  if (call.close) return !call.selection && !!original.close
    && same(call.close, { session: target.session, chat, generation, rev, epoch, attempt });
  if (!call.selection) return true;
  return !!original.live && same(call.selection, { action: original.live.action,
    press: { op, chat, generation, rev, epoch, run, attempt } });
}

export function threadCommands(app: App, input: Inputs, place: Place) {
  let writer: ThreadWriter | undefined;
  const { original: other, thread, live } = input;
  const valid = ({ user, auth, signal }: SteerCall) => !signal.aborted && !app.builds.stopping.aborted
    && !app.builds.barred && user === auth.user && authenticated(app, auth) && app.auth.owner === user
    && other === input.original && live === input.live && thread === input.thread && !removing(app.db, user) && !unplaced(app.db, user);

  const physical = input.owner;
  const attest = physical.continuity;
  const issuer = app.auth, connection = app.db;
  const issued = attest && observePageIssues(issuer, connection);
  function fresh({ credential }: SteerCall["auth"]) {
    return app.auth === issuer && app.db === connection && !!credential && issued?.(credential, app.now()) === true;
  }
  function continuity(place: Location) {
    requireEvidence(attest && input.owner === physical && attest === physical.continuity, "stale");
    const primary = attest.call(physical, place.writer, place.store);
    const other = place.catalog;
    const catalog = other && attest.call(physical, other.writer, other.store);
    requireEvidence(primary && (!other || other.writer === place.writer && catalog), "stale");
    return digest([primary, catalog ?? null]);
  }

  function read(user: string, op: string, auth?: SteerCall["auth"]) {
    requireEvidence(writer && nonblank(op) && !op.includes("\0") && Buffer.byteLength(op) <= input.limits().inputBytes, "forbidden");
    const observe = writer.current;
    const row = app.db.query<{ body: string | null; seal: string; state: string }, [number, string, string]>(
      `SELECT CASE WHEN octet_length(original)<=? THEN original END AS body,
        CASE WHEN octet_length(seal)=64 THEN seal END AS seal,state FROM talk_authorization
        WHERE user=? AND run=?`).get(input.limits().bytes, user, key(op));
    if (!row) return;
    requireEvidence(!app.db.query("SELECT 1 FROM talk_authorization WHERE user=? AND op=?").get(user, op), "conflict");
    requireEvidence(row.body && row.state === "closed" && row.seal === writer.seal([user, op, row.body, row.state]), "forbidden");
    const saved: SignedPress = JSON.parse(row.body);
    const account = input.owner.current();
    requireEvidence(account && saved.op === op && digest(input.registry()) === saved.registry, "stale");
    const binding = saved.continuity;
    if (attest && auth) requireEvidence(fresh(auth), "stale");
    const current = observe.call(writer, saved.place.scope.session);
    requireEvidence(current && writer.current === observe && current.scope.user === user, "stale");
    if (binding) requireEvidence(binding.proof === continuity(current), "stale");
    const original = project(saved, current);
    if (same(saved.place, current) && digest(account) === saved.owner)
      return { original, seal: row.seal, place: saved.stop ? current : undefined };

    // A new lease can verify an earlier Close, never execute it. Rebuild
    // both original identities from the current cut and the sealed lease.
    const credential = auth?.credential;
    const previous = saved.place.writer;
    requireEvidence(!saved.stop && binding && previous !== current.writer && binding.revision !== account.revision
      && saved.owner === digest({ ...account, revision: binding.revision })
      && same(saved.place, { ...current, writer: previous,
        ...(current.catalog && { catalog: { ...current.catalog, writer: previous } }) })
      && credential?.kind === "page"
      && saved.issuedBy !== writer.seal(["credential", credential.hash]), "stale");
    original.lookup = writer.seal(["lookup", row.seal, current, account, credential.hash]);
    const prior = { writer: previous, witness: digest(project(saved, saved.place)) };
    return { original, seal: row.seal, prior };
  }

  const threads: ThreadOwner = {
    issued: fresh,
    owns: (user, op) => !!app.db.query("SELECT 1 FROM talk_authorization WHERE user=? AND run=?").get(user, key(op)),
    connect(source) {
      requireEvidence(!writer, "conflict");
      writer = source;
    },
    async open(auth, chat, signal, first) {
      requireEvidence(thread && valid({ user: auth.user, auth, signal }), "unavailable");
      return thread(auth, chat, signal, first);
    },
    async withdraw(call, op) {
      const { user, signal } = call;
      if (!valid(call)) return false;
      return app.writes.run(db => {
        if (!writer || !valid(call)) return false;
        const saved = read(user, op, call.auth);
        if (!saved || saved.prior) return false;
        return db.run("UPDATE talk_authorization SET state='withdrawn',seal=? WHERE user=? AND run=? AND seal=?",
          [writer.seal([saved.seal, "withdrawn"]), user, key(op), saved.seal]).changes === 1;
      }, undefined, signal);
    },
  };

  async function issue(call: PressRequest, op: string) {
    const { user, auth, signal, close, selection } = call;
    const session = close?.session ?? (selection?.action.kind === "stopTalk" ? selection.action.session : undefined);
    const lane = input.turns();
    const account = input.owner.current();
    const here = session && writer?.current(session);
    const api = lane?.harness.talks;
    requireEvidence(writer && lane?.authority && api?.head && here && session && account && auth.credential, "unavailable");
    const { scope } = here;
    const { bytes, scan } = input.limits();
    const owner = digest(account), registry = digest(input.registry());
    const issuedBy = writer.seal(["credential", auth.credential.hash]);
    const current = () => valid(call) && !writer?.jobPress?.(op) && (!attest || fresh(auth))
      && lane === input.turns() && same(here, writer?.current(session))
      && owner === digest(input.owner.current() ?? null) && registry === digest(input.registry());
    const head = await lane.authority.read(auth, { kind: "talk", operation: "talk-head", depth: "summary",
      id: session, session, chat: scope.chat ?? null }, signal, async at => {
      requireEvidence(sameScope(at, scope) && current(), "stale");
      return api.head!(at, { bytes, scan, signal });
    });
    requireEvidence(current() && !("unavailable" in head) && head.view.session === session
      && head.view.chat === scope.chat && head.generation === scope.generation && nonblank(head.rev), "stale");
    const saved: SignedPress = { op, rev: head.rev, place: here, owner, registry, issuedBy };
    if (selection) {
      const run = head.stoppable?.run;
      requireEvidence(run && head.latestRun === run && head.view.run === run
        && head.stoppable?.generation === scope.generation && input.live, "stale");
      const actor = writer.active(scope, run);
      requireEvidence(actor && actor.member.agent.definition === head.view.agent, "stale");
      saved.stop = actor;
    }
    const original = project(saved, here);
    requireEvidence(matches(call, original), "stale");
    return app.writes.run(db => {
      requireEvidence(writer && db.inTransaction && current() && (!saved.stop
        || same(saved.stop, writer.active(scope, saved.stop.member.run))), "stale");
      const previous = read(user, op);
      if (previous) {
        requireEvidence(same(previous.original, original), "conflict");
        return previous;
      }
      if (!saved.stop && attest) saved.continuity = { revision: account.revision, proof: continuity(here) };
      const body = encode(saved);
      requireEvidence(Buffer.byteLength(body) <= bytes, "unavailable");
      const inserted = db.run(`INSERT INTO talk_authorization(user,run,original,seal,state)
        VALUES(?,?,?,?,'closed')`, [user, key(op), body, writer.seal([user, op, body, "closed"])]);
      place(db, here, saved.stop?.member.run, inserted.lastInsertRowid);
      const checked = read(user, op);
      requireEvidence(current() && checked && same(checked.original, original), "stale");
      return checked;
    }, undefined, signal);
  }

  const original: NonNullable<Inputs["original"]> = async (request, op) => {
    const { user, signal } = request;
    const { auth, close, selection } = request;
    const call = { user, ...structuredClone({ auth, close, selection }), signal };
    requireEvidence(valid(call), "forbidden");
    const selected = !!call.close || call.selection?.action.kind === "stopTalk";
    let saved = read(user, op, call.auth);
    const outside = await other?.(saved || selected ? { user, auth: call.auth, signal } : call, op);
    if (outside) {
      if (outside === "ambiguous") return outside;
      let delegated = false;
      try {
        if (!valid(call) || saved || selected || read(user, op)) return "ambiguous";
        const current = outside.current;
        const checked = () => {
          if (!valid(call) || current !== outside.current || read(user, op)) return;
          const value = current.call(outside);
          if (value && value.variant.kind !== "stopTalk" && value.variant.kind !== "closeTalk") return value;
        };
        if (!checked()) return "ambiguous";
        delegated = true;
        return { ...outside, current: checked, release: () => outside.release() };
      } finally { if (!delegated) outside.release(); }
    }
    requireEvidence(valid(call), "forbidden");
    if (!saved && selected) saved = await issue(call, op);
    if (!saved) return;
    requireEvidence(matches(call, saved.original), "stale");
    const pinned = saved;
    let held = true;
    const sample = () => {
      const now = held && valid(call) && read(user, op, call.auth);
      if (now && same(now, pinned)) return now;
      held = false;
    };
    const current = () => sample()?.original;
    const hold: PressHold = {
      current, prior: pinned.prior,
      head() {
        const live = current()?.live;
        const run = live?.head.run;
        if (!live || !run) return;
        const actor = writer?.active(live.scope, run);
        if (actor && same(actor.member, live.head.members[0]) && same(actor.custody, live.custody)) return live.head;
      },
      release() { held = false; },
    };
    if (pinned.original.variant.kind === "stopTalk") stops.set(hold, observe => {
      if (writer?.current !== observe || hold.current !== current) return;
      const now = sample();
      if (now?.place && writer.current === observe && hold.current === current)
        return { original: now.original, place: now.place };
    });
    return hold;
  };
  return { threads, original, retained: (user: string, op: string) => read(user, op)?.original };
}
