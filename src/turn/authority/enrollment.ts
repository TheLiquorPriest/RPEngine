// §5.revisions. Only an authenticated submission can hold read templates.
// Harness authenticates the task ids. They do not decide what the task may do.
import type { Database } from "bun:sqlite";
import type { AgentRef, AuthorityLimits, ListedDefinition, Ref, RunAs, Scope, TrustedRunScope } from "rp-harness/contract";
import type { App } from "../../app";
import { isTalk } from "../../assistant/kit";
import { nonblank } from "../evidence/journal";
import { digest, encode, same } from "../evidence/scope";
import type { Turns } from "../lane";
import type { RetentionAuthority } from "../retention-install";
import type { RetentionOwner } from "../retention-issuer";
import { sameScope } from "./owner";
import type { DeskRecord } from "./desk";
import { deskTool } from "../desk-effects";
import { preview } from "./producer";
import type { ApprovalPlan, Enrollment, ProducerCall, RunnerHold, RunnerRequest } from "./types";

export const TALK_ROLE = "lead";

type Read = Pick<ProducerCall, "name" | "args" | "gateArgs" | "requiredRight" | "right" | "parent">
  & { tier: "read"; from: "host" | "rph" };
export type ReadTemplate = {
  id: string; family: string; call: Read;
  correction?: { source: Ref; version: string; selected?: true; firstInvocation?: string; firstWriter?: string };
};
export type OriginalTalk = Omit<Enrollment, "authorization"> & {
  account: NonNullable<ReturnType<RetentionOwner["current"]>>;
  desk?: DeskRecord;
  registry: string; policy: Ref; reads: readonly ReadTemplate[];
  projection?: { rows: number; bytes: number; firstRun?: string; continuity?: string; reader?: string };
};
export type ReadBinding = {
  template: string; checkpoint: string; authorization: string; op: string; invocation: string;
};
export interface RetainedTalk extends Pick<RunnerHold, "liveActor" | "provenance" | "visible" | "external" | "delivery" | "release" | "issue" | "dispatchTalk" | "finishTalk"> {
  // The original is immutable. Only its writer can attach a unique task
  // to a template. On resume it must return the already retained bindings.
  current(db: Database): { original: OriginalTalk; bindings: readonly ReadBinding[] } | undefined;
  // The signed issuer can check this read's policy and bindings together.
  currentCorrection?(db: Database, scope: TrustedRunScope, recipient: string, policy: Ref): ReturnType<RetainedTalk["current"]>;
  currentTask?(db: Database, scope: TrustedRunScope, recipient: string, policy: Ref): ReturnType<RetainedTalk["current"]>;
  desk?: Required<Pick<RunnerHold, "unit" | "approved" | "destination" | "prepareRead">>;
  ready?(dispatch: boolean): boolean;
  bind(binding: ReadBinding, signal: AbortSignal, live: () => boolean): Promise<boolean>;
}
export interface EnrollmentOwner extends Omit<RetentionAuthority, "lead" | "enroll"> {
  owner: RetentionOwner;
  turns(): Turns | undefined;
  retain(request: RunnerRequest, signal: AbortSignal): Promise<RetainedTalk | undefined>;
}

function talkLead(definition: string) {
  return { definition, id: definition + "-1" };
}

function leader(scope: TrustedRunScope, definition: string) {
  if (isTalk(scope) && !scope.turn && nonblank(definition)) return talkLead(definition);
}

function approvedRead(template: ReadTemplate, scope: TrustedRunScope, invocation?: string) {
  const { call, correction } = template;
  if (call.from === "host") {
    if (!correction || template.family !== "revisions") return false;
    return preview(call, scope, { ...correction, firstInvocation: correction.firstInvocation ?? invocation }, invocation);
  }
  return !correction && call.from === "rph" && call.tier === "read"
    && !["correction_preview", "say", "delegate", "work_wait", "task", "sub"].includes(call.name)
    && (call.requiredRight === undefined ? call.right === undefined : nonblank(call.requiredRight) && nonblank(call.right))
    && ![call.args, call.gateArgs].some(v => v && typeof v === "object" && Object.hasOwn(v, "into"));
}

// Only a self helper with an unambiguous effective start right. Never
// resolve another definition, standing session, alias or pattern here.
function selfStart(definition: ListedDefinition) {
  if (definition.standing) return false;
  if (!definition.sources) return !definition.starts || definition.starts.includes(definition.name);
  const name = /^[A-Za-z0-9_-]+$/.test(definition.name) ? definition.name : JSON.stringify(definition.name);
  const rules = definition.sources.filter(s => !s.heldBy && s.path.endsWith("/permissions.yml"))
    .map(s => ({ key: s.key.replace(/^as\.talk\./, ""), value: s.value }))
    .filter(s => s.key === "start." + name || s.key.startsWith("start.") && s.key.includes("*"));
  return rules.every(s => s.value === "yes") &&
    rules.some(s => s.key === 'start."*"' || s.key === "start." + name);
}

async function declaration(turns: Turns, at: Scope, name: string, limits: AuthorityLimits, hostTool?: string) {
  const definitions = turns.harness.definitions;
  const run: RunAs = { ways: ["talk"] };
  const available = await definitions.list(at, run);
  if (available.length > limits.nodes) return;
  const list = available.filter(d => d.name === name);
  if (list.length !== 1 || list[0].off || list[0].tools.length > limits.nodes || list[0].outOfReach.length > limits.nodes) return;
  if (hostTool && !list[0].tools.includes(hostTool)) return;
  const tools = await definitions.tools(at);
  const declared = (await definitions.declared(at, name, run)).tools;
  const hosts = hostTool ? await turns.env.tools?.all(at) : [];
  if (tools.length > limits.nodes || declared.length > limits.nodes || (hosts?.length ?? 0) > limits.nodes) return;
  return { list, tools, declared, hosts };
}

type Declaration = NonNullable<Awaited<ReturnType<typeof declaration>>>;

function previewTool({ list, tools, declared, hosts }: Declaration) {
  const name = "correction_preview";
  const found = tools.filter(t => t.name === name);
  const offered = declared.filter(t => t.name === name);
  const selected = hosts?.filter(t => t.name === name);
  if (found.length !== 1 || found[0].from !== "host" || found[0].family !== "revisions"
    || offered.length !== 1 || selected?.length !== 1 || list[0].outOfReach.includes("revisions")) return;
  const [tool] = selected;
  if (tool.family !== "revisions" || tool.tier !== "read" || tool.reading !== true || tool.replay !== "safe"
    || tool.right !== undefined || tool.rightStates !== undefined || tool.lane !== undefined
    || tool.lanes !== undefined || tool.switchable !== undefined || tool.admission !== undefined) return;
  return [found[0], offered[0], tool.parameters];
}

// A chat inspection can pin eligibility, never an invocation. Require an
// explicit effective session read right independent of the tool declaration.
export type PreviewReader = { agent: AgentRef; version: string };
export async function previewReader(turns: Turns, at: Scope, limits: AuthorityLimits): Promise<PreviewReader | undefined> {
  const name = await turns.talks.agent(at);
  if (!nonblank(name)) return;
  const current = await declaration(turns, at, name, limits, "correction_preview");
  if (!current) return;
  const actor = current.list[0];
  const pin = previewTool(current);
  if (!pin || actor.standing || !actor.sources || actor.sources.length > limits.nodes) return;
  const rights = actor.sources.filter(s => !s.heldBy && s.path.endsWith("/permissions.yml")
    && (s.key === "sessions.read" || s.key === "as.talk.sessions.read"));
  if (rights.length !== 1 || rights[0].value !== "yes") return;
  const policy = [at.user, at.chat, actor, pin];
  if (Buffer.byteLength(encode(policy)) <= limits.documentBytes)
    return { agent: talkLead(name), version: digest(policy) };
}

// Use the live public registry and the effective Talk declaration. A host
// preview can be found by name, but must also be the exact read-only kit tool.
export async function registration(turns: Turns, original: Pick<OriginalTalk, "request" | "reads" | "projection" | "desk">, limits: AuthorityLimits,
  task?: (stamp: string) => void) {
  const { request: { scope, agent }, reads, projection, desk } = original;
  if (desk && (!scope.chat || reads.length || projection || !deskTool(desk.name))) return;
  const { user, chat, session } = scope;
  if (reads.length > limits.scan) return;
  if (projection?.reader !== undefined) {
    if (!chat || !isTalk(scope) || scope.turn || reads.length !== 1 || !reads[0].correction?.selected
      || projection.firstRun !== undefined || reads[0].correction.firstWriter !== undefined || !approvedRead(reads[0], scope)) return;
    const current = await previewReader(turns, { user, chat, session }, limits);
    if (current && current.version === projection.reader && same(agent, current.agent)) return current.version;
    return;
  }
  if (reads.some(r => r.correction?.selected) || await turns.talks.agent({ user, chat, session }) !== agent.definition) return;
  if (chat === undefined) return reads.length ? undefined : digest([agent, scope.grant]);
  const at = { user, chat, session };
  const registry = await declaration(turns, at, agent.definition, limits,
    desk?.name ?? (reads.some(r => r.correction) ? "correction_preview" : undefined));
  if (!registry) return;
  const { list, tools, declared, hosts } = registry;
  const definitions = turns.harness.definitions;
  if (task && !reads.length && !desk) {
    // A declaration can disappear independently of a page grant. Pin the
    // effective sources without interpreting them as permission for a child.
    const found = tools.filter(t => t.name === "task");
    const offered = declared.filter(t => t.name === "task");
    const { starts, sources } = list[0];
    if (found.length === 1 && found[0].from === "rph" && found[0].family === "agents" && offered.length === 1
      && (starts?.length ?? 0) <= limits.nodes && (sources?.length ?? 0) <= limits.nodes) {
      const helpers = selfStart(list[0]) && await definitions.list(at, { ways: ["helper"] });
      if (helpers && helpers.length <= limits.nodes) {
        const match = helpers.filter(d => d.name === agent.definition);
        if (match.length === 1 && !match[0].off && !match[0].standing && !match[0].given.length
          && (match[0].sources?.length ?? 0) <= limits.nodes) {
          const inputs = { tool: found[0], offered: offered[0], starts, sources, helper: match[0] };
          if (Buffer.byteLength(encode(inputs)) <= limits.documentBytes) task(digest(inputs));
        }
      }
    }
  }
  const pins = [];
  if (desk) {
    const found = tools.filter(t => t.name === desk.name);
    const offered = declared.filter(t => t.name === desk.name);
    const selected = hosts?.filter(t => t.name === desk.name);
    if (found.length !== 1 || found[0].from !== "host" || found[0].family !== "gm_desk" || offered.length !== 1
      || selected?.length !== 1 || list[0].outOfReach.includes("gm_desk")) return;
    const [tool] = selected;
    if (tool.family !== "gm_desk" || tool.tier !== "write" || tool.right !== undefined || tool.rightStates !== undefined
      || tool.lane !== undefined || tool.lanes !== undefined || tool.switchable !== undefined
      || !same(tool.admission, { actions: [desk.name], recovery: "receipt" })) return;
    pins.push([found[0], offered[0], tool.parameters, tool.admission]);
  }
  for (const { call, family, correction } of reads) {
    if (correction) {
      const pin = previewTool(registry);
      if (!pin || call.name !== "correction_preview" || call.from !== "host" || family !== "revisions") return;
      pins.push(pin);
    } else {
      const found = tools.filter(t => t.name === call.name);
      if (found.length !== 1 || found[0].from !== call.from || found[0].family !== family) return;
      const offered = declared.filter(t => t.name === call.name);
      if (offered.length !== 1) return;
      if (call.name === "tool_search" && call.args && typeof call.args === "object" && Object.hasOwn(call.args, "guide")) {
        const args = call.args;
        if (Array.isArray(args)) return;
        const target = declared.filter(item => item.name === args.guide);
        if (target.length !== 1) return;
        pins.push(target[0]);
      }
      pins.push([found[0], offered[0]]);
    }
  }
  const selected = [agent, list[0].tools, list[0].outOfReach, pins];
  if (Buffer.byteLength(encode(selected)) <= limits.documentBytes) return digest(selected);
}

function valid(original: OriginalTalk, request: RunnerRequest, input: EnrollmentOwner) {
  const { account, registry, policy, origin, basis, record, reads, submission, checkpoint } = original;
  const { scope, agent, run } = request;
  const { session, path } = scope;
  const limits = input.limits();
  return reads.length <= limits.scan && Buffer.byteLength(encode(original)) <= limits.bytes
    && sameScope(original.request.scope, scope) && same(original.request, request)
    && same(account, input.owner.current()) && scope.user === account.scope.user && scope.principal === account.scope.principal
    && scope.generation === account.scope.generation && scope.host === account.scope.host
    && same(agent, leader(scope, agent.definition)) && request.root === session
    && same(basis.scope, path) && registry === input.registry().rev && policy.space === path.space
    && [policy.id, policy.kind, policy.rev, policy.digest, submission, checkpoint, origin.assignment, path.attempt].every(nonblank)
    && origin.run === run && origin.attempt === path.attempt && origin.session === session && origin.talk === session
    && !origin.job && record.role === TALK_ROLE && record.session === session
    && !record.withdrawn.includes(submission) && !record.withdrawn.includes(origin.assignment)
    && new Set(reads.map(r => r.id)).size === reads.length
    && new Set(reads.map(r => digest(r.call))).size === reads.length
    && reads.every(r => nonblank(r.id) && nonblank(r.family) && nonblank(r.call.name) && !record.withdrawn.includes(r.id)
      && Object.keys(r.call).every(key => ["name", "tier", "from", "args", "gateArgs", "requiredRight", "right", "parent"].includes(key))
      && (r.call.parent === undefined || nonblank(r.call.parent))
      && (!r.correction || record.proofs?.some(p => same(p, r.correction?.source)))
      && approvedRead(r, scope));
}

export function retentionAuthority(app: App, input: EnrollmentOwner): RetentionAuthority {
  const { owner, turns, retain, ...ports } = input;
  return {
    ...ports,
    lead: leader,
    async enroll(request, signal) {
      request = structuredClone(request);
      const lane = turns();
      const { scope, agent } = request;
      const account = structuredClone(owner.current());
      const retained = () => !signal.aborted && !app.builds.writerBarred && lane === turns()
        && app.auth.owner === scope.user && app.config.lumiverse.user === scope.user && same(account, owner.current());
      const active = () => !app.builds.stopping.aborted && retained();
      if (!lane || !account || !active() || !same(agent, leader(scope, agent.definition))) return;
      const held = await retain(structuredClone(request), signal);
      if (!held) return;
      let released = false, installed = false, stale = false;
      const release = () => {
        if (released) return;
        released = true;
        held.release();
      };
      try {
        if (!active() || ![held.current, held.bind, held.visible, held.external, held.provenance]
          .every(method => typeof method === "function")) return;
        const saved = held.current(app.db);
        if (!saved || saved.bindings.length > input.limits().scan) return;
        const { original, bindings } = structuredClone(saved);
        if (!valid(original, request, input) || !!original.desk !== !!held.desk) return;
        const { policy, reads, basis, checkpoint, origin, record, submission } = original;
        const registrationStamp = await registration(lane, original, input.limits());
        if (!registrationStamp) return;
        const authorization = digest([original, registrationStamp]);
        const enrollment: Enrollment = { request, basis, checkpoint, origin, submission, authorization,
          record: { ...record, proofs: [...record.proofs ?? [], policy] } };
        // Pin associations already present before awaiting the registry as
        // well as those placed during this hold. Only the writer adds one.
        const bound = new Map(bindings.map(memo => [memo.template, memo]));
        if (bound.size !== bindings.length) return;
        const ids = new Set(reads.map(r => r.id));
        const current = (db: Database) => {
          if (released || stale || db !== app.db || !retained()) return;
          const checked = reads.length === 1 && reads[0].correction ? held.currentCorrection :
            !reads.length && input.installTasks && held.currentTask;
          const now = checked ? checked.call(held, db, scope, agent.id, policy) : held.current(db);
          if (!now || !sameScope(now.original.request.scope, scope) || !same(original, now.original)
            || now.bindings.length > reads.length || !retained()) return;
          if (!checked && (!held.visible(db, scope, agent.id, policy) || held.external(db, policy) !== "current")) return;
          const keys = new Set<string>(), tasks = new Set<string>(), operations = new Set<string>();
          for (const memo of now.bindings) {
            if (!nonblank(memo.op) || !nonblank(memo.invocation) || !nonblank(memo.checkpoint)
              || memo.authorization !== authorization || !ids.has(memo.template)
              || keys.has(memo.template) || tasks.has(memo.invocation) || operations.has(memo.op)
              || bound.has(memo.template) && !same(memo, bound.get(memo.template))) return;
            keys.add(memo.template);
            tasks.add(memo.invocation);
            operations.add(memo.op);
          }
          for (const id of bound.keys()) if (!keys.has(id)) return;
          for (const memo of now.bindings) {
            if (!bound.has(memo.template)) bound.set(memo.template, structuredClone(memo));
          }
          return retained() && !released;
        };
        if (!active() || !current(app.db)) return;
        const select = (call: ProducerCall) => {
          const { op, invocation, ...effective } = call;
          return reads.find(r => same(r.call, effective) && approvedRead(r, scope, invocation));
        };
        const registered = async () => {
          if (await registration(lane, original, input.limits()) === registrationStamp) return true;
          stale = true;
          return false;
        };
        const runner: RunnerHold = {
          liveActor: held.liveActor,
          ...(held.issue && { issue: held.issue.bind(held) }),
          ...(held.dispatchTalk && { dispatchTalk: held.dispatchTalk.bind(held) }),
          ...(held.finishTalk && { finishTalk: held.finishTalk.bind(held) }),
          current: db => current(db) ? structuredClone(enrollment) : undefined,
          ...(held.desk && { unit: held.desk.unit, destination: held.desk.destination }),
          async prepareRead(call, stamp, dispatch, live) {
            if (held.desk) return !!current(app.db) && await registered() && live()
              && await held.desk.prepareRead(call, stamp, dispatch, live) && !!current(app.db) && live();
            const template = select(call);
            if (!active() || !template || !nonblank(stamp) || !live() || !current(app.db) || held.ready && !held.ready(dispatch)) return false;
            const memo = { template: template.id, checkpoint: stamp, authorization, op: call.op, invocation: call.invocation };
            if ((dispatch || bound.has(template.id)) && !same(bound.get(template.id), memo)) return false;
            if (!await registered() || !active() || !live() || !current(app.db)) return false;
            if (!bound.has(template.id)) {
              if ([...bound.values()].some(m => m.op === call.op || m.invocation === call.invocation)
                || !await held.bind(structuredClone(memo), signal, live) || !live() || !current(app.db)
                || !await registered() || !active() || !current(app.db)) return false;
            }
            return same(bound.get(template.id), memo) && live();
          },
          approved(db, call): ApprovalPlan | undefined {
            if (held.desk) return current(db) ? held.desk.approved(db, call) : undefined;
            const template = select(call);
            if (!template || !current(db)) return;
            const memo = bound.get(template.id);
            if (!memo || memo.op !== call.op || memo.invocation !== call.invocation) return;
            const { requiredRight, right } = template.call;
            const { projection } = original;
            if (template.correction && !projection) return;
            const correction = template.correction && projection && { ...template.correction, rows: projection.rows, bytes: projection.bytes,
              firstInvocation: template.correction.firstInvocation ?? memo.invocation };
            return structuredClone({ call: { ...template.call, op: memo.op, invocation: memo.invocation },
              plan: { units: [], approvals: correction ? [policy, correction.source] : [policy] },
              read: { policy, requiredRight, right, correction } });
          },
          visible: (db, who, to, ref) => db === app.db && !released && sameScope(who, scope)
            && to === agent.id && held.visible(db, who, to, ref),
          external: (db, ref) => db === app.db && !released ? held.external(db, ref) : "unknown",
          provenance: (db, who, value) => {
            if (!db.inTransaction || !sameScope(who, scope) || !current(db)) return;
            const proof = held.provenance(db, who, value);
            if (current(db)) return proof;
          },
          delivery: db => db === app.db && !stale && active() && held.delivery?.(db) === true,
          release,
        };
        installed = true;
        return runner;
      } finally {
        if (!installed) release();
      }
    },
  };
}
