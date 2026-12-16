// §5.delegation, §5.resiliency. Read only the Pi owner's bounded pages. The
// signed harness cursor contains shared offsets, so encrypt it before disclosure.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type {
  PieceSummary, ResultTarget, WorkAction, WorkPage, WorkRow, WorkSection,
} from "rp-harness/contract";
import type { WorkItem, WorkView } from "../../shared/api/work";
import { current, digest, fits, requireWork, WorkError, type WorkHost, type WorkBinding, type WorkDisclosure } from "./authority";
import { validSequence } from "../evidence/scope";
import { ownerPage, ownerScope } from "../authority/owner";
import type { WorkAccess } from "../work-routes";
import type { Turns } from "../lane";
import { afterEvent } from "./intake";

export type WorkQuery =
  | { action: "list"; revision?: string }
  | { action: "read"; assignment: string; revision?: string }
  | { action: "events" | "check"; assignment: string; after?: string }
  | { action: "details"; section: WorkSection };

export interface WorkRange {
  assignment: string;
  piece: string;
  attempt: string;
  revision: string;
  from: number;
  to: number;
}

function seal(key: Uint8Array, associated: string, text: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(associated));
  const data = Buffer.from(text);
  const padded = Buffer.alloc(Math.ceil((data.length + 4) / 256) * 256);
  padded.writeUInt32BE(data.length);
  data.copy(padded, 4);
  return Buffer.concat([iv, cipher.update(padded), cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

function open(key: Uint8Array, associated: string, cursor?: string) {
  if (cursor === undefined) return;
  try {
    const data = Buffer.from(cursor, "base64url");
    requireWork(data.toString("base64url") === cursor);
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(associated));
    cipher.setAuthTag(data.subarray(-16));
    const plain = Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
    return plain.subarray(4, 4 + plain.readUInt32BE()).toString();
  } catch { throw new WorkError("stale"); }
}

function outcome(value: ResultTarget) {
  return { revision: value.result.rev, attempt: value.work.attempt, provisional: value.provisional };
}

function piece(value: PieceSummary): WorkItem {
  return { id: value.id, revision: value.rev, slot: value.slot, state: value.state,
    attempt: value.current?.attempt, generation: value.current?.generation, submission: value.current?.submission,
    freshness: value.freshness, at: value.changed, result: value.result && outcome(value.result),
    partial: value.latestPartial && outcome(value.latestPartial) };
}

function detail(value: WorkRow[keyof WorkRow]): WorkItem {
  if ("slot" in value) return piece(value);
  if ("selector" in value) return { id: value.id, revision: value.rev, state: value.state, interrupt: value.interrupt };
  if ("mode" in value) return { id: value.id, revision: value.rev, state: value.mode, nextDue: value.nextDue };
  if ("provisional" in value) return { id: value.result.id, result: outcome(value) };
  if ("attempt" in value) return { id: value.attempt, piece: value.piece, submission: value.submission?.submission,
    generation: value.submission?.generation };
  return { id: value.id, revision: value.rev, at: "since" in value ? value.since : undefined };
}

export class WorkReads {
  constructor(private host: WorkHost, private binding: WorkBinding) {}

  private request(action: WorkAction, query: unknown, signal: AbortSignal, cursor?: string, limit?: number) {
    requireWork(!signal.aborted, "cancelled");
    const { host, binding } = this;
    const b = current(host, binding, action);
    requireWork(fits([query, cursor], b.inputBytes), "overloaded");
    requireWork(limit === undefined || Number.isSafeInteger(limit) && limit > 0, "invalid");
    const stamp = digest([binding, query]);
    return {
      cap: b, stamp,
      request: { signal: signal === host.lost ? signal : AbortSignal.any([signal, host.lost]),
        bytes: b.bytes, scan: b.scan, limit: Math.min(limit ?? b.rows, b.rows, b.scan),
        cursor: open(host.cursorKey, stamp, cursor) },
    };
  }

  async page(query: WorkQuery, signal: AbortSignal, cursor?: string, limit?: number): Promise<WorkView> {
    const { host, binding } = this;
    const api = host.harness.work;
    const { scope } = binding;
    const { action } = query;
    const { request, stamp, cap } = this.request(action, query, signal, cursor, limit);
    const project = <T extends WorkDisclosure>(page: WorkPage<T>, map: (value: T) => WorkItem | null, state?: string): WorkView => {
      requireWork(!signal.aborted, "cancelled");
      const b = current(host, binding, action);
      requireWork(!page.unavailable, page.unavailable === "stale" ? "stale" : "unavailable");
      requireWork(page.sourceStore === binding.store && page.generation === scope.generation &&
        digest(page.scope) === digest(scope.path) && page.epoch === scope.path.epoch, "stale");
      requireWork(cap.scan <= b.scan && page.items.length <= Math.min(request.limit, b.rows) &&
        fits(page, Math.min(request.bytes, b.bytes)), "overloaded");
      const out = { revision: page.asOf, state, incomplete: page.gaps.length > 0,
        items: page.items.filter(item => host.visible(host.db, action, item) === true).map(map).filter(item => item !== null),
        next: page.more ? seal(host.cursorKey, stamp, page.next) : undefined };
      requireWork(fits(out, b.bytes) && (!out.next || fits([query, out.next], b.inputBytes)), "overloaded");
      return out;
    };
    switch (query.action) {
      case "list": {
        const page = await api.list(scope, { ...request, session: binding.session, owner: scope.principal, at: query.revision });
        return project(page, a => ({ id: a.assignment, revision: a.rev, state: a.status }));
      }
      case "read": {
        const snap = await api.read(scope, query.assignment, query.revision, request);
        requireWork("assignment" in snap, snap.unavailable === "stale" ? "stale" : "unavailable");
        requireWork(snap.assignment === query.assignment && snap.rev === snap.asOf &&
          (!query.revision || query.revision === snap.rev) && host.visible(host.db, "read", {
            assignment: snap.assignment, origin: snap.origin, rev: snap.rev, status: snap.status,
          }) === true, "stale");
        return project(snap, piece, snap.status);
      }
      case "details": {
        const page = await api.details(scope, query.section, request);
        requireWork(page.asOf === query.section.rev, "stale");
        return project(page, detail);
      }
      case "events":
      case "check": {
        const after = query.after === undefined ? "0" : afterEvent(host, binding, query.assignment, query.after);
        const page = await api[query.action](scope, query.assignment, after, request);
        return project(page, e => {
          requireWork(e.work.assignment === query.assignment && e.sourceStore === binding.store &&
            e.generation === scope.generation && digest(e.scope) === digest(scope.path), "stale");
          // The public summary omits the audience. Resolve it independently
          // before showing even the existence of a delivery or transition.
          const event = host.producer(host.db, e.id)?.event;
          if (!event || !fits(event, cap.inputBytes) || event.audience.length > cap.scan ||
              !event.audience.includes(binding.reader) || !host.visible(host.db, action, event)) return null;
          requireWork(digest({ ...e, audience: undefined, detail: undefined }) ===
            digest({ ...event, audience: undefined }), "stale");
          return { id: e.id, revision: e.rev, state: e.kind, piece: e.work.piece, attempt: e.work.attempt, at: e.at };
        });
      }
    }
  }

  async result(query: WorkRange, signal: AbortSignal, cursor?: string) {
    const { host, binding } = this;
    const { scope } = binding;
    const { assignment, piece, attempt, revision, from, to } = query;
    const { request, cap } = this.request("result", query, signal, cursor);
    requireWork(Number.isSafeInteger(from) && from >= 0 && Number.isSafeInteger(to) && to >= from, "invalid");
    const lookup = () => host.result(host.db, assignment, piece, attempt, revision);
    const target = structuredClone(lookup());
    requireWork(target && target.work.assignment === assignment && target.work.piece === piece &&
      target.work.attempt === attempt && target.result.rev === revision &&
      target.result.space === scope.path.space && host.visible(host.db, "result", target) === true);
    const result = await host.harness.work.result(scope, { work: target.work, result: target.result },
      { from, to, cursor: request.cursor, bytes: cap.bytes, scan: cap.scan, signal: request.signal });
    requireWork(!signal.aborted, "cancelled");
    const b = current(host, binding, "result");
    requireWork(cap.scan <= b.scan && fits(result, Math.min(cap.bytes, b.bytes)), "overloaded");
    requireWork(!result.unavailable && digest(target) === digest(lookup()) && result.generation === scope.generation &&
      result.epoch === scope.path.epoch && digest(result.scope) === digest(scope.path) &&
      digest(result.work) === digest(target.work) && digest(result.result) === digest(target.result) &&
      result.provisional === target.provisional && result.revision === revision && result.from === from &&
      result.to >= from && result.to <= to && host.visible(host.db, "result", target) === true, "stale");
    const next = result.next;
    requireWork(next === undefined || (next === result.to && next > from && result.cursor), "stale");
    const out = { revision, from, to: result.to, text: result.text, provisional: result.provisional,
      missing: result.missing.map(({ from, to }) => ({ from, to })), next,
      cursor: next === undefined ? undefined : seal(host.cursorKey, digest([binding, { ...query, from: next }]), result.cursor) };
    requireWork(fits(out, b.bytes) && (!out.cursor || fits([{ ...query, from: next }, out.cursor], b.inputBytes)), "overloaded");
    return out;
  }
}

// The owner API checks the local grant in Harness. Resolve the session from
// the application's own records before handing it any client-supplied ids.
export function ownerWork(turns: Turns): WorkAccess {
  const { app } = turns;
  const key = randomBytes(32);
  return {
    inputBytes: () => app.config.server.bodyBytes,
    async run(auth, address, _request, signal, use) {
      const { user } = auth;
      const { session, chat } = address;
      const { boardReadBytes: bytes, boardReadRows: scan } = app.config.live;
      const api = turns.harness.work;
      ownerPage(app, auth, user, signal);
      requireWork(api, "unavailable");
      const resolve = () => {
        ownerPage(app, auth, user, signal);
        if (chat !== undefined) requireWork(turns.store.user(user).chat(chat)?.deleted === null);
        const talk = turns.talks.scopeOf(user, session);
        if (talk) {
          requireWork(talk.chat === chat);
          return ownerScope(talk);
        }
        const row = app.db.query<{ turn: string | null }, (string | number)[]>(`
          SELECT turn FROM turn_run WHERE user=? AND chat=? AND session=?
          ORDER BY received DESC,rowid DESC LIMIT 1`).get(user, chat ?? "", session)
          ?? app.db.query<{ turn: string | null }, (string | number)[]>(`
            SELECT turn FROM job WHERE user=? AND chat=? AND octet_length(value)<=?
            AND json_valid(value) AND json_extract(value,'$.scope.session')=? LIMIT 1`)
            .get(user, chat ?? "", bytes, session);
        requireWork(row);
        return ownerScope({ user, session, chat, turn: row.turn ?? undefined });
      };
      const scope = resolve();
      requireWork(scope.path.space === address.space && scope.principal === address.owner);
      const validate = () => requireWork(digest(scope) === digest(resolve()), "stale");
      const budget = { bytes, scan, signal, limit: scan };
      const snapshot = async (id: string) => {
        const snap = await api.read(scope, id, undefined, budget);
        validate();
        requireWork("assignment" in snap && snap.assignment === id && snap.generation === scope.generation
          && digest(snap.scope) === digest(scope.path) && fits(snap, bytes), "stale");
        return snap;
      };
      const result = await use({
        matches: (who, at) => user === who && digest(address) === digest(at),
        reads: {
          async page(q, stop, cursor, limit) {
            const stamp = digest([scope, q]);
            const request = { ...budget, signal: stop, limit: Math.min(limit ?? scan, scan), cursor: open(key, stamp, cursor) };
            function show<T>(page: WorkPage<T>, map: (value: T) => WorkItem, state?: string) {
              requireWork(!page.unavailable && page.generation === scope.generation && digest(page.scope) === digest(scope.path)
                && page.epoch === scope.path.epoch && page.items.length <= request.limit && fits(page, bytes), "stale");
              return { revision: page.asOf, state, items: page.items.map(map), incomplete: !!page.gaps.length,
                next: page.more ? seal(key, stamp, page.next) : undefined };
            }
            switch (q.action) {
              case "list": return show(await api.list(scope, { ...request, session, owner: scope.principal, at: q.revision }),
                a => ({ id: a.assignment, revision: a.rev, state: a.status }));
              case "read": {
                const snap = await api.read(scope, q.assignment, q.revision, request);
                requireWork("assignment" in snap && snap.assignment === q.assignment && (!q.revision || q.revision === snap.rev), "stale");
                return show(snap, piece, snap.status);
              }
              case "details": return show(await api.details(scope, q.section, request), detail);
              case "check": case "events":
                requireWork(validSequence(q.after ?? "0"), "invalid");
                return show(await api[q.action](scope, q.assignment, (q.after ?? "0") as `${bigint}`, request), e => ({
                  id: e.id, revision: e.rev, state: e.kind, piece: e.work.piece, attempt: e.work.attempt, at: e.at,
                }));
            }
          },
          async result(q, stop, cursor) {
            const snap = await snapshot(q.assignment);
            const item = snap.items.find(i => i.id === q.piece);
            const target = [item?.result, item?.latestPartial].find(t => t?.work.attempt === q.attempt && t.result.rev === q.revision);
            requireWork(target && target.work.piece === q.piece && target.work.assignment === q.assignment && q.from <= q.to, "stale");
            const r = await api.result(scope, target, { ...budget, signal: stop, from: q.from, to: q.to,
              cursor: open(key, digest([scope, q]), cursor) });
            requireWork(!r.unavailable && r.generation === scope.generation && digest(r.scope) === digest(scope.path)
              && digest(r.work) === digest(target.work) && digest(r.result) === digest(target.result)
              && r.from === q.from && r.to <= q.to && fits(r, bytes), "stale");
            return { revision: r.revision, from: r.from, to: r.to, text: r.text, provisional: r.provisional,
              missing: r.missing.map(({ from, to }) => ({ from, to })), next: r.next,
              cursor: r.cursor && r.next !== undefined ? seal(key, digest([scope, { ...q, from: r.next }]), r.cursor) : undefined };
          },
        },
        async command(assignment, press) {
          const snap = await snapshot(assignment);
          const { op, generation, piece, attempt, submission, revision: expectedRev } = press;
          const item = piece && snap.items.find(i => i.id === piece);
          requireWork(snap.rev === expectedRev && (!piece || item) && !press.recipient && !press.recipientGeneration, "stale");
          requireWork(submission ? item && attempt && digest(item.current) === digest({ piece, attempt, submission, generation })
            : !attempt && generation === scope.generation, "stale");
          const command = { op, expectedRev, generation, assignment };
          if (press.action === "cancel") {
            const reply = await api.cancel(scope, piece && attempt && submission
              ? { ...command, target: "submission", piece, submission, attempt }
              : piece ? { ...command, target: "piece", piece } : { ...command, target: "assignment" });
            return { op, assignment, state: reply.receipt.state,
              survivors: reply.ok ? reply.survivors.map(({ assignment, piece, attempt }) => ({ assignment, piece, attempt })) : undefined };
          }
          if (press.action === "join" && !submission) {
            const reply = await api.join(scope, command, piece ? { kind: "one", pieces: [piece] } : { kind: "all" });
            return { op, assignment, state: reply.receipt.state, join: reply.ok ? reply.join.id : undefined };
          }
          // No signed transfer, message, answer, resumption cut or new
          // basis can be inferred from a bare WorkPress.
          return { op, assignment, state: "refused" };
        },
      }, signal);
      validate();
      requireWork(fits(result, bytes), "overloaded");
      return result;
    },
  };
}
