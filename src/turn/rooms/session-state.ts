// PLAN §§1–3. Read Pi's published session state and address a signal by
// the original conversation, task and key. No inference from tool output.
import type { SessionClient, SessionSnapshot } from "rp-harness/client";
import type { RunView, ResumePoint } from "../../shared/api";
import type { RunOnChange } from "../../app/host-contracts";
import { digest } from "../evidence/scope";
import type { Company } from "./company";

export function pending(snapshot?: SessionSnapshot, conversation?: number) {
  const belongs = (p: { conversationId?: number }) => conversation === undefined || p.conversationId === conversation;
  return { pendingApprovals: snapshot?.pendingApprovals.filter(belongs) ?? [],
    pendingQuestions: snapshot?.pendingQuestions.filter(belongs) ?? [] };
}

export function liveRun(base: Pick<RunView,"run"|"what"|"scope"|"started"|"generation">, keys: string[],
  company?: Company, snapshot = company?.session.getSnapshot()): RunView {
  const { run, started: since } = base;
  const tasks = new Set<number>(Object.values(snapshot?.taskGraph.tasks ?? {}).map(t => t.conversationId));
  const actors = snapshot?.actors ?? [];
  const active = actors.filter(a => tasks.has(a.conversationId)).map(a => a.id);
  const waiting = new Set([...(snapshot?.pendingApprovals ?? []),...(snapshot?.pendingQuestions ?? [])].map(g => g.conversationId));
  const gated = actors.filter(a => waiting.has(a.conversationId)).map(a => a.id);
  const agents = [...new Set([...keys, ...active, ...gated, ...company?.held ?? []])].map(id =>
    ({ id, key:id, agentLane:company?.lanes.get(id) ?? id, definition:id.split(":")[0] }));
  const waits: NonNullable<RunView["waits"]> = [], asking: NonNullable<RunView["asking"]> = [];
  const holds = new Set<NonNullable<RunView["holds"]>[number]>();
  const sessions = agents.map((agent): RunView["sessions"][number] => {
    const key = agent.id, conversationId = actors.find(a => a.id === key)?.conversationId;
    const paused = company?.stretches.get(key)?.paused || company?.held.has(key);
    const stretch = [run,base.generation,conversationId ?? key].join("/");
    const count = waits.length;
    if (conversationId !== undefined) {
      const gates = pending(snapshot, conversationId);
      for (const gate of [...gates.pendingApprovals, ...gates.pendingQuestions]) {
        const id = gate.key, call = String(gate.taskId), rev = digest([stretch,gate]);
        waits.push({ id, scope: base.scope, what: base.what, run, agent, since, rev, reason: "tool" in gate ?
          { on: "approval", call, id } : { on: "answer", call, tool: "ask_user", from: [id] } });
        asking.push({ agent, call, text: "tool" in gate ? gate.tool : gate.question, at: since, id, run, rev, state: "open" });
      }
    }
    if (paused) holds.add(base.what === "job" ? "job" : "session");
    return { key, agent: key, agentLane:agent.agentLane, stretch, since, state: paused ? "paused" : waits.length > count ? "waiting" : "working" };
  });
  return { ...base, agents, sessions, waits, asking, held: !!holds.size, holds: [...holds] };
}

export async function signal(client: SessionClient, actor: string, key: string, call: string, text: string, approved?: boolean) {
  const snapshot = client.getSnapshot(), id = snapshot.actors.find(a => a.id === actor)?.conversationId;
  if (id === undefined) return false;
  const gates = pending(snapshot, id);
  const taskId = Number(call);
  const approval = gates.pendingApprovals.find(g => g.key === key && g.taskId === taskId);
  if (approval) {
    if (approved === undefined && !/^(yes|no|approve|deny)$/i.test(text.trim())) return false;
    return client.answerApproval({ key, taskId, digest: approval.digest, approved: approved ?? /^(yes|approve)$/i.test(text.trim()) });
  }
  return gates.pendingQuestions.some(q => q.key === key && q.taskId === taskId) && client.answerQuestion({ key, taskId, answer: text });
}

export async function configure(client: SessionClient, conversationId: number, options: RunOnChange) {
  const { model, connection, effort: thinkingLevel } = options;
  if (!model && !connection && !thinkingLevel) return;
  const child = await client.openChild(conversationId);
  try {
    const current = child.getSnapshot().view.docs["pi.agent"]?.model as { provider: string; modelId: string } | undefined;
    const provider = connection ?? current?.provider, modelId = model ?? current?.modelId;
    if ((model || connection) && (!provider || !modelId)) throw new Error("missing_model");
    await client.configure({ conversationId, thinkingLevel, ...(provider && modelId && { model: { provider, modelId } }) });
  } finally { await child.close(); }
}

export async function checkpoints(client: SessionClient, actor: string, limit: number, after = 0, expected?: number) {
  const snapshot = client.getSnapshot(), conversationId = snapshot.actors.find(a => a.id === actor)?.conversationId;
  if (!conversationId || expected && conversationId !== expected) return;
  const child = await client.openChild(conversationId);
  try {
    const { view } = child.getSnapshot();
    const model = view.docs["pi.agent"]?.model as { provider: string; modelId: string } | undefined;
    const live = view.docs["pi.live"];
    const gates = pending(snapshot, conversationId);
    const page = await client.entries({ conversationId, minEntryId: after + 1, limit, order: "descending" });
    const points: ResumePoint[] = [];
    for (const entry of page.items) {
      const assistant = entry.model?.find(m => m.role === "assistant");
      const input = entry.model?.find(m => m.role === "user");
      if (!assistant && !input) continue;
      points.push({ call: entry.id, at: (assistant ?? input)!.timestamp,
        tools: assistant?.content.flatMap(b => b.type === "toolCall" ? [b.name] : []) ?? [] });
    }
    return { points: points.reverse(), whole: !page.next, conversationId, model,
      parked: !!(live?.run || gates.pendingApprovals.length || gates.pendingQuestions.length) };
  } finally { await child.close(); }
}

import type { PgQueryable } from "../../app";
import type { UsageCost } from "../../app/host-contracts";
type Message = NonNullable<SessionSnapshot["view"]["entries"][number]["model"]>[number];
export type PiReply = Extract<Message,{ role:"assistant" }>;

export function callUsage(msg: PiReply) {
  const u = msg.usage;
  const cacheRead = u?.cacheRead ?? 0;
  const cacheWrite = u?.cacheWrite ?? 0;
  const input = (u?.input ?? 0) + cacheRead + cacheWrite;
  const output = u?.output ?? 0;
  const rawCost = u?.cost;
  const cost: UsageCost | null = rawCost && (rawCost.total > 0 || rawCost.totalFromProvider)
    ? {
        input: rawCost.input,
        output: rawCost.output,
        cacheRead: rawCost.cacheRead,
        cacheWrite: rawCost.cacheWrite,
        total: rawCost.total,
        ...(rawCost.totalFromProvider ? { totalFromProvider: true } : {}),
      }
    : null;
  const cutShort = msg.stopReason === "length" || msg.stopReason === "aborted" ? 1 : 0;
  return { input, cacheRead, cacheWrite, output, cost, cutShort };
}

// Pi entry identity survives a worker reattachment. Account for it once.
export async function keepCall(
  db: PgQueryable,
  scope: { user: string; chat?: string; turn?: string; job?: string; run: string; actor: string },
  msg: PiReply,
  n: number,
  ended: number,
): Promise<number> {
  const { user, chat, turn, job, run, actor } = scope;
  const u = callUsage(msg);
  return (await db.run(
    `INSERT INTO call ("user", run, agent, n, started, ended, chat, turn, job, definition, operation,
       model, connection, api, input, cache_read, cache_write, output, cost, cost_known, cut_short, stop, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, 1, $20, $21, $22)
     ON CONFLICT DO NOTHING`,
    [
      user, run, actor, n, msg.timestamp, ended, chat ?? null, turn ?? null, job ?? null,
      actor.split(":")[0] ?? actor, job ? "job" : "stretch",
      msg.model, msg.provider, msg.api, u.input, u.cacheRead, u.cacheWrite, u.output,
      u.cost ? JSON.stringify(u.cost) : null,
      u.cutShort, msg.stopReason, msg.errorMessage ?? null,
    ],
  )).changes;
}
