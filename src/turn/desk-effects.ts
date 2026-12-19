// The producer authenticates the checkpoint and the chosen destination independently.
// Only the connection installed at composition can turn a request into a writer.
import type { PgDb, PgQueryable, PgTx } from "../app";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { DeskResult as ToolResult, EffectIntent, Receipt, Ref, RunScope, ToolAdmission, ToolCtx } from "../app/host-contracts";
import { isRecord } from "../shared/json";
import type { ChangeRow, Report, Store } from "../store";
import { TAP, type ChangeLimits, type ChangeUnit } from "../store/change-units";
import { sceneOf } from "../store/realities";
import type { OwnerEdited } from "../play/owner-edits";
import { type ChangeSet, type Command, type EffectOutcome, type EffectService, reversalArgs } from "./effects";
import { digest, encode, requireEvidence, same } from "./evidence/scope";

export const deskTool = (tool: string) => ["gm_edit", "gm_routine_change", "gm_time", "gm_marker", "gm_edit_undo"].includes(tool);

interface Invocation {
  scope: RunScope;
  run: string;
  call: string;
  tool: string;
  admission: ToolAdmission;
  args: JsonObject;
}
export type DeskSource =
  | { kind: "gm" }
  | { kind: "thread"; scope: RunScope }
  | { kind: "job"; scope: RunScope; job: string }
  | { kind: "change"; change: number };

export interface DeskExecution {
  target: Ref;
  command: Command;
  effects: EffectService;
  stamp: string;
  reality: string;
  version?: Receipt;
  current(): boolean;
  receipt?: Receipt;
  answer?(edit: string, ids: number[], advice: Advice): ToolResult;
}

type Request = { user: string; chat: string; execution?: DeskExecution } & (
  | { invocation: Invocation; group?: string; source?: never }
  | { source: DeskSource; group: string; invocation?: never }
);
interface Binding {
  execution?: DeskExecution;
  effects: EffectService;
  mode: "paired" | "local";
  intent: EffectIntent;
  stamp: string;
  // The admitted original version, including for a retry after reversal.
  version?: Receipt;
}
export interface DeskAuthority {
  bind(db: PgDb | PgQueryable, request: Readonly<Request>): Binding | undefined;
  history(db: PgDb | PgQueryable, user: string, chat: string): EffectService | undefined;
}

export type DeskUndo = (user: string, chat: string, edit: string) => Promise<boolean>;
type Advice = { words: string; reports: string[] };
export interface DeskWrite {
  describe?(advised: Report[]): Advice;
  answer?: DeskExecution["answer"];
  authorize(user: string, chat: string): Promise<void>;
  ids: number[];
  replayed: boolean;
  undo: DeskUndo;
  record(user: string, chat: string, warm: () => Promise<void>, write: () => Promise<OwnerEdited & { changes: ChangeRow[] }> | (OwnerEdited & { changes: ChangeRow[] })): Promise<OwnerEdited>;
}

interface Link {
  talk: string;
  call: string;
  tool: string;
  target: string | null;
  invocation: string | null;
}
interface Hooks {
  current(scope: RunScope): Promise<{ job: string | null } | null> | { job: string | null } | null;
  keep(db: PgTx, origin: Invocation, chat: string, ids: number[], signal: AbortSignal): Promise<void> | void;
  unit(user: string, id: number, limits: ChangeLimits, effects?: EffectService): Promise<ChangeUnit | undefined> | ChangeUnit | undefined;
  limits(scope: RunScope): Promise<ChangeLimits>;
}

function changeRef(space: string, row: ChangeRow): Ref {
  return { space, kind: "change", id: String(row.id), rev: String(row.ord), digest: digest(row) };
}

function disposition(binding: Binding, changes: ChangeRow[], original: JsonValue, result: JsonObject,
  edit: string, advice: Advice = { words: "", reports: [] }): ChangeSet {
  const { effects, stamp, intent } = binding;
  const space = effects.evidence.scope.path.space;
  const refs = changes.map(row => changeRef(space, row));
  const rev = String(changes.at(-1)!.id);
  const target = binding.execution?.target;
  if (target) {
    // Pi closes one immutable destination. Keep the exact ordered row versions
    // private to the journal and bind their digest into the prior head proof.
    const answer = binding.execution?.answer?.(edit, changes.map(c => c.id), advice);
    requireEvidence(answer && !answer.error && !answer.receipts && !answer.sources);
    const saved: JsonValue = JSON.parse(encode(answer));
    return {
      state: "committed", changes: [target], destinationRef: target, original, resultRefs: [],
      result: { ...result, answer: saved, members: refs.map(r => ({ ...r })) },
      prior: [{ space, kind: "head", id: effects.evidence.scope.chat!, rev: digest(stamp), digest: digest([original, refs, saved]) }],
    };
  }
  return {
    state: "committed", changes: refs, original, result, resultRefs: [],
    prior: [{ space, kind: "head", id: effects.evidence.scope.chat!, rev: digest(stamp), digest: digest(original) }],
    destinationRef: { space, kind: "desk", id: intent.target, rev, digest: digest(refs) },
  };
}

function rowRefs(refs: JsonValue | undefined): refs is (Ref & JsonObject)[] {
  return Array.isArray(refs) && !!refs.length && refs.every(r => isRecord(r) && r.kind === "change"
    && typeof r.id === "string" && Number.isSafeInteger(Number(r.id)) && Number(r.id) > 0
    && typeof r.space === "string" && typeof r.rev === "string" && typeof r.digest === "string");
}

export function deskMembers({ receipt, original, result }: EffectOutcome) {
  if (!isRecord(result) || !Object.hasOwn(result, "members")) return receipt.changes;
  const refs = result.members;
  requireEvidence(rowRefs(refs) && same(receipt.changes, [receipt.destinationRef]) && receipt.prior.length === 1
    && receipt.prior[0]?.digest === digest([original, refs, result.answer]), "conflict");
  return refs;
}

// Only a structured answer saved in the same transaction as the exact
// destination and row versions can be returned on a closed Pi invocation.
export function deskAnswer(outcome: EffectOutcome): ToolResult {
  const { receipt, result } = outcome;
  requireEvidence(receipt.state === "committed" && isRecord(result) && rowRefs(result.members) && deskMembers(outcome).length);
  const answer = result.answer;
  requireEvidence(isRecord(answer) && Array.isArray(answer.content) && isRecord(answer.data) && isRecord(answer.details)
    && Object.keys(answer).every(k => ["content", "data", "details"].includes(k)), "unresolved");
  const content = answer.content.map((part): NonNullable<ToolResult["content"]>[number] => {
    requireEvidence(isRecord(part) && part.type === "text" && typeof part.text === "string", "unresolved");
    return { type: "text", text: part.text };
  });
  return structuredClone({ content, data: answer.data, details: answer.details, receipts: [receipt] });
}

function advised(value: unknown): value is Report[] {
  return Array.isArray(value) && value.every(r => isRecord(r) && typeof r.code === "string" && (r.values === undefined || isRecord(r.values)));
}

export class DeskEffects {
  #authority?: DeskAuthority;
  constructor(private readonly store: Store, private readonly hooks: Hooks) {}

  connect(authority: DeskAuthority): void {
    requireEvidence(!this.#authority);
    this.#authority = authority;
  }

  async #bind(request: Request): Promise<Binding> {
    const { user, chat, invocation: origin, group } = request;
    const db = this.store.db;
    if (group !== undefined) requireEvidence(group.startsWith("desk:") && group.length > 5, "absent_reverse");
    if (origin) requireEvidence(origin.admission.intents.some(i => i.target === (group ?? chat) && i.kind === origin.tool), "forbidden");
    const { execution } = request;
    if (execution) requireEvidence(origin && execution.current() && execution.command.mode === "paired"
      && execution.command.action === origin.tool && execution.stamp === await this.store.user(user).undoStamp(chat), "stale");
    const binding = execution ? { effects: execution.effects, mode: execution.command.mode, stamp: execution.stamp,
      intent: execution.command.intent, version: execution.version } : this.#authority?.bind(db, structuredClone(request));
    requireEvidence(binding && binding.effects.evidence.db === db, "forbidden");
    const { effects, intent, version } = binding;
    requireEvidence((binding.mode === "paired" || binding.mode === "local") && Number.isSafeInteger(intent.index) && intent.index >= 0);
    const target = effects.evidence.scope;
    requireEvidence(target.user === user && target.chat === chat && !!(await this.store.user(user).undoStamp(chat))
      && same(intent.basis.scope, target.path) && intent.actor === target.principal && intent.target === (group ?? chat)
      && (group ? version?.undoGroup === group : !version) && intent.kind === (origin?.tool ?? "gm_edit_undo"), "forbidden");
    if (origin) {
      const { scope, run, tool, args, admission: a } = origin;
      const current = await this.hooks.current(scope);
      requireEvidence(current && scope.user === user && scope.turn === undefined && deskTool(tool)
        && (tool === "gm_edit_undo") === !!group && (!group || args.edit === group)
        && (args.chat === undefined ? scope.chat === chat : args.chat === chat)
        && a.scope.user === user && a.scope.chat === scope.chat && a.scope.session === scope.session && a.scope.turn === undefined
        && a.scope.host === target.host && a.scope.principal === target.principal && a.scope.generation === target.generation
        && a.work.run === run && a.work.session === scope.session && (a.work.job ?? null) === current.job
        && a.work.talk === (current.job === null ? scope.session : undefined)
        && a.invocation && a.op === intent.op && a.intents.filter(i => i.index === intent.index).length === 1 && a.intents.some(i => same(i, intent))
        && same(a.work, intent.origin) && same(a.basis, intent.basis), "forbidden");
      effects.evidence.bounded(origin);
      if (current.job !== null) {
        requireEvidence((await this.#job(user, scope.session, effects.evidence.host.bytes))?.job === current.job, "stale");
      }
    }
    return { effects, execution, ...structuredClone({ mode: binding.mode, stamp: binding.stamp, intent, version }) };
  }

  async #locked(request: Request, first: Binding, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const now = await this.#bind(request);
    requireEvidence(now.effects === first.effects && same(now.intent, first.intent) && now.mode === first.mode
      && same(now.version, first.version) && first.stamp && now.stamp === first.stamp
      && first.stamp === await this.store.user(request.user).undoStamp(request.chat), "stale");
    signal?.throwIfAborted();
  }

  async #dispatch(binding: Binding, args: JsonValue, signal: AbortSignal | undefined,
    commit: (command: Command) => Promise<EffectOutcome>) {
    const { effects, mode, intent } = binding;
    const execution = binding.execution;
    const command = execution?.command ?? { intent, mode, action: intent.kind, args };
    if (execution) {
      requireEvidence(!execution.receipt && execution.current(), "forbidden");
    } else {
      const reserved = await effects.reserveIntent(command, signal);
      if (!reserved.reserved) return { replayed: true, outcome: reserved.outcome };
    }
    try {
      const outcome = await commit(command);
      if (execution) execution.receipt = outcome.receipt;
      return { replayed: false, outcome };
    } catch (error) {
      // Only this invocation won the reservation. Never repeat its domain write.
      const known = await effects.receipt(intent.op, intent.index);
      if (known?.receipt.state === "committed" || known?.receipt.state === "placed") {
        if (execution) execution.receipt = known.receipt;
        return { replayed: false, outcome: known };
      }
      if (known?.receipt.state === "pending") {
        await effects.abort(intent.op, intent.index, signal?.aborted ? "cancelled" : "refused");
        if (mode === "paired") await effects.recover(intent.op, intent.index).catch(() => undefined);
      }
      throw error;
    }
  }

  call(ctx: ToolCtx, tool: string, chat: string, args: JsonObject, execution?: DeskExecution): DeskWrite {
    const { admission, signal, callId, run } = ctx;
    const scope = structuredClone(ctx.scope);
    signal.throwIfAborted();
    requireEvidence(admission && (execution || this.#authority), "forbidden");
    const origin = structuredClone({ scope, run, call: callId, tool, admission, args });
    const user = scope.user;
    const request = { user, chat, invocation: origin, execution };
    let bound: Promise<Binding> | undefined;
    const authorize = (owner: string, to: string) => {
      signal.throwIfAborted();
      requireEvidence(owner === user && to === chat && tool !== "gm_edit_undo");
      return bound ??= this.#bind(request);
    };
    const desk: DeskWrite = {
      async authorize(owner, to) { await authorize(owner, to); },
      ids: [], replayed: false,
      undo: async (owner, to, group) => {
        requireEvidence(owner === user && to === chat && group === origin.args.edit);
        if (execution) execution.answer = desk.answer;
        const done = await this.#reverse({ ...request, group }, await this.hooks.limits(scope), signal);
        desk.replayed = done.replayed;
        desk.ids = done.changes.map(c => c.id);
        return done.changes.length > 0;
      },
      record: async (owner, to, warm, write) => {
        const binding = await authorize(owner, to);
        const { effects, intent } = binding;
        const limits = await this.hooks.limits(scope);
        const { invocation, parent } = origin.admission;
        const canonical = { chat, tool, invocation, parent: parent ?? null, args: origin.args };
        const { outcome, replayed } = await this.#dispatch(binding, canonical, signal, async command => {
          signal.throwIfAborted();
          await warm();
          return effects.commitEffect(command, async db => {
            await this.#locked(request, binding, signal);
            const reality = sceneOf((await this.store.user(user).headState(chat)).state);
            requireEvidence(reality === (execution?.reality ?? intent.basis.scope.reality), "stale");
            signal.throwIfAborted();
            const { undo, advised, changes } = await write();
            if (!undo) return { state: "refused", changes: [], prior: [], resultRefs: [], original: null, result: null };
            const ids = changes.map(c => c.id);
            effects.evidence.bounded(changes, ids.length);
            requireEvidence(ids.length && ids.length <= limits.members && Buffer.byteLength(encode(changes)) <= limits.bytes
              && changes.every(c => c.applied && c.chat === chat && c.turn === "" && c.job === null && c.reality === reality
                && isRecord(c.cite) && c.cite.tap === undo), "conflict");
            const stored = await this.store.user(user).checkedMembers(ids);
            requireEvidence(stored && same(stored, changes), "conflict");
            await this.hooks.keep(db, origin, chat, ids, signal);
            const original = { chat, session: scope.session, from: scope.chat ?? null, job: intent.origin.job ?? null,
              invocation, call: callId, tool, reality, parent: parent ?? null };
            if (execution) execution.answer = desk.answer;
            return { ...disposition(binding, changes, original, { undo, advised: advised.map(r => ({ ...r })) }, undo, desk.describe?.(advised)),
              unit: { group: undo, ord: ids[0]! } };
          }, signal);
        });
        desk.replayed = replayed;
        const { receipt, result } = outcome;
        if (receipt.state === "refused" && result === null) return { undo: null, advised: [] };
        requireEvidence((receipt.state === "committed" || receipt.state === "placed") && isRecord(result) && typeof result.undo === "string"
          && result.undo === receipt.undoGroup && advised(result.advised) && isRecord(outcome.original)
          && outcome.original.invocation === invocation && outcome.original.call === callId, "unresolved");
        desk.ids = deskMembers(outcome).map(r => Number(r.id));
        if (replayed) {
          const unit = desk.ids.length ? await this.hooks.unit(user, desk.ids[0]!, limits) : undefined;
          requireEvidence(unit && !unit.issue && !unit.undone && same(unit.members, desk.ids), "unresolved");
        }
        return { undo: result.undo, advised: result.advised };
      },
    };
    return desk;
  }

  async #job(user: string, session: string, bytes: number) {
    return await this.store.db.get<{ job: string; chat: string }>(`SELECT o.job, j.chat FROM own_job o
      JOIN job j ON j."user" = o."user" AND j.id = o.job WHERE o."user" = $1 AND o.session = $2 AND j.turn IS NULL
      AND CASE WHEN octet_length(j.value) <= $3 THEN
        CASE WHEN public.rpe_try_jsonb(j.value) IS NOT NULL THEN
          public.rpe_json_text(j.value, 'id') = j.id
          AND public.rpe_try_jsonb(j.value)#>>'{scope,session}' = o.session
          AND public.rpe_try_jsonb(j.value)#>>'{scope,user}' = o."user"
          AND coalesce(public.rpe_try_jsonb(j.value)#>>'{scope,chat}', '') = j.chat
          AND public.rpe_try_jsonb(j.value)#>>'{scope,turn}' IS NULL
          AND public.rpe_json_text(j.value, 'startedBy') = 'user'
          AND public.rpe_json_text(j.value, 'state') = j.state
          AND (j.state NOT IN ('running', 'asking') OR (j.ended IS NULL AND public.rpe_json_text(j.value, 'ended') IS NULL))
        END
      END`,
      [user, session, bytes],
    );
  }

  // Validate the complete tap, including siblings outside the page. The owner rows
  // are immediate, so the originating job lives in the receipt and session link.
  async proves(user: string, chat: string, group: string, rows: ChangeRow[], links: Link[], admitted?: EffectService): Promise<boolean> {
    try {
      const db = this.store.db;
      const effects = admitted ?? this.#authority?.history(db, user, chat);
      if (!effects || effects.evidence.db !== db || effects.evidence.scope.chat !== chat || effects.evidence.user !== user) return false;
      const key = await db.all<{ op: string; idx: number }>(`
        SELECT i.op, i.idx FROM effect_member m JOIN effect_intent i ON i.id = m.intent AND i."user" = m."user" AND i.path = m.path
        WHERE m."user" = $1 AND m.path = $2 AND m.unit = $3 AND octet_length(i.op) <= $4 LIMIT 2`,
        [user, effects.evidence.path, group, effects.evidence.host.bytes],
      );
      if (key.length !== 1) return false;
      const outcome = await effects.receipt(key[0]!.op, key[0]!.idx);
      if (!outcome || !isRecord(outcome.original)) return false;
      const { receipt, original: o } = outcome;
      if (receipt.undoGroup !== group || !["committed", "placed", "reversed"].includes(receipt.state) || o.chat !== chat ||
          !rows.every(row => row.reality === o.reality) ||
          typeof o.session !== "string" || !links.every(l => l.target === chat && l.talk === o.session && l.call === o.call
            && l.tool === o.tool && l.invocation === o.invocation) ||
          !same(deskMembers(outcome), rows.map(c => changeRef(effects.evidence.scope.path.space, c)))) return false;
      const job = await this.#job(user, o.session, effects.evidence.host.bytes);
      const thread = await db.get<{ chat: string | null }>('SELECT chat FROM talk WHERE "user" = $1 AND id = $2', [user, o.session]);
      return o.job === null ? !(await db.get('SELECT 1 FROM own_job WHERE "user" = $1 AND session = $2', [user, o.session])) && !!thread && thread.chat === o.from :
        !thread && !!job && job.job === o.job && job.chat === (o.from ?? "");
    } catch {
      return false;
    }
  }

  readonly undo: DeskUndo = async (user, chat, group) => {
    const limits = await this.hooks.limits({ user, chat, session: "" });
    return (await this.#reverse({ user, chat, group, source: { kind: "gm" } }, limits)).changes.length > 0;
  };

  reverse(user: string, chat: string, group: string, source: DeskSource, limits: ChangeLimits, signal?: AbortSignal, authorize?: (id: number) => Promise<boolean> | boolean) {
    return this.#reverse({ user, chat, group, source: structuredClone(source) }, limits, signal, authorize);
  }

  async #reverse(request: Request & { group: string }, limits: ChangeLimits, signal?: AbortSignal,
    authorize?: (id: number) => Promise<boolean> | boolean) {
    signal?.throwIfAborted();
    const { user, chat, group } = request;
    const binding = await this.#bind(request);
    const { effects, version } = binding;
    requireEvidence(!request.invocation || signal);
    requireEvidence(version && group.startsWith("desk:") && version.changes.length <= limits.members, "absent_reverse");
    const s = this.store.user(user);
    const origin = request.invocation;
    const attribution = origin ? { invocation: origin.admission.invocation, parent: origin.admission.parent ?? null,
      call: origin.call, tool: origin.tool, session: origin.scope.session, job: origin.admission.work.job ?? null } : digest(request.source);
    const check = async () => {
      signal?.throwIfAborted();
      const first = await this.store.db.get<{ id: number }>(
        `SELECT id FROM change WHERE "user"=$1 AND chat=$2 AND ${TAP}=$3 ORDER BY id LIMIT 1`,
        [user, chat, group],
      );
      const unit = first ? await this.hooks.unit(user, first.id, limits, binding.execution?.effects) : undefined;
      const prior = await effects.receipt(version.op, version.index);
      let ok = true;
      if (authorize && unit && !unit.issue && !unit.undone) {
        for (const member of unit.members) {
          if (!(await authorize(member))) {
            ok = false;
            break;
          }
        }
      }
      requireEvidence(prior && same(prior.receipt, version)
        && (!binding.execution || isRecord(prior.original) && prior.original.reality === binding.execution.reality)
        && unit && !unit.issue && !unit.undone
        && same(unit.members, deskMembers(prior).map(r => Number(r.id)))
        && ok, "changed_since");
      return unit.members;
    };
    if (!(await effects.receipt(binding.intent.op, binding.intent.index)) && (await effects.receipt(version.op, version.index))?.receipt.state === "reversed") {
      return { changes: [], left: [], replayed: false };
    }
    const { outcome, replayed } = await this.#dispatch(binding, reversalArgs(group, [version]), signal, async command => {
      const members = await check();
      const prepared = await this.store.readChanges(user, { kind: "undo", chat, members, limits });
      requireEvidence(prepared.kind === "undo" && prepared.plan.stamp === binding.stamp && !prepared.plan.left.length, "changed_since");
      return effects.undoGroup(command, group, [version], async db => {
        await this.#locked(request, binding, signal);
        await check();
        signal?.throwIfAborted();
        const done = await s.commitUndo(prepared.plan);
        requireEvidence(done.changes.length && !done.left.length, "changed_since");
        const ids = done.changes.map(c => c.id);
        const rows = await s.checkedMembers(ids);
        requireEvidence(rows && rows.every(c => c.applied && c.chat === chat && c.job === null && c.turn === ""), "changed_since");
        effects.evidence.bounded(rows, ids.length);
        if (origin && signal) await this.hooks.keep(db, origin, chat, ids, signal);
        return disposition(binding, rows, { group, chat, attribution }, { ids }, group);
      }, signal);
    });
    requireEvidence((outcome.receipt.state === "committed" || outcome.receipt.state === "placed") && outcome.receipt.destinationRef?.id === group
      && same(outcome.original, { group, chat, attribution }), "unresolved");
    return { changes: deskMembers(outcome).map(r => ({ id: Number(r.id) })), left: [], replayed };
  }
}
