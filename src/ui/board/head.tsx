// Live §§5.3–5.4. Separate counts in the loaded trace from metered run totals.
import { useApp, useNow } from "../app";
import { Icon } from "../icons";
import { clock, counted, duration, tokenWords, usageCostWords, when } from "../words";
import type { BoardHead, BoardProps, BoardSession } from "./model";
import { brief, dependency, words } from "./desktop-words";
import { nameOf } from "./layout";

export function Stamp({ at }: { at: number }) {
  return <time aria-label={when(at)} title={when(at)}>{clock(at)}</time>;
}

function RunFacts({ head, data, now }: { head: BoardHead; data: BoardProps; now: number }) {
  const app = useApp();
  const end = head.ended ?? (head.active ? now : undefined);
  const turn = head.turn ?? head.scope.turn;
  const usage = head.usage;
  const outcome = data.board.rows.findLast(row => row.head.id === head.id && row.lifecycle?.kind === "run_ended")?.lifecycle;
  return <div class="desk-line" data-run={head.id}>
    <strong>{head.what} {brief(head.run)}</strong>
    <span>{head.state}{outcome?.kind === "run_ended" && " · " + outcome.status}</span>
    {head.phase && <strong>{brief(head.phase)}</strong>}
    {head.started !== undefined && <span><Stamp at={head.started} />
      {end !== undefined && " · " + duration(end - head.started)}</span>}
    {head.ended !== undefined && <span>{words.ended} <Stamp at={head.ended} /></span>}
    <span>{words.loaded} · {counted(head.calls, words.calls)} · {counted(head.tools, words.tools)}</span>
    {usage ? <span>{counted(usage.calls, words.calls)} {words.total} · {tokenWords(usage)} · {usageCostWords(usage)}</span> :
      <span>{words.noUsage}</span>}
    {head.previousRun && <span>{words.resumed} {brief(head.previousRun)}</span>}
    {(head.held || head.holds?.length || head.callHolds.length) ?
      <strong class="desk-warn">{words.held} · {head.holds?.join(", ") || words.unknownReason}
        {head.callHolds.length > 0 && " · " + counted(head.callHolds.length, words.paused)}</strong> : null}
    {head.waiting && <span>{words.waiting} · {head.waiting.on} {words.since} <Stamp at={head.waiting.since} />
      {head.active && !data.stale && " · " + duration(now - head.waiting.since)}</span>}
    {head.waits?.filter(w => !w.agent).map(w =>
      <span class="desk-warn" key={w.id}>{dependency(w.reason)} {words.since} <Stamp at={w.since} /></span>)}
    {turn && head.scope.chat && <button type="button" class="desk-key"
      onClick={() => app.go({ page: "turns", chat: head.scope.chat, at: [turn] })}>{words.turn} {brief(turn)}</button>}
    {data.runControls?.(head)}
  </div>;
}

export function Head({ data, filter, choose, decisions }: {
  data: BoardProps; decisions: boolean; filter?: string; choose(id?: string): void;
}) {
  const { heads, gaps } = data.board;
  const active = heads.filter(h => h.active);
  const now = useNow(active.length > 0 && !data.stale);
  const current = heads.find(h => h.id === filter);
  const working = data.board.sessions.filter(s => s.streams.length || s.work.length && s.heads.some(h => h.active));
  const questions = decisions && active.every(h => h.asking !== undefined)
    ? active.flatMap(h => h.asking ?? []) : undefined;
  return <header class="desk-head" aria-label={words.status} tabIndex={0}>
    <div class="desk-line">
      <Icon name="pulse" />
      <strong role="status">{data.loading ? words.reading : data.stale ? words.stale : words.live} · {active.length} {words.active}
        {" · "}{counted(working.length, words.work)}</strong>
      <span>{questions ? counted(questions.length, words.question) : words.noDecisions}</span>
      {data.behind > 0 && <span class="desk-warn">{counted(data.behind, words.missed)}</span>}
      {gaps.length > 0 && <span class="desk-warn">{counted(gaps.length, words.gap)} · {[...new Set(gaps.map(g => g.reason))].join(", ")}</span>}
      <button type="button" class="desk-key" onClick={data.refresh} disabled={data.loading}><Icon name="refresh" /> {words.refresh}</button>
      {data.more && <button type="button" class="desk-key" disabled={data.loading} onClick={data.next}>{words.more}</button>}
    </div>
    {data.problem && <div role="alert" class="desk-error">{brief(data.problem, 512)}</div>}
    {data.failures.length > 0 && <details class="desk-error">
      <summary>{counted(data.failures.length, words.failure)} · {data.failures.at(-1)?.op}</summary>
      {data.failures.map(f => <div key={f.seq}><Stamp at={f.at} /> {f.op} · {f.turn} · {brief(f.error, 512)}</div>)}
    </details>}
    <div class="desk-tabs" role="group" aria-label={words.filter} data-roving="">
      <button type="button" class="desk-key" aria-pressed={!current} tabIndex={current ? -1 : 0} onClick={() => choose()}>{words.all} · {heads.length}</button>
      {heads.map(h => <button class="desk-key" type="button" key={h.id} data-run={h.id} aria-pressed={current === h}
        tabIndex={current === h ? 0 : -1} onClick={() => choose(h.id)}>
        {h.what} {brief(h.run)} · {h.state}{h.phase && " · " + brief(h.phase)}
      </button>)}
    </div>
    {data.waiting && <fieldset disabled={data.stale}>{data.waiting(data.board)}</fieldset>}
    {(current ? [current] : heads).map(h => <RunFacts key={h.id} head={h} data={data} now={now} />)}
    {data.commands?.(current ? current.commands : data.board.commands)}
  </header>;
}

export function SessionName({ session }: { session: BoardSession }) {
  const last = session.rows.at(-1);
  const done = last?.lifecycle;
  const state = new Set<string>(session.work.map(w => w.state));
  if (session.streams.length) state.add(words.working);
  const status = state.size ? [...state].join(", ") :
    done?.kind === "agent_ended" ? done.status : last?.kind || words.unknown;
  return <><Icon name={session.parentId ? "branch" : "user"} />
    <strong>{nameOf(session)}</strong> {session.tier} {session.operation}
    <span>{status}</span>{last && <Stamp at={last.at} />}</>;
}
