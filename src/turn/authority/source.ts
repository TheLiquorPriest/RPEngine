// §5.revisions. The page owns a credential, the inventory owns the writer,
// and only the turn and thread indices identify a destination on that writer.
import { createHmac, randomBytes } from "node:crypto";
import type { AuthorityUse, Ref, RunScope, TrustedRunScope } from "rp-harness/contract";
import type { App } from "../../app";
import type { CallAuth } from "../../app/routes";
import type { Store } from "../../store";
import { nonblank } from "../evidence/journal";
import { digest, encode, requireEvidence, same } from "../evidence/scope";
import { authenticated } from "./owner";
import type { Admission, AuthorityMount, AuthoritySource, Catalog, Original, ReadTarget, RunnerHold, RunnerRequest, SeatOwner } from "./types";

const installations = new WeakMap<App, AuthorityMount | null>();

export function bindAuthority(app: App, inputs: AuthorityMount) {
  requireEvidence(inputs && !installations.has(app), "conflict");
  installations.set(app, inputs);
}

export async function takeAuthority(app: App, store: Store) {
  const input = installations.get(app);
  installations.set(app, null);
  if (!input) return;
  try {
    const user = app.config.lumiverse.user;
    requireEvidence(nonblank(user) && input.inventory(user).barred && [
      input.store, input.seat, input.catalog, input.limits, input.registry, input.pending, input.recover, input.hold,
      input.work, input.open, input.close,
    ].every(method => typeof method === "function"), "unavailable");
    const part = "turn.authority";
    let key = await app.secrets.read(part);
    if (key === null) {
      key = randomBytes(32).toString("hex");
      await app.secrets.write(part, key);
    }
    requireEvidence(typeof key === "string" && /^[a-f0-9]{64}$/.test(key), "unavailable");
    return authoritySource(app, store, input, Buffer.from(key, "hex"), user);
  } catch (error) {
    await input.close();
    throw error;
  }
}

function readUse(scope: TrustedRunScope, target: ReadTarget): AuthorityUse {
  const { operation: kind, field } = target;
  const entry = kind === "talk-entry";
  const id = entry ? target.entry : kind === "talk-heads" ? scope.path.branch : target.id;
  const rev = entry ? target.rev : kind === "talk-heads" ? scope.path.epoch :
    target.kind === "run" && kind !== "run-heads" ? target.generation : scope.generation;
  requireEvidence(nonblank(id) && nonblank(rev), "forbidden");
  const parts = entry ? scope.session : target.parts;
  return { kind: target.depth, ...(field && { field }), target: { space: scope.path.space, kind, id, rev,
    digest: digest([kind, id, rev, field ?? null, parts ?? null]) } };
}

function command(scope: TrustedRunScope, { target, control, variant }: Original) {
  const space = scope.path.space;
  const intent = { space, kind: "command", id: control.op, rev: control.expectedRev, digest: digest([scope, control, variant]) };
  const commandDigest = digest({ scope: { ...scope, intent }, control, variant });
  const use: AuthorityUse = { kind: "command", action: variant.kind, op: control.op,
    target: { space, id: target.id, kind: target.kind, rev: target.rev, digest: digest(target) } };
  return { use, commandDigest, incarnation: control.sessionIncarnation };
}

function authoritySource(app: App, store: Store, input: AuthorityMount, key: Buffer, owner: string): AuthoritySource {
  const sign = (value: unknown) => createHmac("sha256", key).update(encode(value)).digest("hex");
  const cursorKey = Buffer.from(sign("cursor"), "hex");
  const thread = app.db.query<{ chat: string | null; opened: number }, [string, string]>(
    "SELECT chat, opened FROM talk WHERE user=? AND id=?");
  const placement = app.db.query<{ character: string; folder: string }, [string, string]>(
    "SELECT character, folder FROM tree_chat WHERE user=? AND chat=?");
  // The ledger indexes the Harness run recorded on the trace.
  // Verify the bounded set of pieces for (user,run) agrees on one owner.
  const turn = app.db.query<{ chat: string; session: string; created: number; turn: string; run: string },
    [string, string, number]>(`SELECT l.chat,l.session,l.created,p.turn,p.run FROM turn_ledger_piece p
      LEFT JOIN turn_ledger l ON l.user=p.user AND l.turn=p.turn
      WHERE p.user=? AND p.run=? ORDER BY p.agent LIMIT ?`);

  const job = app.db.query<{ id: string; chat: string; turn: string | null; started: number; session: string | null },
    [string, string, number]>(`SELECT id,chat,turn,started,
      CASE WHEN octet_length(value)<=?3 THEN CASE WHEN json_valid(value) THEN
        CASE WHEN json_extract(value,'$.id')=id AND json_extract(value,'$.scope.user')=user
          AND json_extract(value,'$.started')=started AND json_extract(value,'$.scope.chat') IS nullif(chat,'')
          AND json_extract(value,'$.scope.turn') IS turn AND json_type(value,'$.scope.session')='text'
          THEN json_extract(value,'$.scope.session') END END END AS session FROM job WHERE user=?1 AND id=?2`);
  const runs = app.db.query<{ chat: string; session: string; turn: string; run: string; received: number },
    [string, string, number]>(`SELECT chat,session,coalesce(held,turn) AS turn,trace_run AS run,received
      FROM turn_run INDEXED BY turn_run_turn WHERE user=? AND turn=? ORDER BY received LIMIT ?`);

  function inventory(user: string) {
    requireEvidence(user === owner && user === app.config.lumiverse.user, "forbidden");
    const view = structuredClone(input.inventory(user));
    const { scope } = view;
    requireEvidence(scope.host === "rpe" && scope.user === user && nonblank(scope.generation)
      && nonblank(scope.principal) && [scope.grant.space, scope.grant.id, scope.grant.rev,
        scope.grant.digest, scope.grant.kind].every(nonblank), "forbidden");
    return view;
  }

  function address(owner: SeatOwner) {
    const { user, chat, session } = owner;
    const id = input.store({ user, chat, session });
    const writer = input.seat({ user, chat, session })?.current();
    if (nonblank(id) && writer && Object.hasOwn(writer, "chat") && writer.user === owner.user
      && writer.chat === owner.chat && writer.session === owner.session && writer.store === id
      && nonblank(writer.writer) && writer.generation === inventory(owner.user).scope.generation) return writer;
  }

  function resolve(owner: SeatOwner, turn?: string, attempt?: string): Catalog {
    const { user, chat, session } = owner;
    const writer = address(owner);
    requireEvidence(writer && nonblank(session), "forbidden");
    if (writer.attempt !== undefined) {
      requireEvidence(nonblank(writer.attempt) && (!attempt || writer.attempt === attempt), "stale");
      attempt = writer.attempt;
    }
    const account = inventory(user).scope;
    const row = chat === undefined ? undefined : store.user(user).chat(chat);
    const placed = chat === undefined ? undefined : placement.get(user, chat);
    requireEvidence(chat === undefined || row && row.deleted === null && placed, "forbidden");
    const space = row ? sign(["chat", user, row.id, row.seed, row.created]) : account.grant.space;
    const branch = row?.id ?? space;
    const epoch = sign([space, placed ?? null, row?.sourceChat ?? null, row?.sourceMessage ?? null]);
    const path = { space, branch, epoch, ...(turn && { turn }), ...(attempt && { attempt }) };
    const grant = { space, kind: "owner", id: sign([account.principal, session, writer.store]), rev: account.generation,
      digest: sign([account, path, session, writer.store]) };
    const scope: TrustedRunScope = chat === undefined ? { ...account, chat, session, path, grant }
      : { ...account, chat, session, ...(turn && { turn }), path, grant };
    return { scope, root: session, store: writer.store };
  }

  function catalog(user: string, chat: string | undefined) {
    const session = input.catalog(user, chat);
    if (session && !thread.get(user, session)) return resolve({ user, chat, session });
  }

  function origin(auth: CallAuth, at: Catalog, opened: number, writer: string, signal: AbortSignal) {
    const { scope: { user, chat, session } } = at;
    requireEvidence(auth.credential, "forbidden");
    const credential = sign(["credential", auth.credential.hash]);
    return {
      ...structuredClone(at), writer,
      live() {
        if (signal.aborted || app.builds.stopping.aborted || app.builds.barred || !authenticated(app, auth)) return false;
        const view = inventory(user);
        return view.state === "ready" && !view.barred && same(thread.get(user, session), { chat: chat ?? null, opened })
          && same(at, resolve({ user, chat, session })) && address(at.scope)?.writer === writer;
      },
      seal: (value: unknown) => sign(["talk", credential, opened, writer, at, value]),
    };
  }

  return {
    async receipt(auth, key, action, signal) {
      if (!input.receipt || !authenticated(app, auth)) return false;
      const { session } = key, { user } = auth;
      const row = thread.get(user, session);
      if (!row || row.chat !== key.chat) return false;
      const at = resolve({ user, chat: row.chat ?? undefined, session });
      const writer = address(at.scope)?.writer;
      if (!writer) return false;
      const ticket = origin(auth, at, row.opened, writer, signal);
      return ticket.live() && await input.receipt(ticket, key, action, signal) && ticket.live();
    },
    cursorKey, catalog, inventory, limits: () => input.limits(), registry: () => input.registry(),
    writer: owner => address(owner)?.writer, store: owner => address(owner)?.store, seat: owner => input.seat(owner),
    pending: (...args) => input.pending(...args), recover: (...args) => input.recover(...args),
    work: current => input.work(current), open: () => input.open(),
    async close() { cursorKey.fill(0); key.fill(0); await input.close(); },
    async hold(locator, signal, auth, definition) {
      if (locator.kind === "recover" || locator.kind === "producer") return input.hold(locator, signal);
      const { user } = locator;
      requireEvidence(auth && authenticated(app, auth) && auth.credential, "forbidden");
      const credential = sign(["credential", auth.credential.hash]);
      const op = locator.kind === "page" ? locator.op : undefined;
      const press = op ? await input.original?.({ user, auth: structuredClone(auth), signal }, op) : undefined;
      const post = locator.kind === "post" ? locator : undefined;
      const target = locator.kind === "page" ? locator.target : undefined;
      let lead: string | undefined;
      let runner: RunnerHold | undefined;
      let request: RunnerRequest | undefined;
      let initial: string | undefined;
      let opened: number | undefined;
      let approved: readonly Ref[] = [];
      let closed = false;
      function current(): Admission | undefined {
        if (closed || signal.aborted || !auth || !authenticated(app, auth)) return;
        const original = press?.current();
        if (op !== undefined && (!original || original.control.op !== op || !same(original.target, target))) return;
        let selected: Catalog | undefined;
        let record: unknown;
        const saved = target?.run && job.get(user, target.run, input.limits().documentBytes);
        if (saved && target) {
          const chat = saved.chat || undefined;
          if (!nonblank(saved.session) || !Number.isSafeInteger(saved.started) || saved.turn !== (target.turn ?? null)
            || saved.chat !== (target.chat ?? "") || !chat && saved.turn !== null || target.session !== saved.session) return;
          record = saved;
          selected = resolve({ user, chat, session: saved.session }, saved.turn ?? undefined, original?.control.attempt);
        } else if (target?.kind === "talks") {
          selected = catalog(user, target.chat ?? undefined);
          record = selected?.scope.grant;
        } else if (target?.turn) {
          if (!target.run) return;
          const scan = app.config.workers.readSources;
          const pieces = turn.all(user, target.run, scan + 1);
          const indexed = pieces.length ? [] : runs.all(user, target.turn, scan + 1);
          requireEvidence(indexed.length <= scan, "unavailable");
          const matches = indexed.filter(item => item.run === target.run);
          const row = pieces[0] ?? (matches.length === 1 ? matches[0] : undefined);
          if (!row || !nonblank(row.chat) || row.turn !== target.turn || row.chat !== target.chat
            || row.run !== target.run || pieces.length > scan || !pieces.every(piece => same(piece, row))) return;
          record = row;
          selected = resolve({ user, chat: row.chat, session: row.session }, target.turn, original?.control.attempt);
        } else {
          const session = post?.session ?? target?.session;
          if (!session) return;
          const row = thread.get(user, session);
          if (!row || target && row.chat !== target.chat) return;
          record = row;
          selected = resolve({ user, chat: row.chat ?? undefined, session });
        }
        if (!selected || !record) return;
        const { scope } = selected;
        const writer = address(scope);
        if (!writer) return;
        const run = post?.run ?? target?.run;
        const principal = scope.principal;
        const root = { space: scope.path.space, kind: "page", id: scope.session, rev: scope.generation,
          digest: sign([credential, scope.grant, record, writer.writer, run ?? null]) };
        const common = { ...selected, recipient: principal, actor: principal, origin: { root }, run,
          basis: { scope: scope.path, reads: [], contracts: [], sources: [] },
          limits: input.limits(), registry: input.registry() };
        if (post && lead) {
          const agent = input.lead?.(structuredClone(scope), lead);
          const enrollment = runner?.current(app.db);
          if (!agent || agent.definition !== lead || !request || !enrollment || !same(enrollment.request, request)
            || !same(request.agent, agent) || !same(request.scope, scope) || request.writer !== writer.writer
            || request.store !== selected.store || request.root !== selected.root || !Object.hasOwn(enrollment.request.scope, "chat")) return;
          const aggregate = scope.chat === undefined ? catalog(user, undefined) : undefined;
          if (!aggregate && scope.chat === undefined) return;
          const digestOfSend = digest([scope.session, post.run, lead, post.message, null]);
          const use: AuthorityUse = { kind: "evidence", action: "record", target: {
            space: scope.path.space, id: scope.session, kind: "talk", rev: post.run, digest: digestOfSend } };
          const { origin, basis, submission } = enrollment;
          const checkpoint = sign([root, agent, use, enrollment]);
          return { ...common, use, origin, basis, enrollment, agent, actor: agent.id, recipient: agent.id, catalog: aggregate, checkpoint,
            producer: { store: selected.store, checkpoint, submission, attempt: origin.attempt, run: post.run } };
        }
        if (!target) return;
        const action = original ? command(scope, original) : "operation" in target ? { use: readUse(scope, target) } : undefined;
        if (action) return { ...common, ...action, checkpoint: sign([root, action]),
          threadRun: target.kind === "run" && !saved && !target.turn };
      }
      if (post) {
        const row = thread.get(user, post.session);
        if (!row || !definition) return;
        opened = row.opened;
        const at = resolve({ user, chat: row.chat ?? undefined, session: post.session });
        const { chat, session } = at.scope;
        const selection: RunScope = { user, chat, session };
        const writer = address(at.scope)?.writer;
        lead = await definition(selection);
        if (!writer || !at.scope.path.attempt || !authenticated(app, auth) || signal.aborted
          || !same(row, thread.get(user, session)) || !same(at, resolve({ user, chat, session }))
          || address(at.scope)?.writer !== writer) return;
        const agent = input.lead?.(structuredClone(at.scope), lead);
        if (!agent || agent.definition !== lead) return;
        request = structuredClone({ ...at, writer, run: post.run, agent,
          inputDigest: digest([session, post.run, lead, post.message, null]) });
        const pinned = request;
        const acquire = async () => input.enroll?.(structuredClone(pinned), signal);
        if (post.read && !input.submit) return;
        runner = input.submit ? await input.submit(origin(auth, at, row.opened, writer, signal),
          structuredClone(pinned), post.read, acquire) : await acquire();
        if (!runner) return;
        try {
          requireEvidence(!input.submit || runner.issue && runner.dispatchTalk && runner.finishTalk, "unavailable");
          requireEvidence(typeof runner.provenance === "function" && lead === await definition(selection), "stale");
          const checked = current();
          requireEvidence(checked && same(row, thread.get(user, session)), "forbidden");
          initial = digest(checked);
          if (runner.issue) {
            requireEvidence(checked.enrollment?.authorization, "forbidden");
            await runner.issue(checked.checkpoint, checked.enrollment.authorization);
            requireEvidence(same(checked, current()), "stale");
          }
          approved = structuredClone([checked.scope.grant, ...checked.catalog ? [checked.catalog.scope.grant] : []]);
        } catch (error) {
          runner.release();
          throw error;
        }
      }
      const provenance = runner?.provenance;
      function known(ref: Ref) {
        if (request) return !closed && !signal.aborted && !!auth && authenticated(app, auth)
          && approved.some(grant => same(grant, ref));
        const now = current();
        return !!now && (same(now.scope.grant, ref) || "root" in now.origin && same(now.origin.root, ref)
          || !!now.catalog && same(now.catalog.scope.grant, ref));
      }
      return {
        current: () => {
          const now = current();
          if (now && (!initial || initial === digest(now))) return now;
        },
        provenance(db, scope, origin) {
          if (closed || !runner || !provenance || runner.provenance !== provenance) return;
          const proof = provenance.call(runner, db, scope, origin);
          if (!closed && runner.provenance === provenance) return proof;
        },
        ...(runner?.dispatchTalk && { dispatchTalk: runner.dispatchTalk.bind(runner) }),
        ...(runner?.finishTalk && { finishTalk: runner.finishTalk.bind(runner) }),
        ...(runner?.prepareRead && { prepareRead: runner.prepareRead.bind(runner) }),
        approved: (db, call) => runner?.approved?.(db, call),
        unit: (db, op, index) => runner?.unit?.(db, op, index),
        delivery: db => !!request && !!runner?.delivery?.(db) && authenticated(app, auth)
          && same(request.scope, resolve(request.scope).scope) && address(request.scope)?.writer === request.writer
          && same(thread.get(user, request.scope.session), { chat: request.scope.chat ?? null, opened }),
        destination: (db, intent) => runner?.destination?.(db, intent),
        visible: (_, s, to, ref) => s.user === user && (request?.agent.id ?? s.principal) === to && (known(ref) || runner?.visible(app.db, s, to, ref) === true),
        external: (_, ref) => known(ref) ? "current" : runner?.external(app.db, ref) ?? "unknown",
        attest: () => false, observed: () => false, intake() { requireEvidence(false, "forbidden"); },
        release() { closed = true; runner?.release(); press?.release(); },
      };
    },
  };
}
