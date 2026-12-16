// §5.delegation. A registered Talk records the actual dispatch once. Only
// point selectors and commitments cross an opening, never authority or text.
import type { Database } from "bun:sqlite";
import type { AssignmentLocator, AssignmentMember, DeliveryPacket, Ref, WorkRef } from "rp-harness/contract";
import type { App, CallAuth } from "../../app";
import { removing, unplaced } from "../../app/retained";
import type { ChildPlacement, ChildProof, Producer, SavedLaunch, SeatOwner, Sponsorship } from "../authority";
import { authenticated } from "../authority/owner";
import { nonblank } from "../evidence/journal";
import { digest, encode, same } from "../evidence/scope";
import { physical } from "./assignments";
import { fits, requireWork } from "./authority";
import type { WorkMount } from "./mount";

export type Dispatch = { invocation: string; slot: number; op: string; parent: number; task: number; conversation: number };
export type IssuedTask = Dispatch & { lead: Producer; runner: Producer; session: string; call: string };
export type WorkSelection = SeatOwner & Pick<Dispatch, "invocation" | "slot"> & { store: string; generationTask: number };
export type TaskSelection = {
  original: string; declaration: string; supervisor: string; agent: string; source: Ref;
  expires: number; inputDigest: string; plan: string; approval: string;
};
export interface WorkSeal {
  selection?(pin: ChildProof): TaskSelection;
  continuity(writer: string, store: string): string | undefined;
  seal(store: string, value: unknown): string | undefined;
}

function dispatch(pin: ChildProof): IssuedTask {
  const { invocation, op } = pin.approval.call;
  const { slot, parent, task, conversation } = pin.launch;
  const key = ({ checkpoint, submission, request: { store, run }, origin: { attempt } }: ChildProof["parent"]) =>
    ({ checkpoint, submission, store, run, attempt });
  return { invocation, op, slot, parent, task, conversation, lead: key(pin.parent), runner: key(pin.enrollment),
    session: pin.launch.session, call: pin.launch.call };
}

// A fresh issuer must bind both enrollments to the new holder. Compare
// everything else to the original, whose own writer is sealed separately.
function commitment(pin: ChildProof, selection?: TaskSelection) {
  const { parent, enrollment } = pin;
  const strip = (entry: typeof parent) => ({ ...entry, request: { ...entry.request, writer: undefined } });
  const approval = selection ? pin.approval.task?.settlement?.approval ?? digest(pin.approval) : pin.approval;
  return digest({ ...pin, approval, parent: strip(parent), enrollment: strip(enrollment) });
}

function placementProof(item: ChildPlacement) {
  return digest({ ...item, admission: { ...item.admission, writer: undefined } });
}

function reference({ id, rev, kind, space, digest, part }: Ref): Ref {
  return { id, rev, kind, space, digest, part };
}

// Store the locator once per generation. The previous task points to its
// own signed row. No grant, approval arguments or source data are serialized.
function placement(item: ChildPlacement, target: Ref) {
  const { admission: { locator, reporter, work }, proofs, previous, continued } = item;
  const { store, checkpoint, assignment, task, reporting, action, submission, conversation, input, generationTask } = locator;
  const selected: AssignmentLocator = { store, checkpoint, assignment, task, reporting, action, submission, conversation, input, generationTask };
  const { piece, attempt, parentPiece, run, job, session, talk } = work;
  const placed: WorkRef = { assignment, piece, attempt, parentPiece, run, job, session, talk, conversation: work.conversation };
  requireWork(same(selected, locator) && same(placed, work) && proofs.every(ref => same(reference(ref), ref)) &&
    target.digest === digest(item));
  return { locator: selected, reporter: reporter.conversation, work: placed, proofs: proofs.map(reference),
    prior: previous?.generationTask, proof: placementProof(item), target: reference(target),
    continuation: continued && { invocation: continued.call.invocation, op: continued.call.op } };
}

function savedProof({ task, member, issuer }: SavedLaunch, supervisor?: AssignmentMember) {
  return { task, proof: digest({ task, member, issuer }), supervisor: supervisor && digest(supervisor) };
}

type Start = { selection?: TaskSelection; dispatch: IssuedTask; proof: string; writer: string; receipt: string };
type Generation = ReturnType<typeof placement>;
type Row = { body: string; seal: string; withdrawn: number };

export function workJournal(app: App, source: WorkMount, signing: WorkSeal) {
  function open(db: Database, owner: SeatOwner & Pick<WorkSelection, "store" | "invocation" | "slot">) {
    const { user, store, session, chat, invocation, slot } = owner;
    const limits = source.limits();
    requireWork(db === app.db && !removing(db, user) && !unplaced(db, user) && !app.builds.barred &&
      !app.builds.stopping.aborted && Object.hasOwn(owner, "chat") && fits(owner, limits.inputBytes) && nonblank(invocation) &&
      Number.isSafeInteger(slot) && slot >= 0 && slot < limits.pieces);
    const seat = { user, session, chat };
    const file = physical(source, seat);
    requireWork(file && file.store === store);
    const cut = signing.continuity(file.writer, store);
    requireWork(cut && nonblank(cut));
    const key = [user, store, digest([invocation, slot])];
    // Installed launches are addressable by the authenticated thread.
    // Their logical sealing key still includes the invocation and slot.
    const address = (entry: string) => signing.selection && entry === "launch"
      ? [user, store, digest(["launch", session]), "launch." + key[2]] : [...key, entry];
    const account = source.inventory(user).scope;
    const seal = (entry: string, body: string) => {
      const signed = signing.seal(store, ["work.issuance", account, seat, cut, key, entry, body]);
      requireWork(signed && nonblank(signed) && fits(signed, limits.inputBytes));
      return signed;
    };
    const check = () => {
      const current = physical(source, seat);
      requireWork(current && current.writer === file.writer && current.store === store &&
        current.dev === file.dev && current.ino === file.ino && current.path === file.path &&
        same(account, source.inventory(user).scope) && signing.continuity(current.writer, store) === cut);
    };
    const get = (entry: string) => {
      const row = db.query<Row, (string | number)[]>(`SELECT
        CASE WHEN octet_length(body)<=? THEN body END AS body, CASE WHEN octet_length(seal)<=? THEN seal END AS seal,
        withdrawn IS NOT NULL AS withdrawn FROM work_issuance WHERE user=? AND store=? AND child=? AND entry=?`)
        .get(limits.inputBytes, limits.inputBytes, ...address(entry));
      if (row) requireWork(!row.withdrawn && row.body && row.seal && row.seal === seal(entry, row.body));
      return row;
    };
    const put = (entry: string, value: unknown, pin: ChildProof, path: string) => {
      requireWork(db.inTransaction && fits(value, limits.inputBytes) && pin.parent.request.writer === file.writer &&
        pin.enrollment.request.writer === file.writer && pin.parent.request.scope.principal === account.principal &&
        pin.launch.agent.parent === pin.parent.request.agent.id);
      const body = encode(value);
      const prior = get(entry);
      if (prior) {
        requireWork(body === prior.body, "conflict");
        return;
      }
      const row = db.run("INSERT INTO work_issuance VALUES(?,?,?,?,?,?,NULL)", [...address(entry), body, seal(entry, body)]);
      const insert = db.query("INSERT OR IGNORE INTO evidence_retention VALUES(?,?,?,?,?)");
      for (const [kind, item] of [["placement", ""], ["session", session], ["session", pin.launch.session], ["run", pin.launch.run]]) {
        insert.run(user, path, chat ?? "", kind, item);
      }
      db.run("INSERT OR IGNORE INTO evidence_peer VALUES(?,?,?)", [user, store, file.generation]);
      requireWork(db.run("DELETE FROM evidence_unplaced WHERE user=? AND source='work_issuance' AND record=?",
        [user, row.lastInsertRowid]).changes === 1);
    };
    const generation = (task: number) => {
      const row = get("task." + task);
      const item: Generation | undefined = row && JSON.parse(row.body);
      if (item) requireWork(item.locator.generationTask === task);
      return item;
    };
    const start = () => {
      const row = get("dispatch");
      requireWork(row);
      const value: Start = JSON.parse(row.body);
      requireWork(value.dispatch.invocation === invocation && value.dispatch.slot === slot);
      return value;
    };
    const verify = (pin: ChildProof) => {
      const prior = start();
      requireWork(prior.proof === commitment(pin, prior.selection) && same(prior.dispatch, dispatch(pin)) &&
        pin.parent.request.writer === file.writer && pin.enrollment.request.writer === file.writer &&
        pin.parent.request.scope.principal === account.principal && pin.launch.agent.parent === pin.parent.request.agent.id &&
        pin.parent.request.store === store &&
        pin.parent.request.root === session && pin.parent.request.scope.chat === chat);
    };
    const withdraw = () => {
      const prior = get("dispatch");
      requireWork(db.inTransaction && prior);
      requireWork(db.run(`UPDATE work_issuance SET withdrawn=? WHERE user=? AND store=? AND child=?
        AND entry='dispatch' AND withdrawn IS NULL AND seal=?`, [seal("withdraw", prior.seal), ...key, prior.seal]).changes === 1);
      check();
    };
    return { get, put, check, verify, start, withdraw, file, generation };
  }
  const at = (db: Database, pin: ChildProof) => {
    const { scope: { user, chat }, root: session, store } = pin.parent.request;
    const { invocation, slot } = dispatch(pin);
    return open(db, { user, chat, session, store, invocation, slot });
  };
  return {
    capture(db: Database, pin: ChildProof, receipt: string, path: string) {
      const journal = at(db, pin);
      requireWork(!pin.approval.task?.settlement);
      const selection = signing.selection?.(pin);
      journal.put("dispatch", { dispatch: dispatch(pin), proof: commitment(pin, selection), selection,
        writer: digest(journal.file.writer), receipt }, pin, path);
      journal.check();
    },
    place(db: Database, { pin, saved, placements }: Sponsorship, target: Ref, path: string, supervisor?: AssignmentMember) {
      const journal = at(db, pin);
      journal.verify(pin);
      journal.put("launch", savedProof(saved, supervisor), pin, path);
      for (const [i, item] of placements.entries()) {
        const key = "task." + item.admission.locator.generationTask;
        if (!i) journal.put(key, placement(item, target), pin, path);
        else requireWork(journal.generation(item.admission.locator.generationTask!)?.proof === placementProof(item));
      }
      journal.check();
    },
    active(db: Database, pin: ChildProof) {
      const { scope: { user }, store } = pin.parent.request;
      return !!db.query(`SELECT 1 FROM work_issuance WHERE user=? AND store=? AND child=? AND entry='dispatch'
        AND withdrawn IS NULL`).get(user, store, digest([pin.approval.call.invocation, pin.launch.slot]));
    },
    delivery(db: Database, pin: ChildProof, saved: SavedLaunch, items: readonly ChildPlacement[] | undefined,
      packet: DeliveryPacket | undefined, supervisor?: AssignmentMember, path?: string, duplicate = false) {
      const journal = at(db, pin);
      journal.verify(pin);
      const launch = journal.get("launch");
      const proof = { ...savedProof(saved, supervisor), ...(signing.selection && {
        invocation: pin.approval.call.invocation, slot: pin.launch.slot, run: pin.launch.run }) };
      if (launch) requireWork(launch.body === encode(proof));
      else {
        requireWork(!items);
        if (path) journal.put("launch", proof, pin, path);
      }
      for (const item of items ?? []) requireWork(
        journal.generation(item.admission.locator.generationTask!)?.proof === placementProof(item));
      if (packet) {
        const key = "event." + digest(packet.event.id);
        if (path) journal.put(key, digest(packet), pin, path);
        else {
          const prior = journal.get(key);
          if (prior) requireWork(prior.body === encode(digest(packet)));
          else requireWork(!duplicate);
        }
      }
      journal.check();
    },
    // Only locators leave this bounded range. select reopens the signed
    // dispatch and exact launch on the current file before either is used.
    candidates(auth: CallAuth, seat: SeatOwner & { store: string }, after: string) {
      const { user, session, store } = seat;
      requireWork(signing.selection && authenticated(app, auth) && auth.user === user);
      const { scan, documentBytes, inputBytes } = source.limits();
      const rows = app.db.query<{ body: string; entry: string }, [number, string, string, string, string, number]>(
        `SELECT CASE WHEN octet_length(body)<=? THEN body END AS body,entry FROM work_issuance
         WHERE user=? AND store=? AND child=? AND entry>? ORDER BY entry LIMIT ?`)
        .iterate(inputBytes, user, store, digest(["launch", session]), after, scan);
      const result: { key: WorkSelection; run: string; entry: string }[] = [];
      let bytes = documentBytes;
      for (const { body, entry } of rows) {
        if (!body || (bytes -= Buffer.byteLength(body)) < 0) return { result, more: true };
        const { invocation, slot, task, run }: Pick<Dispatch, "invocation" | "slot" | "task"> & { run: string } = JSON.parse(body);
        requireWork(entry === "launch." + digest([invocation, slot]));
        result.push({ key: { ...seat, invocation, slot, generationTask: task }, run, entry });
      }
      return { result, more: result.length === scan };
    },
    select(auth: CallAuth, key: WorkSelection) {
      requireWork(authenticated(app, auth) && auth.user === key.user &&
        Number.isSafeInteger(key.generationTask) && key.generationTask > 0);
      const journal = open(app.db, key);
      const initial = journal.start();
      const row = journal.get("launch");
      requireWork(row);
      const launch: ReturnType<typeof savedProof> = JSON.parse(row.body);
      const placements: Generation[] = [];
      const limits = source.limits();
      let task: number | undefined = key.generationTask;
      let scan = limits.scan, bytes = limits.documentBytes;
      while (task !== undefined && task !== launch.task) {
        requireWork(--scan >= 0);
        const item = journal.generation(task);
        requireWork(item && (scan -= item.proofs.length) >= 0 && (bytes -= Buffer.byteLength(encode(item))) >= 0 &&
          item.prior !== launch.task);
        placements.push(item);
        task = item.prior;
      }
      journal.check();
      return { dispatch: initial.dispatch, receipt: initial.receipt, writer: journal.file.writer, previous: initial.writer,
        selection: initial.selection, launch, placements };
    },
    async withdraw(auth: CallAuth, key: WorkSelection) {
      requireWork(authenticated(app, auth) && auth.user === key.user && fits(key, source.limits().inputBytes));
      const selected = structuredClone(key);
      await app.writes.run(db => {
        requireWork(authenticated(app, auth) && auth.user === selected.user);
        open(db, selected).withdraw();
      });
    },
  };
}

export type WorkJournal = ReturnType<typeof workJournal>;
