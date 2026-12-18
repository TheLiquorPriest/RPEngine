// PLAN §3. Transactional tool origins and atomic reversal for both generations of receipts.
import type { Log } from "rp-harness/contracts";
import type { RunScope } from "../app/host-contracts";
import type { TreeFiles } from "../tree";
import type { PgDb, PgTx } from "../app";
import { DeskEffects, deskTool, type DeskSource } from "./desk-effects";
import { changeUnits, type ChangeLimits, type ChangeUnit } from "../store/change-units";
import { pgBigintArray } from "../store/pg-sql";
import { portTexts, readConfig } from "../app/config-read";
import { ASSISTANT_AGENT, CHANGE_SETTINGS } from "../assistant/settings";
import type { Report, Store } from "../store";
import type { Writes } from "./kv";
const defaultLimits = { members: CHANGE_SETTINGS.members.default, bytes: CHANGE_SETTINGS.bytes.default };
const linkBytes = `octet_length("user") + octet_length(talk) + octet_length(tool) + octet_length(call)
  + coalesce(octet_length(invocation), 0) + coalesce(octet_length(target), 0)`;

interface ChangeLink {
  change: number;
  tool: string;
  call: string;
  invocation: string | null;
  target: string | null;
  at: number;
}

interface ReceiptDeps { db: PgDb; writes: Writes; store: Store; log: Log; files: TreeFiles; now(): number }

export class ChangeReceipts {
  readonly #d: ReceiptDeps;
  readonly desk: DeskEffects;
  constructor(deps: ReceiptDeps) {
    this.#d = deps;
    this.desk = new DeskEffects(deps.store, {
      current: scope => this.#authority(scope),
      keep: (db, origin, chat, ids, signal) => this.#keep(db, origin.scope, origin.tool, origin.call, origin.admission.invocation, ids, undefined, signal, chat),
      unit: async (user, id, limits, effects) => (await this.#units({ user }, [id], limits, effects)).units.get(id),
      limits: scope => this.limits(scope),
    });
    deps.store.ownerUnit = async (user, id, limits = defaultLimits) => {
      const { journals, units } = await this.#units({ user }, [id], limits);
      // The synchronous legacy writer cannot settle a journaled group.
      return journals.has(id) ? undefined : units.get(id);
    };
  }

  /** The thread of that id of the user's, as RPH keeps it; null where he has none. */
  async scopeOf(user: string, id: string): Promise<RunScope | null> {
    const row = await this.#d.db.get<{ chat: string | null }>('SELECT chat FROM talk WHERE "user" = $1 AND id = $2', [user, id]);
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

  async #authority(scope: RunScope): Promise<{ job: string | null } | null> {
    const db = this.#d.db;
    if (scope.turn !== undefined || (scope.chat !== undefined &&
        !(await db.get('SELECT 1 FROM chat WHERE "user" = $1 AND id = $2 AND deleted IS NULL', [scope.user, scope.chat])))) return null;
    const thread = await this.scopeOf(scope.user, scope.session);
    const owned = await db.get<{ job: string; live: boolean }>(`SELECT o.job,
      (j.chat = $3 AND j.turn IS NULL AND j.ended IS NULL AND j.state IN ('running', 'asking') AND j.value IS NOT NULL) AS live
      FROM own_job o LEFT JOIN job j ON j."user" = o."user" AND j.id = o.job WHERE o."user" = $1 AND o.session = $2`,
      [scope.user, scope.session, scope.chat ?? ""],
    );
    if (thread) return !owned && thread.chat === scope.chat ? { job: null } : null;
    return owned?.live ? { job: owned.job } : null;
  }

  /** The writer calls this in its existing transaction. A change cannot silently
   * move to a new call on a duplicate id. Keep the target of an explicitly named
   * chat even for a thread of no chat. */
  async keepChanges(db: PgTx, scope: RunScope, tool: string, call: string, invocation: string, ids: readonly number[], receipt?: (db: PgTx) => Promise<undefined> | undefined, signal?: AbortSignal): Promise<void> {
    if (deskTool(tool)) throw new Error("talk_change.scope");
    await this.#keep(db, scope, tool, call, invocation, ids, receipt, signal, scope.chat);
  }

  /** A Chord call has already been resolved to an installed catalog seat. Standing
   * seats and new jobs need no synthetic Assistant thread in the old talk table. */
  async keepHostChanges(db: PgTx, scope: RunScope, tool: string, call: string, invocation: string,
      ids: readonly number[], signal: AbortSignal, destination?: string, job?: string): Promise<void> {
    await this.#keep(db, scope, tool, call, invocation, ids, undefined, signal, destination, true, job);
  }

  async #keep(db: PgTx, scope: RunScope, tool: string, call: string, invocation: string, ids: readonly number[], receipt: ((db: PgTx) => Promise<undefined> | undefined) | undefined, signal: AbortSignal | undefined, destination: string | undefined, host = false, job?: string): Promise<void> {
    signal?.throwIfAborted();
    if (!db.inTransaction || !invocation || !tool || !call) throw new Error("talk_change");
    let authority = await this.#authority(scope);
    if (!authority && host && !(await this.scopeOf(scope.user, scope.session)) &&
        !(await db.get('SELECT 1 FROM own_job WHERE "user"=$1 AND session=$2', [scope.user, scope.session]))) {
      // A company job can be started by the world as well as by the player.
      // Bind the catalog identity to the same live job inside the writer's transaction.
      if (job === undefined) authority = { job: null };
      else if (await db.get(`SELECT 1 FROM job WHERE "user"=$1 AND id=$2 AND chat=$3 AND turn IS NULL AND ended IS NULL
          AND state='running' AND public.rpe_try_jsonb(value)#>>'{scope,session}'=$4`,
        [scope.user, job, scope.chat ?? "", scope.session])) authority = { job };
    }
    if (!authority || (job !== undefined && authority.job !== job)) throw new Error("talk_change.scope");
    const at = this.#d.now();
    for (const id of new Set(ids)) {
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error("talk_change.id");
      const target = await db.get<{ chat: string }>(`SELECT h.id AS chat FROM change c
        LEFT JOIN turn t ON t."user" = c."user" AND t.id = c.turn
        JOIN chat h ON h."user" = c."user" AND h.id = coalesce(c.chat, t.chat) AND h.deleted IS NULL
        WHERE c."user" = $1 AND c.id = $2 AND (c.chat IS NULL) = (c.turn <> '') AND (c.job IS NULL OR c.job = $3)`,
        [scope.user, id, authority.job],
      );
      if (!target?.chat || (destination !== undefined && target.chat !== destination)) throw new Error("talk_change.target");
      if (await db.get(`SELECT 1 FROM talk_change WHERE "user" = $1 AND talk = $2 AND change = $3
        AND tool = $4 AND call = $5 AND invocation = $6 AND target = $7`,
        [scope.user, scope.session, id, tool, call, invocation, target.chat])) continue;
      if (await db.get('SELECT 1 FROM talk_change WHERE "user" = $1 AND change = $2 LIMIT 1', [scope.user, id])) throw new Error("talk_change.origin");
      await db.run(
        'INSERT INTO talk_change ("user", talk, change, tool, call, at, invocation, target) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [scope.user, scope.session, id, tool, call, at, invocation, target.chat],
      );
    }
    signal?.throwIfAborted();
    if (receipt) await receipt(db);
    signal?.throwIfAborted();
  }

  async jobUnits(user: string, ids: number[], limits: ChangeLimits) {
    return await this.#units({ user }, ids, limits);
  }

  async #units(scope: RunScope | { user: string; session?: undefined; chat?: undefined }, ids: number[], limits: ChangeLimits, effects?: import("./effects").EffectService) {
    const db = this.#d.db;
    const journals = new Set<number>();
    const origins: ChangeLink[] = [];
    const selected = new Set(ids);
    let room = limits.bytes;
    const result = await changeUnits(db, scope.user, ids, limits);
    const units = new Map<number, ChangeUnit>();
    const deferred = new Set(result.deferred);
    const seen = new Map<number, ChangeUnit>();
    const seek = `FROM talk_change WHERE "user" = $1 AND change = ANY(${pgBigintArray("$2")}) LIMIT $3`;

    for (const [id, unit] of result.units) {
      if (seen.has(id)) { units.set(id, seen.get(id)!); continue; }
      if (unit.issue) { units.set(id, unit); continue; }
      const row = result.rows.get(id);
      if (!row) { units.set(id, unit); continue; }
      const members = unit.members;
      const stored = await this.#d.store.user(scope.user).checkedMembers(members);
      if (!stored) {
        const m: ChangeUnit = { members: [], undone: false, issue: "malformed" };
        for (const mid of members) seen.set(mid, m);
        units.set(id, m);
        continue;
      }
      const params = [scope.user, JSON.stringify(members), members.length + 1];
      const sizes = await db.all<{ bytes: number }>(`SELECT ${linkBytes} AS bytes ${seek}`, params);
      if (!sizes.length && scope.session === undefined) {
        if (row.tap?.startsWith("desk:") || (row.chat !== null && row.tap === null && members.length > 1) ||
            stored.some((c) => c.job !== stored[0]!.job || c.reality !== stored[0]!.reality)) {
          const u: ChangeUnit = { members: [], undone: false, issue: "uncertain" };
          for (const mid of members) seen.set(mid, u);
          units.set(id, u);
          continue;
        }
        for (const mid of members) seen.set(mid, unit);
        units.set(id, unit);
        continue;
      }
      if (sizes.length !== members.length) {
        const u: ChangeUnit = { members: [], undone: false, issue: "uncertain" };
        for (const mid of members) seen.set(mid, u);
        units.set(id, u);
        continue;
      }
      room -= sizes.reduce((total, r) => total + r.bytes, 0);
      if (room < 0) {
        const u: ChangeUnit = { members: [], undone: false, issue: "oversize" };
        for (const mid of members) seen.set(mid, u);
        units.set(id, u);
        continue;
      }
      const links = await db.all<ChangeLink & { talk: string }>(`SELECT talk, change, tool, call, invocation, target, at ${seek}`, params);
      if (links.every(l => l.invocation === null && l.target === null && l.talk === links[0]?.talk &&
          l.call === links[0]?.call && l.tool === links[0]?.tool)) {
        const chat = row.chat ?? (await this.#d.store.user(scope.user).turn(row.turn))?.chat;
        const thread = await this.scopeOf(scope.user, links[0]!.talk);
        if (chat && thread && (!thread.chat || thread.chat === chat)) {
          for (const link of links) { link.target = chat; link.invocation = link.call; }
        }
      }
      const target = links[0]?.target;
      const journal = row.tap?.startsWith("desk:");
      if (!target || (!journal && scope.chat !== undefined && target !== scope.chat) ||
          (row.chat !== null ? row.chat !== target : !(await db.get('SELECT 1 FROM turn WHERE "user" = $1 AND id = $2 AND chat = $3', [scope.user, row.turn, target]))) ||
          !(await db.get('SELECT 1 FROM chat WHERE "user" = $1 AND id = $2 AND deleted IS NULL', [scope.user, target])) ||
          new Set(links.map((r) => r.change)).size !== members.length ||
          links.some((r) => !r.invocation || !r.tool || !r.call || r.target !== target)) {
        const u: ChangeUnit = { members: [], undone: false, issue: "uncertain" };
        for (const mid of members) seen.set(mid, u);
        units.set(id, u);
        continue;
      }
      if (journal && await this.desk.proves(scope.user, target, row.tap!, stored, links, effects)) {
        for (const member of members) journals.add(member);
      } else if (journal || links.some(l => deskTool(l.tool))) {
        const first = links[0]!;
        if (!deskTool(first.tool) || links.some(l => l.talk !== first.talk || l.invocation !== first.invocation ||
            l.call !== first.call || l.tool !== first.tool)) {
          const u: ChangeUnit = { members: [], undone: false, issue: "uncertain" };
          for (const mid of members) seen.set(mid, u);
          units.set(id, u);
          continue;
        }
      }
      const byId = new Map(stored.map((c) => [c.id, c]));
      const calls = Map.groupBy(links, (link) => JSON.stringify([link.talk, link.invocation]));
      let invalid = false;
      for (const call of calls.values()) {
        const first = byId.get(call[0]!.change)!;
        if (call.some((link) => link.call !== call[0]!.call || link.tool !== call[0]!.tool ||
            byId.get(link.change)?.job !== first.job || byId.get(link.change)?.reality !== first.reality)) invalid = true;
      }
      if (invalid || (scope.session !== undefined && links.some((link) => selected.has(link.change) && link.talk !== scope.session)) ||
          (row.chat !== null && row.tap !== null && (links.some((link) => link.talk !== links[0]!.talk) ||
            stored.some((c) => c.job !== stored[0]!.job || c.reality !== stored[0]!.reality))) ||
          (row.chat === null && calls.size !== 1)) {
        const u: ChangeUnit = { members: [], undone: false, issue: "uncertain" };
        for (const mid of members) seen.set(mid, u);
        units.set(id, u);
        continue;
      }
      origins.push(...links);
      if (row.chat !== null && row.tap !== null) {
        for (const mid of members) seen.set(mid, unit);
        units.set(id, unit);
      } else {
        for (const call of calls.values()) {
          const group = call.map((link) => link.change);
          const part: ChangeUnit = { members: group, undone: unit.undone };
          for (const mid of group) seen.set(mid, part);
        }
        units.set(id, seen.get(id) ?? unit);
      }
    }
    return { rows: result.rows, units, deferred, origins, journals };
  }

  /**
   * Journaled groups have their own atomic reversal. Native changes share the original write. A change taken back
   * already, by an earlier one of these or before, records nothing. A job's Undo and Undo all take this road.
   */
  async undoAll(user: string, changes: readonly number[], authorize?: (id: number) => Promise<boolean> | boolean, limits: ChangeLimits = defaultLimits, signal?: AbortSignal, source?: DeskSource): Promise<{ changes: readonly { id: number }[]; left: readonly Report[] }> {
    const s = this.#d.store.user(user);
    signal?.throwIfAborted();
    if (changes.length > limits.members) return { changes: [], left: [{ code: "not_reversible" }] };
    const visited = new Set<number>();
    const recorded: { id: number }[] = [];
    const left: Report[] = [];
    const { rows, units, deferred, journals } = await this.#units({ user }, [...changes], limits);
    const refuse = { changes: [], left: [{ code: "not_reversible" }] };
    if (deferred.size || changes.some(id => !rows.has(id) || !units.has(id))) return refuse;
    const selected = new Set(units.values());
    const allowed = async (members: readonly number[]) => {
      if (!authorize) return true;
      for (const member of members) if (!(await authorize(member))) return false;
      return true;
    };
    for (const unit of selected) {
      if (unit.issue || !(await allowed(unit.members))) return refuse;
    }
    // A small edit can restore a much larger value. Check the generated inverses
    // for a multi-edit job before settling even the first journal group.
    if (source?.kind === "job" && selected.size > 1) {
      let { bytes, members } = limits;
      const stamps = new Map<string, string>();
      for (const unit of selected) {
        const first = unit.members[0]!;
        const chat = rows.get(first)?.chat;
        if (!chat || unit.undone || (await s.change(first))?.job !== null) continue;
        signal?.throwIfAborted();
        const stamp = stamps.get(chat) ?? await s.undoStamp(chat);
        stamps.set(chat, stamp);
        const preview = await this.#d.store.readChanges(user, { kind: "undo", chat, members: unit.members, limits }).catch(() => null);
        signal?.throwIfAborted();
        if (preview?.kind !== "undo" || preview.plan.stamp !== stamp ||
            preview.plan.left.some(r => r.values?.reason === "oversize")) return refuse;
        members -= preview.plan.inputs.length;
        bytes -= Buffer.byteLength(JSON.stringify({ inputs: preview.plan.inputs, outcomes: preview.plan.outcomes }));
        if (members < 0 || bytes < 0) return refuse;
      }
      for (const [chat, stamp] of stamps) if ((await s.undoStamp(chat)) !== stamp) return refuse;
    }
    for (const id of changes) {
      if (visited.has(id)) continue;
      const row = rows.get(id);
      if (!row?.tap || !journals.has(id)) continue;
      const unit = units.get(id);
      visited.add(id);
      if (!row.chat || !unit || unit.issue || !(await allowed(unit.members))) {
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
    return await this.#d.writes.run(async () => {
      signal?.throwIfAborted();
      for (const change of changes) {
        if (visited.has(change)) continue;
        const { journals, units } = await this.#units({ user }, [change], limits);
        const unit = units.get(change);
        if (journals.has(change) || !unit || unit.issue || !(await allowed(unit.members))) {
          left.push({ code: "not_reversible" });
          continue;
        }
        for (const id of unit.members) visited.add(id);
        if (unit.undone) continue;
        const done = await s.undo(change, "player", limits);
        recorded.push(...done.changes);
        left.push(...done.left);
      }
      signal?.throwIfAborted();
      return { changes: recorded, left };
    }, "undoing changes an agent of his made");
  }
}
