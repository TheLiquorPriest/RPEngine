// §5.revisions. The page owns a credential, the inventory owns the writer,
// and only the turn and thread indices identify a destination on that writer.
import { createHmac, randomBytes } from "node:crypto";
import type { AuthorityUse, Ref, RunScope, TrustedRunScope } from "rp-harness/contract";
import type { App } from "../../app";
import type { CallAuth } from "../../app/routes";
import type { Store } from "../../store";
import { nonblank } from "../evidence/journal";
import { digest, encode, requireEvidence, same } from "../evidence/scope";
import { origins } from "../panes/selection";
import { retainedAddress } from "../retention";
import { waitingApproval } from "../steer";
import { historyHold, historyPass } from "./history";
import { jobOwner } from "./job-owner";
import { observation, steering } from "./live";
import { authenticated } from "./owner";
import { stopReader } from "./thread-commands";
import type { Admission, AuthorityMount, AuthoritySource, Catalog, Held, JobObserver, ObserveTalk, Original, ReadTarget, RunnerHold, RunnerRequest, SeatOwner, Writer } from "./types";

type Turn = Extract<Parameters<AuthorityMount["hold"]>[0], { kind: "turn" }>;
type TurnHold = (lookup: Turn, signal: AbortSignal) => Promise<{
  held: Held;
  sampleWriter: Writer["current"];
  observe(db: App["db"]): { facts: Admission; writer: NonNullable<ReturnType<Writer["current"]>> } | undefined;
} | undefined>;
type Installation = { input: AuthorityMount; turnHold?: TurnHold };
const installations = new WeakMap<App, Installation | null>();

export function bindAuthority(app: App, input: AuthorityMount, turnHold?: TurnHold) {
  requireEvidence(input && !installations.has(app), "conflict");
  installations.set(app, { input, turnHold });
}

export async function takeAuthority(app: App, store: Store) {
  const installation = installations.get(app);
  installations.set(app, null);
  if (!installation) return;
  const { input, turnHold } = installation;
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
    return authoritySource(app, store, input, Buffer.from(key, "hex"), user, turnHold);
  } catch (error) {
    await input.close();
    throw error;
  }
}

function readUse(scope: TrustedRunScope, target: ReadTarget): AuthorityUse {
  const { operation: kind, field } = target;
  const entry = kind === "talk-entry";
  const id = entry ? target.entry : kind === "talk-heads" || kind === "waits" ? scope.path.branch : target.id;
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

function authoritySource(app: App, store: Store, input: AuthorityMount, key: Buffer, owner: string, turnHold?: TurnHold): AuthoritySource {
  const sign = (value: unknown) => createHmac("sha256", key).update(encode(value)).digest("hex");
  const cursorKey = Buffer.from(sign("cursor"), "hex");
  let sourceClosed = false;
  const tasks = input.installTasks?.(input, cursorKey, (auth, scope, store, signal) => {
    const { user, chat, session } = scope;
    if (!chat || user !== owner || !authenticated(app, auth)) return;
    const row = thread.get(user, session);
    const seat = input.seat({ user, chat, session });
    const current = seat?.current();
    if (!row || row.chat !== chat || !seat || !current || current.store !== store) return;
    const page = origin(auth, { scope, store, root: session }, row.opened, current.writer, signal, seat);
    if (page.live()) return { scope: page.scope, live: page.live, writer: page.writer };
  });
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
    // The installed reader already returns a fresh scope and grant.
    const view = turnHold ? input.inventory(user) : structuredClone(input.inventory(user));
    const { scope } = view;
    requireEvidence(scope.host === "rpe" && scope.user === user && nonblank(scope.generation)
      && nonblank(scope.principal) && [scope.grant.space, scope.grant.id, scope.grant.rev,
        scope.grant.digest, scope.grant.kind].every(nonblank), "forbidden");
    return view;
  }

  const installed = retainedAddress(app.db, input);
  function address(owner: SeatOwner) {
    const { user, chat, session } = owner;
    const sample = installed?.address({ user, chat, session });
    const id = installed ? sample?.store : input.store({ user, chat, session });
    const writer = installed ? sample?.writer : input.seat({ user, chat, session })?.current();
    if (nonblank(id) && writer && Object.hasOwn(writer, "chat") && writer.user === owner.user
      && writer.chat === owner.chat && writer.session === owner.session && writer.store === id
      && nonblank(writer.writer) && writer.generation === inventory(owner.user).scope.generation) return writer;
  }

  function location(owner: SeatOwner) {
    const { user, chat } = owner;
    const row = chat === undefined ? undefined : store.user(user).chat(chat);
    const placed = chat === undefined ? undefined : placement.get(user, chat);
    requireEvidence(chat === undefined || row && row.deleted === null && placed, "forbidden");
    return { row: row && { id: row.id, seed: row.seed, created: row.created,
      sourceChat: row.sourceChat, sourceMessage: row.sourceMessage }, placed };
  }

  function resolve(owner: SeatOwner, turn?: string, writer = address(owner), account = inventory(owner.user).scope,
    { row, placed } = location(owner)): Catalog {
    const { user, chat, session } = owner;
    requireEvidence(writer && nonblank(session), "forbidden");
    const attempt = writer.attempt;
    requireEvidence(attempt === undefined || nonblank(attempt), "stale");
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

  // Pair the path and writer from one physical sample. A chatless
  // thread and its catalog always require separate samples.
  function locate(owner: SeatOwner) {
    const held = address(owner);
    requireEvidence(held, "forbidden");
    return { at: resolve(owner, undefined, held), writer: held.writer };
  }

  function catalogSeat(user: string, chat: string | undefined) {
    const session = input.catalog(user, chat);
    if (session && !thread.get(user, session)) return locate({ user, chat, session });
  }

  function catalog(user: string, chat: string | undefined) {
    return catalogSeat(user, chat)?.at;
  }

  function selectedWriter(seat: Writer, { scope, store }: Catalog, writer: string) {
    const held = seat.current();
    if (scope.chat && held && held.user === scope.user && held.chat === scope.chat && held.session === scope.session
      && held.store === store && held.writer === writer && held.generation === scope.generation
      && held.attempt === scope.path.attempt) return held;
  }

  function origin(auth: CallAuth, at: Catalog, opened: number, writer: string, signal: AbortSignal, seat?: Writer) {
    const { scope: { user, chat, session } } = at;
    requireEvidence(auth.credential, "forbidden");
    const credential = sign(["credential", auth.credential.hash]);
    const root = chat === undefined ? catalogSeat(user, undefined) : undefined;
    const aggregate = root?.at;
    requireEvidence(chat !== undefined || aggregate && aggregate.store !== at.store, "forbidden");
    return {
      ...structuredClone(at), writer, catalog: aggregate,
      live(placing?: string | { op: string; prior?: string }) {
        // Receipts and unstored posts lose their signal at the admission
        // barrier. Only the stored post keeps its signal until withdrawal.
        if (signal.aborted || app.builds.writerBarred || !authenticated(app, auth)) return false;
        const view = inventory(user);
        if (typeof placing === "string") {
          // Only the Task's own synchronous retention step can see one
          // outstanding marker on this writer.
          if (!tasks || !seat || !app.db.inTransaction || view.state !== "unresolved" ||
            !["event_inbox", "delivery"].includes(placing)) return false;
          const rows = app.db.query<{ source: string }, [string]>(
            "SELECT source FROM evidence_unplaced WHERE user=? LIMIT 2").all(user);
          if (rows.length !== 1 || rows[0]?.source !== placing) return false;
        } else if (view.state !== "ready") {
          if (!placing || view.state !== "unresolved" || !app.db.inTransaction) return false;
          const pending = app.db.query<{ source: string; record: number }, [string]>(
            "SELECT source,record FROM evidence_unplaced WHERE user=? LIMIT 2").all(user);
          if (pending.length !== 1) return false;
          const [{ source, record }] = pending;
          const owner = digest([digest([at.scope.host, user, chat ?? null, at.scope.path.space]), at.scope.principal]);
          const row = source === "effect_intent" ? app.db.query<{ op: string }, [number, string, string]>(
            "SELECT op FROM effect_intent WHERE id=? AND user=? AND owner=? AND idx=0").get(record, user, owner)
            : source === "effect_receipt" ? app.db.query<{ op: string }, [number, string, string]>(
              "SELECT i.op FROM effect_receipt r JOIN effect_intent i ON i.id=r.intent AND i.user=r.user WHERE r.seq=? AND i.user=? AND i.owner=? AND i.idx=0"
            ).get(record, user, owner) : undefined;
          if (!row || row.op !== placing.op && !(source === "effect_receipt" && row.op === placing.prior)) return false;
        }
        if (view.barred || !same(thread.get(user, session), { chat: chat ?? null, opened })) return false;
        if (seat) {
          const held = selectedWriter(seat, at, writer);
          return !!held && same(at, resolve({ user, chat, session }, undefined, held, view.scope));
        }
        const now = locate({ user, chat, session });
        return now.writer === writer && same(now.at, at) && (!root || same(root, catalogSeat(user, undefined)));
      },
      seal: (value: unknown) => sign(["talk", credential, opened, writer, at, value]),
      verifyClosedCorrection(previous: string, run: string, original: string, binding: string, seal: string) {
        return previous !== writer && seal === sign(["talk", credential, opened, previous, at, [run, original, "closed", binding]]);
      },
    };
  }

  const live = input.live;
  const other = input.original;
  const reserve = input.reserveJob;
  const threads = input.threads;
  const registration = input.jobRegistration;
  const available = () => {
    const view = inventory(owner);
    return registration === input.jobRegistration && threads === input.threads && live === input.live && other === input.original
      && reserve === input.reserveJob && !app.builds.barred && !app.builds.stopping.aborted
      && !view.barred && view.state === "ready";
  };
  const jobs = live && reserve && jobOwner(app, store, input, reserve, catalog, resolve, available, sign);
  const issue: AuthorityMount["original"] = jobs ? async (call, op) => {
    const action = call.selection?.action;
    const approval = action?.kind === "approval" && "job" in action;
    const job = jobs.owns(op);
    const thread = threads?.owns?.(call.user, op);
    if (job && thread || thread && approval || job && (call.close || action && !approval)) return "ambiguous";
    if (job || approval) return jobs.original(call, op);
    if (registration && !call.close && (action ? action.kind !== "stopTalk" : !thread)) return;
    return other?.call(input, call, op);
  } : other;
  input.leadIssuer?.connect?.(value => sign(["lead", owner, value]), ({ user, chat, session, turn }) =>
    user === owner && available() ? resolve({ user, chat, session }, turn) : undefined);
  function currentThread(session: string) {
    const row = thread.get(owner, session);
    if (!row || !available()) return;
    const chat = row.chat ?? undefined;
    const { at, writer } = locate({ user: owner, chat, session });
    if (!at.scope.path.attempt) return;
    const proof = { scope: at.scope, store: at.store, writer, opened: row.opened };
    if (chat !== undefined) return proof;
    const root = catalogSeat(owner, undefined);
    if (root && root.at.store !== at.store && root.at.root !== session)
      return { ...proof, catalog: { ...root.at, writer: root.writer } };
  }
  let watching: ObserveTalk | undefined;
  let activeTalks: AuthoritySource["activeTalks"];
  threads?.connect({ current: currentThread, jobPress: jobs?.owns, seal: value => sign(["thread-command", owner, value]),
    active: (scope, run) => watching?.(scope, run) });
  const jobCut = app.db.query<{ value: string; state: string }, [string, string, number]>(
    "SELECT value,state FROM job WHERE user=? AND id=? AND octet_length(value)<=? AND json_valid(value) AND json_extract(value,'$.state')=state");
  // A Job may establish a catalog before there is a first Talk. Only a
  // complete, current set of committed Job placements proves that case.
  function emptyTalks(scope: TrustedRunScope, opening = false) {
    if (!installed || !registration || !available()) return;
    const { user, chat, generation } = scope;
    const members = installed.jobsOnly(scope);
    if (!members?.length) return;
    const limits = input.limits();
    const { boardReadBytes, boardReadRows } = app.config.live;
    const pinned = (store: string, kind: "session" | "job", item: string) => app.db.query(
      `SELECT 1 FROM evidence_retention WHERE user=? AND origin=? AND kind=? AND item=? AND destination=?
        AND EXISTS(SELECT 1 FROM evidence_peer WHERE user=? AND store=? AND generation=?)`
    ).get(user, chat ?? "", kind, item, store, user, store, generation);
    const current = (placed?: string) => {
      const held = () => installed.jobsOnly(scope, opening ? members : undefined) === members;
      if (!available() || !held() ||
        members.length > Math.min(limits.scan, boardReadRows)) return false;
      const aggregate = catalogSeat(user, chat);
      if (!aggregate || !same(aggregate.at.scope, scope) || !pinned(aggregate.at.store, "session", scope.session)) return false;
      if (chat !== undefined && !app.db.query(`SELECT 1 FROM tree_chat t JOIN chat c ON c.user=t.user AND c.id=t.chat
        WHERE t.user=? AND t.chat=? AND t.deleted IS NULL AND c.deleted IS NULL
          AND c.source_chat IS NULL AND c.source_message IS NULL`).get(user, chat)) return false;
      let left = Math.min(limits.bytes, boardReadBytes);
      for (const { session, job: id } of members) {
        const { at, writer } = locate({ user, chat, session });
        const cut = jobCut.get(user, id, Math.min(left, limits.documentBytes));
        if (!cut || writer !== aggregate.writer || (at.store === aggregate.at.store) !== (chat !== undefined)
          || !pinned(at.store, "session", session) || !pinned(at.store, "job", id)
          || !registration.verify(at.scope, JSON.parse(cut.value))) return false;
        left -= Buffer.byteLength(cut.value);
      }
      const talks = app.db.query<{ id: string }, [string, string | null]>(
        "SELECT id FROM talk INDEXED BY talk_by_opening WHERE user=? AND chat IS ? LIMIT 2").all(user, chat ?? null);
      return (opening && placed ? talks.length === 1 && talks[0]?.id === placed : !talks.length) && available() && held();
    };
    requireEvidence(current(), "unavailable");
    return current;
  }
  const source: AuthoritySource = {
    emptyTalks,
    get leadIssuer() { return input.leadIssuer; },
    ...(threads && {
      firstCatalog(auth: CallAuth) {
        return !!registration && auth.user === owner && installed?.pristine(owner) === true
          && threads.issued?.(auth) === true && available();
      },
      activeTalks: (scope: TrustedRunScope) => available() ? activeTalks?.(scope) : undefined,
      observeTalk(read: ObserveTalk, stop: AbortSignal, count: (scope: TrustedRunScope) => number, jobBoard: JobObserver) {
        requireEvidence(!watching, "conflict");
        watching = read;
        const attached = live?.observeTalk?.(read, stop, jobs && jobBoard);
        if (attached) activeTalks = scope => {
          const held = count(scope);
          if (!stop.aborted && (!input.leadIssuer || input.leadIssuer.play?.idle()) && held === attached(scope)) return held;
        };
      },
      openThread: async (auth: CallAuth, chat: string | null, signal: AbortSignal) => {
        const valid = () => available() && !signal.aborted && authenticated(app, auth);
        requireEvidence(valid(), "forbidden");
        const root = chat && registration && installed && catalog(owner, chat);
        const empty = root && emptyTalks(root.scope, true);
        const first = empty ? { page: () => valid() && threads.issued?.(auth) === true, members: empty } : undefined;
        const made = await threads.open(structuredClone(auth), chat, signal, first);
        const now = currentThread(made.session);
        requireEvidence(valid() && now && (now.scope.chat ?? null) === chat && now.store === made.store
          && now.scope.path.attempt === made.attempt, "stale");
        return made;
      },
      withdrawThread: threads.withdraw.bind(threads),
    }),
    async receipt(auth, key, action, signal) {
      if (!input.receipt || app.builds.barred || !authenticated(app, auth)) return false;
      const { session } = key, { user } = auth;
      const row = thread.get(user, session);
      if (!row || row.chat !== key.chat) return false;
      const { at, writer } = locate({ user, chat: row.chat ?? undefined, session });
      const ticket = origin(auth, at, row.opened, writer, signal);
      return ticket.live() && await input.receipt(ticket, key, action, signal) && !app.builds.barred && ticket.live();
    },
    jobs, steering: live && steering(app, input, available, issue),
    async closeIntent(call, op, close) {
      const { user, auth, signal } = call;
      const valid = () => !signal.aborted && available() && user === auth.user && authenticated(app, auth);
      requireEvidence(valid() && nonblank(op), "forbidden");
      const held = await issue?.call(input, { user, auth: structuredClone(auth), signal, close: structuredClone(close) }, op);
      requireEvidence(held !== "ambiguous", "conflict");
      if (!held) {
        requireEvidence(valid(), "forbidden");
        return;
      }
      try {
        const original = held.current();
        requireEvidence(valid() && original?.close && !original.live && original.variant.kind === "closeTalk"
          && original.control.op === op && original.close.scope.user === user
          && Buffer.byteLength(encode(original)) <= input.limits().bytes, "forbidden");
        return structuredClone(original);
      } finally { held.release(); }
    },
    activation: live && ((scope, selector) => {
      if (!available() || !("session" in scope) || typeof scope.session !== "string") return;
      const { user, chat, session } = scope;
      const at = resolve({ user, chat, session }, scope.path.turn);
      const { intent, ...plain } = "intent" in scope ? scope : { ...scope, intent: undefined };
      if (!same(plain, at.scope)) return;
      return live.activation(structuredClone(scope), structuredClone(selector));
    }),
    history: input.history && threads && historyPass(app, owner, available),
    tasks, cursorKey, catalog, inventory, limits: () => input.limits(), registry: () => input.registry(),
    writer(owner, store) {
      const now = address(owner);
      if (now && (store === undefined || store === now.store)) return now.writer;
    },
    store: owner => address(owner)?.store, seat: owner => input.seat(owner),
    pending: (...args) => input.pending(...args), recover: (...args) => input.recover(...args),
    work: (current, connect) => input.work(current, connect), open: () => input.open(),
    async close() { sourceClosed = true; watching = undefined; activeTalks = undefined; cursorKey.fill(0); key.fill(0); await input.close(); },
    async hold(locator, signal, auth, definition) {
      if (locator.kind === "history") {
        if (threads && !auth && locator.user === owner && available())
          return historyHold(app, input, currentThread, sign, locator.session, signal);
        return;
      }
      if (locator.kind === "turn") {
        const { user, chat, session, turn } = locator.scope;
        requireEvidence(user === locator.user && chat && turn && available(), "forbidden");
        const owner = { user, chat, session };
        const writer = address(owner);
        requireEvidence(writer?.attempt, "forbidden");
        const account = inventory(user).scope;
        const at = location(owner);
        const target = resolve(owner, turn, writer, account, at);
        const lookup = { ...locator, address: structuredClone(target), writer: writer.writer };
        const guarded = turnHold && await turnHold(lookup, signal);
        const held = turnHold ? guarded?.held : await input.hold(lookup, signal);
        if (!held) return;
        const read = held.current;
        // The retained guard samples its bound seat after the issuer read.
        // A miss must never fall back to a new lease at the same address.
        // The producer also checks retention independently, on both sides
        // of placement lookups. Never carry the earlier sample into it.
        const retainedWriter = guarded && ((at: SeatOwner, store: string) => store === target.store
          && Bun.deepEquals(at, owner, true) && Bun.deepEquals(writer, guarded.sampleWriter(), true));
        return { ...held, turnWriter: writer.writer, retainedWriter, current(db) {
          const sample = guarded?.observe(db);
          const a = guarded ? sample?.facts : read.call(held, db);
          if (!a || a.root !== session || a.store !== target.store || !Bun.deepEquals(a.scope, target.scope, true)) return;
          const observed = guarded ? sample?.writer : address(owner);
          // These are all inputs to the original signed target. Compare
          // the live inputs themselves instead of minting a second grant.
          if (!observed || !Bun.deepEquals(writer, observed, true)) return;
          if (!guarded) return Bun.deepEquals(target, resolve(owner, turn, observed), true) ? a : undefined;
          if (Bun.deepEquals(account, inventory(user).scope, true)
            && Bun.deepEquals(at, location(owner), true) && !sourceClosed) return a;
        } };
      }
      if (locator.kind === "producer" && jobs) {
        const held = jobs.hold(locator.producer);
        if (held) return held;
      }
      if (locator.kind === "producer" && tasks) return tasks.hold(locator, signal);
      if (locator.kind === "recover" || locator.kind === "producer") return input.hold(locator, signal);
      const { user } = locator;
      requireEvidence(auth && authenticated(app, auth) && auth.credential, "forbidden");
      const credential = sign(["credential", auth.credential.hash]);
      const op = locator.kind === "page" ? locator.op : undefined;
      if (op) requireEvidence(other === input.original, "forbidden");
      const match = op ? await issue?.call(input, { user, auth: structuredClone(auth), signal }, op) : undefined;
      requireEvidence(match !== "ambiguous", "conflict");
      const press = match;
      const read = press?.current;
      const readStop = press && stopReader(press, currentThread);
      const witness = locator.kind === "page" ? locator.witness : undefined;
      const post = locator.kind === "post" ? locator : undefined;
      const target = locator.kind === "page" ? locator.target : undefined;
      let lead: string | undefined;
      let runner: RunnerHold | undefined;
      let request: RunnerRequest | undefined;
      let initial: string | undefined;
      let opened: number | undefined;
      // A selected read and its signed origin share one physical observer.
      // Each sample still checks the writer, membership and placement.
      let seat: Writer | undefined;
      let approved: readonly Ref[] = [];
      let closed = false;
      let verified = false;
      function current(): Admission | undefined {
        if (closed || signal.aborted || !auth || !authenticated(app, auth)) return;
        if (press && (other !== input.original || press.current !== read)) return;
        const sample = readStop?.();
        const original = readStop ? sample?.original : press?.current();
        if (op !== undefined && (!original || original.control.op !== op || !same(original.target, target))) return;
        const closing = original?.variant.kind === "closeTalk";
        const prior = press?.prior;
        const jobReceipt = prior && original?.variant.kind === "approval" && original.live?.action.kind === "approval"
          && "job" in original.live.action && jobs?.owns(original.control.op) && prior.writer === original.live.writer;
        if (!!prior !== !!original?.lookup || prior && !closing && !jobReceipt) return;
        if (closing) {
          if (original.live || !original.close || !available() || !witness || witness !== digest(original)) return;
        } else if (original?.close || witness !== undefined && (!live || !original?.live)
          || original && !!original.live !== !!live) return;
        if (original && live && !closing) {
          if (!witness || !available()) return;
          if (!verified) {
            const limits = input.limits();
            observation(original, limits.scan, limits.bytes);
            verified = true;
          }
          if (digest(original) !== witness) return;
        }
        let selected: Catalog | undefined;
        let observed: { writer: string } | undefined;
        let record: unknown;
        const jobId = original?.live
          ? "job" in original.live.action ? original.live.action.job : original.live.view?.what === "job" ? target?.run : undefined
          : target?.run;
        const saved = jobId && job.get(user, jobId, input.limits().documentBytes);
        if (original?.live && jobId && !saved) return;
        if (sample) {
          // currentThread already checked availability, the exact thread
          // row and both physical seats in this synchronous Stop read.
          const { scope, store, opened } = sample.place;
          if (original?.variant.kind !== "stopTalk" || scope.user !== user || scope.session !== target?.session
            || (scope.chat ?? null) !== target.chat) return;
          selected = { scope, store, root: scope.session };
          observed = sample.place;
          record = { chat: scope.chat ?? null, opened };
        } else if (saved && target) {
          const chat = saved.chat || undefined;
          if (!nonblank(saved.session) || !Number.isSafeInteger(saved.started) || saved.turn !== (target.turn ?? null)
            || saved.chat !== (target.chat ?? "") || !chat && saved.turn !== null || target.session !== saved.session) return;
          record = saved;
          selected = resolve({ user, chat, session: saved.session }, saved.turn ?? undefined);
          if (input.jobRegistration) {
            const cut = jobCut.get(user, saved.id, input.limits().documentBytes);
            if (!cut || !input.jobRegistration.verify(selected.scope, JSON.parse(cut.value))) return;
          }
        } else if (target?.kind === "talks") {
          selected = catalog(user, target.chat ?? undefined);
          record = selected?.scope.grant;
        } else if (original?.live && target?.session && !target.turn && target.chat
          && original.variant.kind !== "stopTalk" && original.live.view?.what !== "talk" && !thread.get(user, target.session)) {
          // An off-turn chat selection has no thread. Its exact enrolled root
          // and original signed placement must still match the current writer.
          selected = resolve({ user, chat: target.chat, session: target.session });
          record = selected.scope.grant;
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
          selected = resolve({ user, chat: row.chat, session: row.session }, target.turn);
        } else {
          const session = post?.session ?? target?.session;
          if (!session) return;
          const row = thread.get(user, session);
          if (!row || target && row.chat !== target.chat) return;
          record = row;
          const owner = { user, chat: row.chat ?? undefined, session };
          if (seat) {
            const pinned = request && selectedWriter(seat, request, request.writer);
            if (!pinned || pinned.chat !== row.chat || pinned.session !== session) return;
            observed = pinned;
            selected = resolve(owner, undefined, pinned);
          } else if (post || !original && (target?.kind === "talk" || target?.kind === "run")) {
            const here = locate(owner);
            observed = here;
            selected = here.at;
          } else selected = resolve(owner);
        }
        if (!selected || !record) return;
        const { scope } = selected;
        const writer = observed ?? address(scope);
        if (!writer) return;
        if (original?.live && (!same(original.live.scope, scope) || !jobReceipt && original.live.writer !== writer.writer
          || original.live.store !== selected.store)) return;
        const threadCommand = closing || original?.variant.kind === "stopTalk";
        const rootSeat = sample?.place.catalog;
        const aggregate = rootSeat ? { scope: rootSeat.scope, store: rootSeat.store, root: rootSeat.root }
          : !sample && threadCommand && scope.chat === undefined ? catalog(user, undefined) : undefined;
        if (threadCommand && (scope.chat === undefined && !aggregate || scope.turn || target?.kind !== "talk"
          || target.session !== scope.session || target.id !== scope.session)) return;
        if (closing) {
          const { session, generation, path } = scope;
          const rev = original.target.rev;
          const row = thread.get(user, session);
          const proof = original.close;
          if (!row || !proof || !Object.hasOwn(proof.scope, "chat")
            || proof.catalog && !Object.hasOwn(proof.catalog.scope, "chat") || !same(proof, {
            scope, store: selected.store, writer: writer.writer, opened: row.opened,
            ...(aggregate && { catalog: { ...aggregate, writer: address(aggregate.scope)?.writer } }),
          }) || !same(original.target, { kind: "talk", id: session, session, chat: scope.chat ?? null, generation, rev })
            || !same(original.control, { op, expectedRev: rev, epoch: path.epoch, attempt: path.attempt })
            || !same(original.variant, { kind: "closeTalk", target: { id: session, generation, rev, run: null } })) return;
        }
        const run = post?.run ?? target?.run;
        const principal = scope.principal;
        // Only the receipt uses the prior writer's custody. The page
        // witness and destination above always belong to the live lease.
        const identity = prior?.witness ?? (closing ? witness : credential);
        const root = { space: scope.path.space, kind: "page", id: scope.session, rev: scope.generation,
          digest: sign([identity, scope.grant, record, prior?.writer ?? writer.writer, run ?? null]) };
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
        if (!action) return;
        // Stop receipts also pin the original selection and R adapter generation.
        const stop = original?.live && (original.variant.kind === "stopTurn" || original.variant.kind === "stopLane"
          || original.variant.kind === "stopSession");
        return { ...common, ...action, ...(prior && { receiptOnly: true }), catalog: aggregate,
          basis: original?.live?.custody?.basis ?? common.basis, live: original?.live,
          checkpoint: sign(stop ? [root, action, witness] : [root, action]),
          threadRun: target.kind === "run" && !saved && !target.turn };
      }
      if (post) {
        const row = thread.get(user, post.session);
        if (!row || !definition) return;
        opened = row.opened;
        const { at, writer } = locate({ user, chat: row.chat ?? undefined, session: post.session });
        const { chat, session } = at.scope;
        const selection: RunScope = { user, chat, session };
        lead = await definition(selection);
        if (!at.scope.path.attempt || !authenticated(app, auth) || signal.aborted
          || !same(row, thread.get(user, session)) || !same({ at, writer }, locate({ user, chat, session }))) return;
        const agent = input.lead?.(structuredClone(at.scope), lead);
        if (!agent || agent.definition !== lead) return;
        request = structuredClone({ ...at, writer, run: post.run, agent,
          inputDigest: digest([session, post.run, lead, post.message, null]) });
        const pinned = request;
        const acquire = async () => input.enroll?.(structuredClone(pinned), signal);
        if (post.read && !input.submit) return;
        if (post.read?.kind === "correction" || tasks && !post.read && chat !== undefined) {
          seat = input.seat({ user, chat, session });
          if (!seat) return;
        }
        runner = input.submit ? await input.submit(origin(auth, at, row.opened, writer, signal, seat),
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
          if (tasks && checked.producer && checked.enrollment)
            runner = tasks.runner(runner, checked.producer, checked.enrollment);
          approved = structuredClone([checked.scope.grant, ...checked.catalog ? [checked.catalog.scope.grant] : []]);
        } catch (error) {
          runner.release();
          throw error;
        }
      }
      const provenance = runner?.provenance;
      function pageRefs(now: Admission) {
        const refs = [now.scope.grant];
        if ("root" in now.origin) refs.push(now.origin.root);
        if (now.catalog) refs.push(now.catalog.scope.grant);
        return refs;
      }
      function known(ref: Ref) {
        if (request) return !closed && !signal.aborted && !!auth && authenticated(app, auth)
          && approved.some(grant => same(grant, ref));
        const now = current();
        return !!now && pageRefs(now).some(item => same(item, ref));
      }
      return {
        current: (db, _placing, witness) => {
          const now = current();
          if (!now || initial && initial !== digest(now)) return;
          // The signed Stop reader just checked both placements, the sealed
          // original and its owner. These are the same exact refs admitted
          // by visible and external below, for this principal alone.
          if (witness && installed && readStop) {
            if (db !== app.db || closed || signal.aborted || !authenticated(app, auth)
              || now.scope.user !== user || now.scope.principal !== now.recipient) return;
            witness.refs = pageRefs(now);
          }
          return now;
        },
        child: (db, invocation, slot, ids) => runner?.child?.(db, invocation, slot, ids),
        liveActor: runner?.liveActor,
        head() {
          const record = current()?.live;
          if (!record) return;
          if (record.action.kind === "approval" && (!record.head.approval
            || !waitingApproval(app.db, record.scope, record.action, record.head.approval, input.limits().documentBytes))) return;
          if ("job" in record.action || record.view?.what === "job" || record.head.job) {
            const id = "job" in record.action ? record.action.job : record.head.job?.job ?? record.head.run;
            if (!id || !record.jobStamp) return;
            const row = jobCut.get(user, id, input.limits().documentBytes);
            if (!row || digest(JSON.parse(row.value)) !== record.jobStamp
              || !["queued", "held", "running", "asking"].includes(row.state)) return;
          }
          return press?.head?.();
        },
        provenance(db, scope, origin) {
          if (closed || !runner || !provenance || runner.provenance !== provenance) return;
          const proof = provenance.call(runner, db, scope, origin);
          if (!closed && runner.provenance === provenance) return proof;
        },
        ...(runner?.dispatchTalk && { dispatchTalk: runner.dispatchTalk.bind(runner) }),
        ...(runner?.finishTalk && { finishTalk: runner.finishTalk.bind(runner) }),
        ...(runner?.prepareTask && { prepareTask: runner.prepareTask.bind(runner) }),
        ...(runner?.prepareRead && { prepareRead: runner.prepareRead.bind(runner) }),
        approved: (db, call) => runner?.approved?.(db, call),
        unit: (db, op, index) => runner?.unit?.(db, op, index),
        delivery: db => !!request && !!runner?.delivery?.(db) && authenticated(app, auth)
          && same(request.scope, resolve(request.scope).scope) && address(request.scope)?.writer === request.writer
          && same(thread.get(user, request.scope.session), { chat: request.scope.chat ?? null, opened }),
        destination: (db, intent) => runner?.destination?.(db, intent),
        visible: (_, s, to, ref) => s.user === user && (request?.agent.id ?? s.principal) === to && (known(ref) || runner?.visible(app.db, s, to, ref) === true
          || press?.visible?.(app.db, s, to, ref) === true),
        external: (_, ref) => known(ref) ? "current" : runner?.external(app.db, ref) ?? press?.external?.(app.db, ref) ?? "unknown",
        attest: () => false, observed: () => false, intake() { requireEvidence(false, "forbidden"); },
        release() { closed = true; runner?.release(); press?.release(); },
      };
    },
  };
  if (installed && threads?.issued && input.leadIssuer?.play) {
    const issued = threads.issued;
    origins.set(source, {
      resolve: (seat, turn) => !sourceClosed && available() ? resolve(seat, turn) : undefined,
      page: auth => !sourceClosed && available() && auth.user === owner && authenticated(app, auth)
        && threads.issued === issued && issued.call(threads, auth),
      seal: value => sign(["pane", owner, value]),
    });
  }
  return source;
}
