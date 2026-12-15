// §5.revisions. The page owns a credential, the inventory owns the writer,
// and only the turn and thread indices identify a destination on that writer.
import { createHmac, randomBytes } from "node:crypto";
import type { AuthorityUse, Ref, RunScope, TrustedRunScope } from "rp-harness/contract";
import type { App } from "../../app";
import type { Store } from "../../store";
import { nonblank } from "../evidence/journal";
import { digest, encode, requireEvidence, same } from "../evidence/scope";
import { authenticated } from "./owner";
import type { Admission, AuthorityMount, AuthoritySource, Catalog, Original, ReadTarget, SeatOwner } from "./types";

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
    const id = input.store({ ...owner });
    const writer = input.seat({ ...owner })?.current();
    if (nonblank(id) && writer && Object.hasOwn(writer, "chat") && writer.user === owner.user
      && writer.chat === owner.chat && writer.session === owner.session && writer.store === id
      && nonblank(writer.writer) && writer.generation === inventory(owner.user).scope.generation) return writer;
  }

  function resolve(owner: SeatOwner, turn?: string, attempt?: string): Catalog {
    const { user, chat, session } = owner;
    const writer = address(owner);
    requireEvidence(writer && nonblank(session), "forbidden");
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

  return {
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
      let closed = false;
      function current(): Admission | undefined {
        if (closed || signal.aborted || !auth || !authenticated(app, auth)) return;
        const original = press?.current();
        if (op !== undefined && (!original || original.control.op !== op || !same(original.target, target))) return;
        let selected: Catalog | undefined;
        let record: unknown;
        if (target?.kind === "talks") {
          selected = catalog(user, target.chat ?? undefined);
          record = selected?.scope.grant;
        } else if (target?.turn) {
          if (!target.run) return;
          const scan = app.config.workers.readSources;
          const pieces = turn.all(user, target.run, scan + 1);
          const row = pieces[0];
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
          if (!agent || agent.definition !== lead) return;
          const aggregate = scope.chat === undefined ? catalog(user, undefined) : undefined;
          if (!aggregate && scope.chat === undefined) return;
          const digestOfSend = digest([scope.session, post.run, lead, post.message, null]);
          const use: AuthorityUse = { kind: "evidence", action: "record", target: {
            space: scope.path.space, id: scope.session, kind: "talk", rev: post.run, digest: digestOfSend } };
          return { ...common, use, agent, actor: agent.id, catalog: aggregate, checkpoint: sign([root, agent, use]) };
        }
        if (!target) return;
        const action = original ? command(scope, original) : "operation" in target ? { use: readUse(scope, target) } : undefined;
        if (action) return { ...common, ...action, checkpoint: sign([root, action]) };
      }
      if (post) {
        const row = thread.get(user, post.session);
        if (!row || !definition) return;
        const at = resolve({ user, chat: row.chat ?? undefined, session: post.session });
        const { chat, session } = at.scope;
        const request: RunScope = { user, chat, session };
        lead = await definition(request);
        const checked = current();
        if (!checked || !same(checked.scope, at.scope) || !same(row, thread.get(user, session))) return;
      }
      function known(ref: Ref) {
        const now = current();
        return !!now && (same(now.scope.grant, ref) || "root" in now.origin && same(now.origin.root, ref)
          || !!now.catalog && same(now.catalog.scope.grant, ref));
      }
      return {
        current, destination: () => undefined,
        visible: (_, s, to, ref) => s.user === user && s.principal === to && known(ref),
        external: (_, ref) => known(ref) ? "current" : "unknown",
        attest: () => false, observed: () => false, intake() { requireEvidence(false, "forbidden"); },
        release() { closed = true; press?.release(); },
      };
    },
  };
}
