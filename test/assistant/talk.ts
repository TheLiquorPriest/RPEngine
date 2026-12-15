// What the turn lane offers a talk (a thread of the Assistant), for the tests of the Assistant's families: a talk of the bed's chat
// and a talk of no chat, and a tool of what was offered called by its name as RPH calls a host tool. Holds no tests. Every name is
// invented.

import { EffectService, effectIntent, reversalArgs } from "../../src/turn/effects";
import { EvidenceService } from "../../src/turn/evidence";
import { digest, same } from "../../src/turn/evidence/scope";
import { FIRST_REALITY } from "../../src/store/types";
import { isRecord } from "../../src/shared/json";
import type { FenceDecision, Receipt, ToolAdmission, TrustedScope, JsonValue, RunScope, Scope, ToolResult, UserSessionScope } from "rp-harness/contract";
import { TALK_SESSION } from "../../src/assistant";
import { CHAT, type TurnBed, USER } from "../turn/bed";

/** A talk of the bed's chat. */
export const TALK_OF_CHAT: Scope = { user: USER, chat: CHAT, session: `${TALK_SESSION}of-chat` };
/** A talk of no chat, kept at the user's level. */
export const TALK_OF_NONE: UserSessionScope = { user: USER, session: `${TALK_SESSION}of-none` };

/** What the lane offers `scope`, and a call of one of those tools by its name (undefined where it is not offered). */
export async function talkOffer(b: TurnBed, scope: RunScope): Promise<{ names: string[]; family(name: string): string | undefined; call(name: string, args?: JsonValue): Promise<ToolResult | undefined> }> {
  const tools = await b.turns.env.tools.all(scope);
  return {
    names: tools.map((t) => t.name),
    family: (name) => tools.find((t) => t.name === name)?.family,
    async call(name, args = {}) {
      const tool = tools.find((t) => t.name === name);
      return await tool?.run(args, { scope, agent: { id: "assistant-1", definition: "assistant" }, run: "run-talk", callId: crypto.randomUUID(), signal: new AbortController().signal, onUpdate: () => undefined });
    },
  };
}

/** The data an answer carried, each part that is JSON, in order. */
export function dataOf(result: ToolResult | undefined): JsonValue[] {
  const kinds = (result?.details as { parts?: string[] } | undefined)?.parts ?? [];
  return (result?.content ?? []).flatMap((part, i) => (kinds[i] === "data" && part.type === "text" ? [JSON.parse(part.text) as JsonValue] : []));
}

/** The lines an answer said, in order. */
export function linesOf(result: ToolResult | undefined): string[] {
  const kinds = (result?.details as { parts?: string[] } | undefined)?.parts ?? [];
  return (result?.content ?? []).flatMap((part, i) => (kinds[i] === "line" && part.type === "text" ? [part.text] : []));
}

// This fixture exercises the R writer with scripted admissions and a peer.
// It deliberately does not emulate the Pi producer's dispatch reservation.
export async function bindDesk(b: TurnBed) {
  const { store, talks, env } = b.turns;
  const db = store.db;
  const s = store.user(USER);
  await b.app.writes.run(into => {
    for (const t of [TALK_OF_CHAT, TALK_OF_NONE])
      into.run("INSERT INTO talk(user,id,chat,opened) VALUES(?,?,?,0)", [USER, t.session, t.chat ?? null]);
  });
  const state = { allow: true, lose: false, nested: false, controller: new AbortController(),
    interrupt: "", replay: false, issue: true, known: new Set([CHAT]), bindings: 0 };
  const path = { space: "river", branch: "main", epoch: "first", reality: FIRST_REALITY };
  const scope: TrustedScope = { host: "local", user: USER, chat: CHAT, principal: "owner", generation: "boot", path,
    grant: { space: path.space, kind: "grant", id: "owner", rev: "1", digest: "watch" } };
  const provenance = new Map<string, { chat: string | undefined; session: string; job?: string; run?: string }>();
  const evidence = new EvidenceService({
    db, writes: b.app.writes, scope, recipient: "reader", store: "local", rows: 500, bytes: 65536, now: () => 1,
    provenance: (into, caller, fact) => {
      if (into !== db || !into.inTransaction || !same(caller, scope) ||
          (fact.table !== "effect_intent" && fact.table !== "effect_receipt")) return;
      const source = provenance.get(fact.value.intent.op);
      if (!source || state.interrupt === "provenance") return;
      const { chat, session, job, run } = source;
      const sources: { chat: string | undefined; kind: "session" | "job" | "run"; item: string }[] = [{ chat, kind: "session", item: session }];
      if (job) sources.push({ chat, kind: "job", item: job });
      if (run) sources.push({ chat, kind: "run", item: run });
      return { complete: true, peers: [{ store: "seat", generation: scope.generation, chat, session }], sources };
    },
    authorize: (_, who) => same(who, scope), visible: () => true, attest: () => false, observed: () => false,
    external: (_, ref) => ref.kind === "grant" ? "current" : "unknown",
    producer: () => false, intake: () => undefined,
  });
  const effects = new EffectService(evidence, {
    releaseAction: "release", registry: async () => ({ rev: "1", actions: [], roles: [], predicates: [] }),
    approve: (_, __, { intent }) => ({ bindingRev: "1", checks: [], pinned: [], resources: [intent.target] }),
    disclose: () => true,
    confirmed: (_, { intent }, receipt) => ({ kind: "desk", space: path.space, id: intent.target,
      rev: receipt.changes.at(-1)!.id, digest: digest(receipt.changes) }),
  });
  const decisions = new Map<string, FenceDecision>();
  const originals = new Map<string, Receipt>();
  effects.connect({
    prepare: async (who, intent, action) => {
      const bindingRev = "1";
      return { prepared: true, checks: [], fence: { id: digest([who, intent, action, bindingRev]),
        op: intent.op, index: intent.index, scope: who.path, action, basis: intent.basis, grant: who.grant, bindingRev, pinned: [] } };
    },
    decision: async (_, op) => decisions.get(op),
    finish: async (_, op, __, decision) => {
      decisions.set(op, decision);
      if (decision.state === "committed") {
        if (decision.receipt.undoGroup) originals.set(decision.receipt.undoGroup, decision.receipt);
        if (state.interrupt === "after") state.controller.abort();
        if (state.lose) throw Error("lost");
      }
      return decision;
    },
  });
  const basis = { scope: path, sources: [], reads: [], contracts: [] };
  const issued = new Map<string, ToolAdmission>();
  let last: { admission: ToolAdmission; callId: string } | undefined;
  talks.desk.connect({
    history: (_, user, chat) => user === USER && chat === CHAT && state.allow ? effects : undefined,
    bind: (into, { user, chat, invocation, group }) => {
      state.bindings++;
      if (!state.allow || user !== USER || !state.known.has(chat) || chat !== scope.chat) return;
      const initial = group ? originals.get(group) : undefined;
      const current = initial && effects.receipt(initial.op, initial.index)?.receipt;
      const version = current?.state === "placed" ? current : initial;
      if (group && version) originals.set(group, version);
      const stamp = s.undoStamp(chat);
      if (!invocation) {
        if (!group || !version) return;
        const original = provenance.get(version.op);
        if (!original) return;
        provenance.set(group, original);
        return { effects, mode: "paired", stamp, version,
          intent: effectIntent({ op: group, kind: "gm_edit_undo", actor: "owner", index: 0, basis, target: group,
            origin: { assignment: "undo", attempt: "one" } }, reversalArgs(group, [version])) };
      }
      const a = issued.get(invocation.admission.invocation);
      if (!a || !same(a, invocation.admission)) return;
      if (into.inTransaction && state.interrupt === "before") state.controller.abort();
      if (into.inTransaction && state.interrupt === "revoke") return;
      return { effects, mode: "paired", stamp, version, intent: a.intents[0]! };
    },
  });
  const all = env.tools.all.bind(env.tools);
  env.tools.all = async at => (await all(at)).map(tool => !tool.admission ? tool : {
    ...tool,
    run: async (args, ctx) => {
      if (!state.issue || !isRecord(args)) return tool.run(args, ctx);
      if (!state.replay || !last) {
        const job = db.query<{ job: string }, [string, string]>("SELECT job FROM own_job WHERE user=? AND session=?").get(USER, ctx.scope.session);
        const work = { assignment: "tide", attempt: "one", run: ctx.run, session: ctx.scope.session,
          ...(job ? { job: job.job } : { talk: ctx.scope.session }) };
        const invocation = crypto.randomUUID();
        const parent = state.nested ? "outer" : undefined;
        const op = crypto.randomUUID();
        const group = typeof args.edit === "string" ? args.edit : undefined;
        const version = group ? originals.get(group) : undefined;
        const canonical = group && version ? reversalArgs(group, [version]) :
          { chat: CHAT, tool: tool.name, args, invocation, parent: parent ?? null };
        const intent = effectIntent({ kind: tool.name, target: group ?? CHAT, index: 0, op, actor: "owner", basis, origin: work }, canonical);
        const admission: ToolAdmission = { invocation, parent, op, scope: ctx.scope.chat === undefined
          ? { ...scope, session: ctx.scope.session, chat: undefined } : { ...scope, ...ctx.scope },
          work, basis, intents: [intent], approvals: [], fences: [] };
        issued.set(invocation, admission);
        provenance.set(op, { chat: ctx.scope.chat, session: ctx.scope.session, job: job?.job, run: ctx.run });
        last = { admission, callId: ctx.callId };
      }
      return tool.run(args, { ...ctx, ...last, signal: AbortSignal.any([state.controller.signal, ctx.signal]) });
    },
  });
  return { state, effects, last: () => last! };
}
