// Engine owns the lifetime writer and the placement cut. The creator owns
// the original enrollment. Harness observes that writer's tasks and journal.
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { observeWriter, type WriterHold } from "rp-harness";
import type { AgentRef, DurablePort, EffectIntent, HostUserScope, Ref, TrustedRunScope, WorkRef } from "rp-harness/contract";
import type { App } from "../app/app";
import { sessionDatabases } from "../tree/session-database";
import { requireEvidence, same } from "./evidence/scope";
import { placedMember, type Location, type Membership, type PhysicalWriter, type RetentionOwner } from "./retention-issuer";
import { openingRetention } from "./retention";
import { placementStamp } from "./retention-placement";

type FileId = PhysicalWriter["file"];
export type AccountReader = (auth: App["auth"]) => HostUserScope | undefined;

export interface ObservedWriter extends Pick<PhysicalWriter, "writer" | "pending"> {
  alias?: Awaited<ReturnType<typeof observeWriter>>["alias"];
  close(): void;
}

export interface FileEnrollment {
  scope: HostUserScope;
  file: FileId;
  chat: string | undefined;
  session: string;
  store: string;
  history: readonly string[];
  earlier: boolean;
  origin: Membership;
  placement: { character: string; folder: string; created: number; seed: string | null } | null;
  attempt?: string;
  members: number;
  aliases: PhysicalWriter["aliases"];
  root?(created: bigint): boolean;
}

// The creator verifies the original signature and work assignment before
// returning this indexed approval. The current account permits inspection.
// Only the creator can attest the original agent and signed run grant.
export interface OriginalApproval {
  account: HostUserScope;
  store: string;
  root: string;
  scope: TrustedRunScope;
  agent?: AgentRef;
  grant: Ref;
  work: WorkRef;
  intent: EffectIntent;
}

export interface CreatorInventory {
  // The creator withdraws the whole stamp before a physical lease changes.
  // A missing or unverifiable original cannot be replaced by a file lookup.
  current(): { scope: HostUserScope; stamp: string; stores: number } | undefined;
  enrolled(file: FileId, location: Location): FileEnrollment | undefined;
  signedTalk?(store: string, chat: string, session: string, opened: number): {
    member(): boolean;
    root(created: bigint): boolean;
  };
  continuity?(store: string): string | undefined;
  original(store: string, op: string, index: number): OriginalApproval | undefined;
  close(): Promise<void>;
}

export interface HeldInventory extends CreatorInventory {
  observe(hold: WriterHold, signal: AbortSignal): Promise<ObservedWriter>;
}

function named(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !value.includes("\0") && value.isWellFormed();
}

function approvedRun({ scope, agent, grant, work, intent }: OriginalApproval, principal: string) {
  const { path, session, turn } = scope;
  if (!named(scope.principal) || !named(session) || intent.actor !== scope.principal ||
      !same(intent.basis.scope, path) || !same(intent.origin, work) || !same(scope.grant, grant)) return false;
  if (grant.space !== path.space || (grant.part !== undefined && !named(grant.part)) ||
      ![grant.space, grant.kind, grant.id, grant.rev, grant.digest, path.branch, path.epoch,
        work.assignment, work.attempt].every(named) || !Object.values(path).every(named) ||
      turn !== path.turn || (scope.chat === undefined && turn !== undefined) ||
      work.attempt !== path.attempt || (work.session !== undefined && work.session !== session)) return false;
  if (agent === undefined) return scope.principal === principal;
  return agent.id === scope.principal && named(agent.definition) && named(work.run) &&
    (agent.parent === undefined || named(agent.parent)) && agent.job === work.job;
}

function withdraw(held: Set<() => void>) {
  const errors: unknown[] = [];
  for (const release of held) {
    try { release(); }
    catch (error) { errors.push(error); }
  }
  held.clear();
  if (errors.length) throw new AggregateError(errors);
}

export function physicalOwner(app: App, account: AccountReader, inventory: HeldInventory, signal: AbortSignal) {
  return openPhysical(app, account, inventory, signal, (_, hold, stop) => inventory.observe(hold, stop));
}

export function piPhysicalOwner(app: App, account: AccountReader, inventory: CreatorInventory, signal: AbortSignal) {
  return openPhysical(app, account, inventory, signal, observeWriter);
}

async function openPhysical(app: App, account: AccountReader, inventory: CreatorInventory, signal: AbortSignal,
  observe: (port: DurablePort, hold: WriterHold, stop: AbortSignal) => Promise<ObservedWriter>): Promise<RetentionOwner> {
  const { auth, builds, db, writes, config, paths } = app;
  const stopped = AbortSignal.any([builds.withdrawing, signal]);
  let active = new Set<() => void>(), previous = new Set<() => void>();
  let closed = false, opened = false, lost = false;
  async function close() {
    if (closed) return;
    closed = true;
    try {
      try { withdraw(previous); }
      finally { withdraw(active); }
    } finally { await inventory.close(); }
  }

  try {
    stopped.throwIfAborted();
    const authenticated = account(auth);
    requireEvidence(authenticated, "forbidden");
    const scope = structuredClone(authenticated);
    requireEvidence(scope.host === "rpe" && named(scope.user) && scope.user === auth.owner &&
      scope.user === config.lumiverse.user && named(scope.principal) && named(scope.generation) &&
      [scope.grant.space, scope.grant.kind, scope.grant.id, scope.grant.rev, scope.grant.digest].every(named), "forbidden");
    const user = scope.user;
    const placement = await placementStamp(app, stopped);
    const writer = randomUUID();
    const disk = sessionDatabases({ files: paths.files, folders(owner, chat) {
      const row = db.query<{ character: string; folder: string }, [string, string]>(
        "SELECT character,folder FROM tree_chat WHERE user=? AND chat=?").get(owner, chat);
      return row ? { character: row.character, chat: row.folder } : null;
    } });

    function cut() {
      if (closed || lost || stopped.aborted || auth !== app.auth || db !== app.db || writes !== app.writes ||
          builds !== app.builds || user !== auth.owner || user !== app.config.lumiverse.user) return;
      const current = inventory.current();
      const additions = placement();
      if (current && named(current.stamp) && Number.isSafeInteger(current.stores) && current.stores >= 0 &&
          additions !== undefined && Bun.deepEquals(current.scope, scope, true) && Bun.deepEquals(account(auth), scope, true)) {
        return { stamp: current.stamp, stores: current.stores, additions };
      }
    }
    let pinned = cut(), revision = randomUUID();
    let staged: ReturnType<typeof cut>;
    requireEvidence(pinned, "unavailable");
    function current() {
      const now = cut();
      if (now && (Bun.deepEquals(now, pinned, true) || staged && Bun.deepEquals(now, staged, true)))
        return { scope: { ...scope, grant: { ...scope.grant } }, revision, stores: now.stores };
      lost = true;
    }
    return {
      current, durable: disk,
      ...(inventory.continuity && {
        continuity: (lease: string, store: string) => opened && !builds.barred && lease === writer && current()
          ? inventory.continuity?.(store) : undefined,
      }),
      issuingWriter: () => opened && builds.barred && current() ? writer : undefined,
      // Only the Jobs writer calls this after its first insert, inside
      // the transaction which also signs the actual committed placement.
      placedJob(account, job, session) {
        const next = cut();
        requireEvidence(opened && !closed && !lost && db.inTransaction && account === user && next && pinned
          && next.stamp === pinned.stamp && next.stores === pinned.stores && next.additions === pinned.additions + 1
          && db.query("SELECT 1 FROM job WHERE user=? AND id=? AND json_extract(value,'$.scope.session')=?")
            .get(user, job, session), "conflict");
        pinned = next;
      },
      // The lane creates exactly a new chat and its folder mapping. Existing
      // roots, replacements and all other placement changes stay fenced.
      async placeChat(chat, place) {
        const held = () => opened && builds.barred && !builds.stopping.aborted && !db.inTransaction && !writes.waiting;
        const present = db.query<{ chat: number; folder: number }, [string, string]>(`
          SELECT EXISTS(SELECT 1 FROM chat WHERE user=?1 AND id=?2) AS chat,
            EXISTS(SELECT 1 FROM tree_chat WHERE user=?1 AND chat=?2) AS folder`);
        const before = pinned;
        requireEvidence(held() && before && current() && same(present.get(user, chat), { chat: 0, folder: 0 }), "conflict");
        await place();
        const next = cut();
        requireEvidence(held() && next && pinned === before && next.stamp === before.stamp &&
          next.stores === before.stores && next.additions === before.additions + 2 &&
          same(present.get(user, chat), { chat: 1, folder: 1 }), "stale");
        pinned = next;
      },
      opened() {
        requireEvidence(!opened && current() && !db.inTransaction && !writes.waiting && openingRetention(db), "unresolved");
        opened = true;
      },
      refresh() {
        const next = cut();
        requireEvidence(!builds.stopping.aborted && opened && builds.barred && next && pinned && next.stamp !== pinned.stamp &&
          next.stores >= pinned.stores && !db.inTransaction && !writes.waiting, "unresolved");
        pinned = next;
        revision = randomUUID();
        previous = active;
        active = new Set();
      },
      refreshed() {
        requireEvidence(builds.barred && current(), "unresolved");
        withdraw(previous);
      },
      async resolve(location, stop, file, member) {
        const cancel = AbortSignal.any([stopped, stop]);
        const barred = () => !opened || builds.barred;
        requireEvidence(!builds.stopping.aborted && barred() && current() && !cancel.aborted, "unavailable");
        const enrollment = inventory.enrolled({ ...file }, location);
        requireEvidence(enrollment && Object.hasOwn(enrollment, "chat") && same(enrollment.scope, scope) &&
          enrollment.file.dev === file.dev && enrollment.file.ino === file.ino, "unavailable");
        const { chat, session, store, earlier, attempt, members } = enrollment;
        const attemptId = attempt === undefined ? {} : { attempt };
        const origin = structuredClone(enrollment.origin);
        const catalog = origin.kind === "catalog";
        const root = catalog && enrollment.root;
        const bytes = config.workers.readBytes;
        const placement = chat === undefined ? null : db.query(`SELECT t.character,t.folder,c.created,c.seed
          FROM tree_chat t JOIN chat c ON c.user=t.user AND c.id=t.chat
          WHERE t.user=? AND t.chat=? AND c.deleted IS NULL
            AND octet_length(t.character)+octet_length(t.folder)+coalesce(octet_length(c.seed),0)<=?`).get(user, chat, bytes);
        requireEvidence((chat === undefined || placement) && same(placement, enrollment.placement), "unavailable");
        const owner = { user, chat, session };
        requireEvidence(chat === location.chat && (!location.session || session === location.session) &&
          earlier === (chat !== undefined && location.session !== undefined) &&
          !(earlier && catalog) && named(store) && named(session) &&
          (attempt === undefined || named(attempt)) && Number.isSafeInteger(members) && members >= 1 &&
          members <= bytes && Array.isArray(enrollment.history) && enrollment.history.length <= bytes &&
          placedMember(app, user, chat, { session, origin }, catalog), "unavailable");
        const generations = new Set([scope.generation]);
        let left = bytes;
        for (const id of enrollment.history) {
          requireEvidence(named(id) && !generations.has(id) && (left -= Buffer.byteLength(id) + 16) >= 0, "unavailable");
          generations.add(id);
        }
        const history = Object.freeze([...enrollment.history]);
        const epoch = revision;
        let released = false, extending = false;
        let extended: ((created: bigint) => boolean) | undefined;
        const path = earlier ? await disk.earlier(owner)
          : await disk.file(chat === undefined ? { user, session } : { user, chat });
        const canonical = realpathSync(path);
        // The platform may canonicalize a parent of the app root. No
        // symlink below the tree or alternate hard link is a placement.
        const base = realpathSync(paths.files);
        requireEvidence(path.startsWith(paths.files + "/") && canonical === base + path.slice(paths.files.length), "unavailable");
        function held() {
          if (released || !current()) return;
          const now = lstatSync(path, { bigint: true, throwIfNoEntry: false });
          if (!now?.isFile() || now.nlink !== 1n || now.dev !== file.dev || now.ino !== file.ino || realpathSync(path) !== canonical) {
            lost = true;
            return;
          }
          // On this lease the exact signed birth already covers every
          // field. A barred refresh still verifies the new enrollment.
          const signed = extended ?? (!extending && root);
          if (signed && epoch === revision) {
            if (signed(now.birthtimeNs) && realpathSync(paths.files) === base) return true;
            lost = true;
            return;
          }
          const grant = inventory.enrolled({ ...file }, location);
          if (grant && grant.file.dev === file.dev && grant.file.ino === file.ino &&
              same(grant.scope, scope) && Object.hasOwn(grant, "chat") && grant.chat === chat &&
              grant.session === session && grant.store === store && grant.earlier === earlier &&
              same(grant.origin, origin) && same(grant.placement, placement) && grant.attempt === attempt &&
              (grant.members === members || epoch !== revision && grant.members > members ||
                extending && staged && grant.members === members + 1) &&
              same(grant.history, history)) return true;
          lost = true;
        }
        const hold: WriterHold = {
          current() {
            if (!held()) return;
            return { scope: structuredClone(scope), chat, session, store, writer, ...attemptId, earlier, history,
              file: { ...file }, barred: barred() };
          },
          original(op, index) {
            if (builds.stopping.aborted || !named(op) || !Number.isSafeInteger(index) || index < 0 || !held() || !barred()) return;
            const approval = structuredClone(inventory.original(store, op, index));
            if (!approval || approval.store !== store || approval.root !== session || !same(approval.account, scope)) return;
            const { scope: original, intent, work } = approval;
            if (intent.op === op && intent.index === index && original.user === user && original.host === scope.host &&
                Object.hasOwn(original, "chat") && original.chat === chat && generations.has(original.generation) &&
                approvedRun(approval, scope.principal) && member(original.session, work) && held() && barred()) return original;
          },
        };
        requireEvidence(!cancel.aborted && held() && barred(), "unavailable");
        const observed = await observe(disk, hold, cancel).catch(error => {
          released = true;
          throw error;
        });
        try {
          const identity = observed.writer.current();
          requireEvidence(!cancel.aborted && held() && barred() && identity && Object.hasOwn(identity, "chat") &&
            same(identity, { ...owner, store, writer, generation: scope.generation, ...attemptId }), "unavailable");
          const aliases = new Map<string, Pick<ObservedWriter, "writer" | "close">>();
          const attach = observed.alias, signed = inventory.signedTalk;
          const stageTalk: PhysicalWriter["stageTalk"] = chat && catalog && !earlier && attempt && attach && signed
            ? (item, place) => {
              const { session: name, origin } = item;
              const before = pinned;
              requireEvidence(before && !staged && !extended && !released && !barred() && db.inTransaction &&
                aliases.size + 1 === members && !aliases.has(name) && name !== session &&
                !cancel.aborted && observed.alias === attach && same(observed.writer.current(), identity), "stale");
              place();
              // The Talk, signed alias and updated birth are the only
              // placement writes. The writer and all its peers keep their lease.
              const next = cut();
              requireEvidence(next && pinned === before && next.stamp === before.stamp && next.stores === before.stores &&
                next.additions === before.additions + 3 && inventory.enrolled(file, location)?.members === members + 1, "conflict");
              staged = next;
              extending = true;
              let alias: ReturnType<typeof attach>;
              function close() {
                alias?.close();
                if (staged === next) staged = undefined;
                extending = false;
              }
              try {
                const proof = signed(store, chat, name, origin.opened);
                const member = { scope, chat, session: name, store, writer, attempt, earlier, history, file, origin };
                alias = attach.call(observed, {
                  current() {
                    // Harness samples the parent hold separately on every
                    // comparison. Check the exact signed member here.
                    if (!released && !cancel.aborted && inventory.signedTalk === signed && proof.member())
                      return { ...member, barred: barred() };
                  },
                });
                const expected = { ...identity, session: name };
                requireEvidence(alias && same(alias.writer.current(), expected), "stale");
                const heldAlias = alias;
                return {
                  writer: heldAlias.writer, close,
                  commit() {
                    requireEvidence(!barred() && !db.inTransaction && pinned === before && staged === next &&
                      same(cut(), next) && same(heldAlias.writer.current(), expected), "stale");
                    pinned = next;
                    staged = undefined;
                    extending = false;
                    extended = proof.root;
                    aliases.set(name, heldAlias);
                  },
                };
              } catch (error) {
                close();
                throw error;
              }
            } : undefined;
          active.add(() => {
            released = true;
            for (const alias of aliases.values()) alias.close();
            observed.close();
          });
          let count = 1;
          return {
            writer: observed.writer, file, catalog, history, origin, stageTalk,
            comparison: observed.writer.work ? name => name === session ? observed.writer : aliases.get(name)?.writer : undefined,
            async aliases(after, rows, bytes, signal) {
              requireEvidence(held() && barred(), "unresolved");
              const page = await enrollment.aliases(after, rows, bytes, signal);
              count += page.items.length;
              requireEvidence(!signal.aborted && held() && barred() && count <= members &&
                (!page.done || count === members), "unresolved");
              // A chat has one physical writer but the committed launch
              // and outbox bind the signed Talk alias, never its catalog.
              if (observed.writer.work) for (const item of page.items) {
                const name = item.session;
                requireEvidence(chat && !earlier && name !== session && !aliases.has(name) &&
                  placedMember(app, user, chat, item, false), "unavailable");
                const alias = await observe(disk, {
                  current() {
                    const state = hold.current();
                    if (state && placedMember(app, user, chat, item, false)) return { ...state, session: name };
                  },
                  original: () => undefined,
                }, cancel);
                aliases.set(name, alias);
                requireEvidence(held() && barred() && !signal.aborted && alias.writer.work &&
                  same(alias.writer.current(), { ...identity, session: name }), "stale");
              }
              return page;
            },
            async pending(generation, after, rows, bytes, signal) {
              requireEvidence(generations.has(generation) && held() && barred(), "unresolved");
              const page = await observed.pending(generation, after, rows, bytes, signal);
              requireEvidence(!signal.aborted && held() && barred() && (!page.done || page.items.length === 0), "unresolved");
              return page;
            },
          };
        } catch (error) {
          released = true;
          observed.close();
          throw error;
        }
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
