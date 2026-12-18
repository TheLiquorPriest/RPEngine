// PLAN §3. Transactional tool origins and atomic reversal for both generations of receipts.
import type { Log } from "rp-harness/contracts";
import type { RunScope } from "../app/host-contracts";
import type { TreeFiles } from "../tree";
import type { Database } from "bun:sqlite";
import { DeskEffects, deskTool, type DeskSource } from "./desk-effects";
import { changeUnits, type ChangeLimits, type ChangeUnit } from "../store/change-units";
import { portTexts, readConfig, type ConfigRead } from "../app/config-read";
import { ASSISTANT_AGENT, CHANGE_SETTINGS } from "../assistant/settings";
import type { Report, Store } from "../store";
import type { Writes } from "./kv";
const defaultLimits = { members: CHANGE_SETTINGS.members.default, bytes: CHANGE_SETTINGS.bytes.default };
const linkBytes = `octet_length(user) + octet_length(talk) + octet_length(tool) + octet_length(call)
  + coalesce(octet_length(invocation), 0) + coalesce(octet_length(target), 0)`;

interface ChangeLink {
  change: number;
  tool: string;
  call: string;
  invocation: string | null;
  target: string | null;
  at: number;
}

interface ReceiptDeps { db: Database; writes: Writes; store: Store; log: Log; files: TreeFiles; now(): number }

export class ChangeReceipts {
  readonly #d: ReceiptDeps;
  readonly desk: DeskEffects;
  constructor(deps: ReceiptDeps) {
    this.#d = deps;
    this.desk = new DeskEffects(deps.store, {
      current: scope => this.#authority(scope),
      keep: (db, origin, chat, ids, signal) => this.#keep(db, origin.scope, origin.tool, origin.call, origin.admission.invocation, ids, undefined, signal, chat),
      unit: (user, id, limits, effects) => this.#units({ user }, [id], limits, effects).units.get(id),
      limits: scope => this.limits(scope),
    });
    deps.store.ownerUnit = (user, id, limits = defaultLimits) => {
      const { journals, units } = this.#units({ user }, [id], limits);
      // The synchronous legacy writer cannot settle a journaled group.
      return journals.has(id) ? undefined : units.get(id);
    };
  }

  /** The thread of that id of the user's, as RPH keeps it; null where he has none. */
  scopeOf(user: string, id: string): RunScope | null {
    const row = this.#d.db.query<{ chat: string | null }, [string, string]>("SELECT chat FROM talk WHERE user = ? AND id = ?").get(user, id);
    if (row === null) return null;
    return row.chat === null ? { user, session: id } : { user, chat: row.chat, session: id };
  }

  async #config(scope: RunScope) {
    const at = scope.chat === undefined ? { user: scope.user } : scope;
    return readConfig(await portTexts(this.#d.files, at), this.#d.log, Object.values(CHANGE_SETTINGS));
  }

  async limits(scope: RunScope) {
    const config = await this.#config(scope);
    return config.numbers(CHANGE_SETTINGS);
  }

  #authority(scope: RunScope): { job: string | null } | null {
    const db = this.#d.db;
    if (scope.turn !== undefined || (scope.chat !== undefined &&
        !db.query("SELECT 1 FROM chat WHERE user = ? AND id = ? AND deleted IS NULL").get(scope.user, scope.chat))) return null;
    const thread = this.scopeOf(scope.user, scope.session);
    const owned = db.query<{ job: string; live: number }, [string, string, string]>(`SELECT o.job,
      j.chat = ?3 AND j.turn IS NULL AND j.ended IS NULL AND j.state IN ('running', 'asking') AND j.value IS NOT NULL AS live
      FROM own_job o LEFT JOIN job j ON j.user = o.user AND j.id = o.job WHERE o.user = ?1 AND o.session = ?2`
    ).get(scope.user, scope.session, scope.chat ?? "");
    if (thread) return !owned && thread.chat === scope.chat ? { job: null } : null;
    return owned?.live ? { job: owned.job } : null;
  }

  /** The writer calls this in its existing transaction. A change cannot silently
   * move to a new call on a duplicate id. Keep the target of an explicitly named
   * chat even for a thread of no chat. The receipt callback must be synchronous. */
  keepChanges(db: Database, scope: RunScope, tool: string, call: string, invocation: string, ids: readonly number[], receipt?: (db: Database) => undefined, signal?: AbortSignal): void {
    if (deskTool(tool)) throw new Error("talk_change.scope");
    this.#keep(db, scope, tool, call, invocation, ids, receipt, signal, scope.chat);
  }

  /** A Chord call has already been resolved to an installed catalog seat. Standing
   * seats and new jobs need no synthetic Assistant thread in the old talk table. */
  keepHostChanges(db: Database, scope: RunScope, tool: string, call: string, invocation: string,
      ids: readonly number[], signal: AbortSignal, destination?: string, job?: string) {
    this.#keep(db, scope, tool, call, invocation, ids, undefined, signal, destination, true, job);
  }

  #keep(db: Database, scope: RunScope, tool: string, call: string, invocation: string, ids: readonly number[], receipt: ((db: Database) => undefined) | undefined, signal: AbortSignal | undefined, destination: string | undefined, host = false, job?: string): void {
    signal?.throwIfAborted();
    if (!db.inTransaction || db !== this.#d.db || !invocation || !tool || !call) throw new Error("talk_change");
    let authority = this.#authority(scope);
    if (!authority && host && !this.scopeOf(scope.user, scope.session) &&
        !db.query("SELECT 1 FROM own_job WHERE user=? AND session=?").get(scope.user, scope.session)) {
      // A company job can be started by the world as well as by the player.
      // Bind the catalog identity to the same live job inside the writer's transaction.
      if (job === undefined) authority = { job: null };
      else if (db.query("SELECT 1 FROM job WHERE user=? AND id=? AND chat=? AND turn IS NULL AND ended IS NULL " +
          "AND state='running' AND json_extract(value, '$.scope.session')=?")
        .get(scope.user, job, scope.chat ?? "", scope.session)) authority = { job };
    }
    if (!authority || (job !== undefined && authority.job !== job)) throw new Error("talk_change.scope");
    const at = this.#d.now();
    for (const id of new Set(ids)) {
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error("talk_change.id");
      const target = db.query<{ chat: string }, [string, number, string | null]>(`SELECT h.id AS chat FROM change c
        LEFT JOIN turn t ON t.user = c.user AND t.id = c.turn
        JOIN chat h ON h.user = c.user AND h.id = coalesce(c.chat, t.chat) AND h.deleted IS NULL
        WHERE c.user = ? AND c.id = ? AND (c.chat IS NULL) = (c.turn <> '') AND (c.job IS NULL OR c.job = ?)`).get(scope.user, id, authority.job);
      if (!target?.chat || (destination !== undefined && target.chat !== destination)) throw new Error("talk_change.target");
      if (db.query(`SELECT 1 FROM talk_change WHERE user = ? AND talk = ? AND change = ?
        AND tool = ? AND call = ? AND invocation = ? AND target = ?`).get(scope.user, scope.session, id, tool, call, invocation, target.chat)) continue;
      if (db.query("SELECT 1 FROM talk_change WHERE user = ? AND change = ? LIMIT 1").get(scope.user, id)) throw new Error("talk_change.origin");
      db.run("INSERT INTO talk_change (user, talk, change, tool, call, at, invocation, target) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [scope.user, scope.session, id, tool, call, at, invocation, target.chat]);
    }
    signal?.throwIfAborted();
    const result: unknown = receipt?.(db);
    if (result instanceof Promise) {
      void result.catch(() => undefined);
      throw new Error("talk_change.receipt");
    }
    signal?.throwIfAborted();
  }

  jobUnits(user: string, ids: number[], limits: ChangeLimits) {
    return this.#units({ user }, ids, limits);
  }

  #units(scope: RunScope | { user: string; session?: undefined; chat?: undefined }, ids: number[], limits: ChangeLimits, effects?: import("./effects").EffectService) {
    const db = this.#d.db;
    const journals = new Set<number>();
    const origins: ChangeLink[] = [];
    const selected = new Set(ids);
    let room = limits.bytes;
    const seek = `FROM json_each(?2) AS selected CROSS JOIN talk_change AS origin INDEXED BY talk_change_origin
      WHERE user = ?1 AND change = selected.value LIMIT ?3`;
    const result = changeUnits(db, scope.user, ids, limits, (row, members) => {
      const stored = this.#d.store.user(scope.user).checkedMembers(members);
      if (!stored) return "malformed";
      const params: [string, string, number] = [scope.user, JSON.stringify(members), members.length + 1];
      const sizes = db.query<{ bytes: number }, typeof params>(`SELECT ${linkBytes} AS bytes ${seek}`).all(...params);
      if (!sizes.length && scope.session === undefined) {
        if (row.tap?.startsWith("desk:")) return null;
        // Native edits have an explicit tap. A turn group is atomic in the fold.
        // A recurring unlinked owner hash alone cannot prove an operation.
        if (row.chat !== null && row.tap === null && members.length > 1) return null;
        if (stored.some((c) => c.job !== stored[0]!.job || c.reality !== stored[0]!.reality)) return null;
        return [members];
      }
      if (sizes.length !== members.length) return null;
      room -= sizes.reduce((total, r) => total + r.bytes, 0);
      if (room < 0) return "oversize";
      const links = db.query<ChangeLink & { talk: string }, typeof params>(
        `SELECT talk, change, tool, call, invocation, target, at ${seek}`).all(...params);
      // Pre-invocation links can prove one call only when the entire unit
      // agrees on its thread, tool, call and owning chat.
      if (links.every(l => l.invocation === null && l.target === null && l.talk === links[0]?.talk &&
          l.call === links[0]?.call && l.tool === links[0]?.tool)) {
        const chat = row.chat ?? this.#d.store.user(scope.user).turn(row.turn)?.chat;
        const thread = this.scopeOf(scope.user, links[0]!.talk);
        if (chat && thread && (!thread.chat || thread.chat === chat)) {
          for (const link of links) { link.target = chat; link.invocation = link.call; }
        }
      }
      const target = links[0]?.target;
      const journal = row.tap?.startsWith("desk:");
      if (!target || (!journal && scope.chat !== undefined && target !== scope.chat) ||
          (row.chat !== null ? row.chat !== target : !db.query("SELECT 1 FROM turn WHERE user = ? AND id = ? AND chat = ?").get(scope.user, row.turn, target)) ||
          !db.query("SELECT 1 FROM chat WHERE user = ? AND id = ? AND deleted IS NULL").get(scope.user, target) ||
          new Set(links.map((r) => r.change)).size !== members.length ||
          links.some((r) => !r.invocation || !r.tool || !r.call || r.target !== target)) return null;
      if (journal && this.desk.proves(scope.user, target, row.tap!, stored, links, effects)) {
        for (const member of members) journals.add(member);
      } else if (journal || links.some(l => deskTool(l.tool))) {
        // A single verified desk receipt remains reversible after retirement of its journal.
        const first = links[0]!;
        if (!deskTool(first.tool) || links.some(l => l.talk !== first.talk || l.invocation !== first.invocation ||
            l.call !== first.call || l.tool !== first.tool)) return null;
      }
      const byId = new Map(stored.map((c) => [c.id, c]));
      const calls = Map.groupBy(links, (link) => JSON.stringify([link.talk, link.invocation]));
      for (const call of calls.values()) {
        const first = byId.get(call[0]!.change)!;
        if (call.some((link) => link.call !== call[0]!.call || link.tool !== call[0]!.tool ||
            byId.get(link.change)?.job !== first.job || byId.get(link.change)?.reality !== first.reality)) return null;
      }
      if (scope.session !== undefined && links.some((link) => selected.has(link.change) && link.talk !== scope.session)) return null;
      origins.push(...links);
      if (row.chat !== null && row.tap !== null) {
        if (links.some((link) => link.talk !== links[0]!.talk) ||
            stored.some((c) => c.job !== stored[0]!.job || c.reality !== stored[0]!.reality)) return null;
        return [members];
      }
      // A turn group is also the fold's atomic unit. It cannot be subdivided.
      if (row.chat === null && calls.size !== 1) return null;
      return [...calls.values()].map((group) => group.map((link) => link.change));
    });
    return { ...result, origins, journals };
  }

  /**
   * Journaled groups have their own atomic reversal. Native changes share the original write. A change taken back
   * already, by an earlier one of these or before, records nothing. A job's Undo and Undo all take this road.
   */
  async undoAll(user: string, changes: readonly number[], authorize?: (id: number) => boolean, limits: ChangeLimits = defaultLimits, signal?: AbortSignal, source?: DeskSource): Promise<{ changes: readonly { id: number }[]; left: readonly Report[] }> {
    const s = this.#d.store.user(user);
    signal?.throwIfAborted();
    if (changes.length > limits.members) return { changes: [], left: [{ code: "not_reversible" }] };
    const visited = new Set<number>();
    const recorded: { id: number }[] = [];
    const left: Report[] = [];
    const { rows, units, deferred, journals } = this.#units({ user }, [...changes], limits);
    const refuse = { changes: [], left: [{ code: "not_reversible" }] };
    if (deferred.size || changes.some(id => !rows.has(id) || !units.has(id))) return refuse;
    const selected = new Set(units.values());
    for (const unit of selected) {
      if (unit.issue || (authorize && !unit.members.every(authorize))) return refuse;
    }
    // A small edit can restore a much larger value. Check the generated inverses
    // for a multi-edit job before settling even the first journal group.
    if (source?.kind === "job" && selected.size > 1) {
      let { bytes, members } = limits;
      const stamps = new Map<string, string>();
      for (const unit of selected) {
        const first = unit.members[0]!;
        const chat = rows.get(first)?.chat;
        if (!chat || unit.undone || s.change(first)?.job !== null) continue;
        signal?.throwIfAborted();
        const stamp = stamps.get(chat) ?? s.undoStamp(chat);
        stamps.set(chat, stamp);
        const preview = await this.#d.store.readChanges(user, { kind: "undo", chat, members: unit.members, limits }).catch(() => null);
        signal?.throwIfAborted();
        if (preview?.kind !== "undo" || preview.plan.stamp !== stamp ||
            preview.plan.left.some(r => r.values?.reason === "oversize")) return refuse;
        members -= preview.plan.inputs.length;
        bytes -= Buffer.byteLength(JSON.stringify({ inputs: preview.plan.inputs, outcomes: preview.plan.outcomes }));
        if (members < 0 || bytes < 0) return refuse;
      }
      for (const [chat, stamp] of stamps) if (s.undoStamp(chat) !== stamp) return refuse;
    }
    for (const id of changes) {
      if (visited.has(id)) continue;
      const row = rows.get(id);
      if (!row?.tap || !journals.has(id)) continue;
      const unit = units.get(id);
      visited.add(id);
      if (!row.chat || !unit || unit.issue || (authorize && !unit.members.every(authorize))) {
        left.push({ code: "not_reversible" });
        continue;
      }
      for (const member of unit.members) visited.add(member);
      if (unit.undone) continue;
      try {
        const result = await this.desk.reverse(user, row.chat, row.tap, source ?? { kind: "change", change: id }, limits, signal, authorize);
        recorded.push(...result.changes);
      } catch {
        signal?.throwIfAborted();
        left.push({ code: "changed_since" });
      }
    }
    if (changes.every(id => visited.has(id))) return { changes: recorded, left };
    return await this.#d.writes.run(() => {
      signal?.throwIfAborted();
      for (const change of changes) {
        if (visited.has(change)) continue;
        const { journals, units } = this.#units({ user }, [change], limits);
        const unit = units.get(change);
        if (journals.has(change) || !unit || unit.issue || (authorize && !unit.members.every(authorize))) {
          left.push({ code: "not_reversible" });
          continue;
        }
        for (const id of unit.members) visited.add(id);
        if (unit.undone) continue;
        const done = s.undo(change, "player", limits);
        recorded.push(...done.changes);
        left.push(...done.left);
      }
      signal?.throwIfAborted();
      return { changes: recorded, left };
    }, "undoing changes an agent of his made");
  }
}
