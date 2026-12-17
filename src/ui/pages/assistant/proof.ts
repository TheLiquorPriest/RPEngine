// Keep the reader's cut separate from the execution generation. Neither
// a displayed call id nor a sequence number is a portable capability.
import type { BoardRead, BoardRun } from "../../../shared/board";
import type { ThreadShown } from "./desk";
import type { Ask, Head, Page, Part, Question, Saved, StopTarget, Work } from "./wire";

export function sameThread(a: Head, b: Head) {
  return a.id === b.id && a.chat === b.chat && a.opened === b.opened && a.agent === b.agent;
}

export function samePage(t: ThreadShown, read: Page) {
  const a = t.talk, b = read.talk;
  return sameThread(a, b) && a.run === b.run && a.state === b.state && !!a.rev && a.rev === b.rev &&
    !!a.epoch && a.epoch === b.epoch && !!a.generation && a.generation === b.generation &&
    !!t.pageGeneration && t.pageGeneration === read.pageGeneration && !!t.asOf && t.asOf === read.asOf &&
    !read.unavailable && !read.gaps?.length;
}

export function usable(read: Page, limit: number) {
  return !read.source && !read.unavailable && read.entries.length <= limit &&
    new Set(read.entries.map(e => e.id)).size === read.entries.length &&
    read.entries.every(e => e.id && e.revision) && !!read.pageGeneration && !!read.talk.epoch &&
    !!read.asOf && !!read.talk.generation && !!read.talk.rev;
}

/** Only an explicit ordinary response can supply these freshly delivered
 * words. A signed opening stays signed, including when its next read fails. */
export function recent(t: ThreadShown, page: Page, limit: number) {
  const { talk, entries } = page;
  return page.source === "recent" && page.unavailable === "unknown" && !page.pageGeneration &&
    !page.asOf && !page.next && !page.gaps?.length && !t.pageGeneration && !t.talk.generation &&
    !t.talk.epoch && !t.talk.rev && !t.talk.stoppable &&
    !talk.generation && !talk.epoch && !talk.rev && !talk.stoppable && entries.length <= limit &&
    entries.every(e => !!e.id && (e.kind === "user" || e.kind === "agent" &&
      e.agent.id === talk.agent && e.agent.definition === talk.agent)) &&
    new Set(entries.map(e => e.id)).size === entries.length;
}

export function complete(part: Part, query: Pick<Part, "generation" | "epoch" | "revision" | "field" | "from" | "to">) {
  return !part.unavailable && !part.missing.length && part.generation === query.generation &&
    part.epoch === query.epoch && part.revision === query.revision && part.field === query.field &&
    part.from === query.from && part.total === query.to && part.to > part.from && part.to <= query.to &&
    part.text?.length === part.to - part.from && !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(part.text) &&
    (part.to === query.to ? part.next === undefined : part.next === part.to && !!part.cursor);
}

export function stopTarget(t: ThreadShown): StopTarget | undefined {
  const { stoppable: s, generation, rev, epoch, run } = t.talk;
  if (!t.stale && !t.loading && !t.problem && s?.run && generation && rev && epoch &&
      s.generation === generation && s.rev === rev && s.epoch === epoch && (!run || s.run === run)) return s;
}

export function currentWork(t: ThreadShown) {
  return !t.stale && !t.loading && !t.problem && !t.workProblem && !t.work.unavailable && !t.work.gaps?.length && !t.work.ended &&
    !!t.talk.run && t.talk.run === t.work.run && !!t.talk.generation && t.work.generation === t.talk.generation &&
    !!t.talk.epoch && t.talk.state === "open";
}

export function approvalOf(t: ThreadShown, ask: Ask) {
  return currentWork(t) && t.talk.chat !== null && ask.answer === null && (ask.rev || t.board?.approvals?.get(ask)) && ask.agent && ask.callId &&
    ask.approval && ask.question === ask.approval && t.work.asks.includes(ask) &&
    t.work.asks.filter(a => a.question === ask.question).length === 1 ? ask.approval : null;
}

export function waiting(t: ThreadShown, page: BoardRead, limit: number) {
  const { talk } = t;
  const [run] = page.runs;
  if (!currentWork(t) || !run || page.runs.length !== 1 || page.gaps.length || !page.waitingRev ||
      page.epoch !== talk.epoch || page.scope.epoch !== talk.epoch || run.path.epoch !== talk.epoch ||
      run.scope.session !== talk.id || (run.scope.chat ?? null) !== talk.chat || run.scope.turn ||
      run.run !== talk.run || run.generation !== talk.generation || run.what !== "talk" ||
      run.source !== "live" || run.state !== "active" ||
      (run.asking?.length ?? 0) + (run.waits?.length ?? 0) > limit || (page.waiting?.items.length ?? 0) > limit) return;
  return run;
}

// A local approval id in the trace is display evidence. Bind its control
// only to the exact, current Board decision. Never edit a prior observation.
export function approvalRevisions(t: ThreadShown, page: BoardRead) {
  const revisions = new Map<Ask, string>();
  for (const ask of t.work.asks) {
    if (!ask.approval || ask.question !== ask.approval || ask.answer || ask.rev ||
        !page.waitingRev || page.waiting?.rev !== page.waitingRev || page.more) continue;
    const matches = page.waiting.items.filter(d => d.id === ask.approval);
    const d = matches[0];
    if (matches.length !== 1 || d?.kind !== "approval" || d.job !== undefined ||
        d.agent !== ask.agent || d.call !== ask.callId || d.tool !== ask.tool || d.lane !== ask.lane ||
        d.expires !== undefined) continue;
    const p = d.press;
    if (p.rev && p.run === t.talk.run && p.generation === t.talk.generation && p.epoch === t.talk.epoch &&
        p.chat === t.talk.chat && p.turn === undefined && p.attempt === undefined && p.sessionIncarnation === undefined)
      revisions.set(ask, p.rev);
  }
  return revisions;
}

export function canAnswer(t: ThreadShown, q: Question) {
  const run = t.board;
  return currentWork(t) && run?.run === t.talk.run && run.generation === t.talk.generation &&
    !!q.id && !!q.rev && !!q.call && !!q.agent.id && !!q.preview && q.preview.length === q.size &&
    run.asking?.includes(q) && run.asking.filter(other => other.id === q.id).length === 1;
}

export function children(entry: Extract<Saved, { kind: "tool" }>, work: Work) {
  const link = entry.work;
  if (!link?.invocation || !link.generation || !link.run || work.generation !== link.generation || work.run !== link.run) return [];
  return work.agents.filter(a => a.parent?.run === link.run && a.parent.agent === entry.agent.id &&
    a.parent.call === entry.call && a.parentInvocation === link.invocation);
}

export type Waiting = Pick<BoardRun, "run" | "generation" | "asking" | "waits"> & { approvals?: Map<Ask, string> };
