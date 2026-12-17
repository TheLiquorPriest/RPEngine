// How the Assistant page draws what `desk.ts` knows (DESIGN-agents item 3, "Page Assistant"): the threads of the chat and of no
// chat, the one open as a conversation (his messages, the agent's words as Markdown, what each helper returned, its summary, each
// tool call with its name, what it was asked, its answer, what it changed and an Undo per change, the calls that changed nothing
// folded into one line; an error said plainly), what the agent writes as it comes, the approval asks of its run with their answers,
// and the message box: it grows with the draft, opens to take the page for a long one, says and
// sets what Enter does (`composer.ts`), stays live while the agent works with Stop beside Send, and carries the way to the latest
// words when he reads further up. Pure: the page gives it all.

import type { Ask as TalkAsk, Saved as TalkEntryShown, Head as TalkShown, Field, Question } from "./wire";
import { approvalOf, canAnswer, children, currentWork, stopTarget } from "./proof";
import { labels, records } from "./words";
import { canSelect, type RecordAction, type Selection } from "./selection";
import { Badge, Banner, Button, Disclosure, Empty, IconButton, PageHeader, Pre, Section } from "../../../frontend/components";
import { words as liveWords } from "../../board/desktop-words";
import { Icon } from "../../icons";
import { markdown } from "../../markdown";
import { bytesWords, counted, duration, json, when } from "../../words";
import type { AssistantShown, Earlier, History, ListName, ListShown, ThreadShown } from "./desk";
import { type EnterMode, ENTER_MODES, enterAction, enterChoiceWords, enterSends, enterWords } from "./composer";
import { answerParts, atWork, changeRows, type ChangeRow, type Tool, joinedWords, type Tail, taskTree, threadRows, tooLargeWords, toolTitle, UNANSWERED_WORDS } from "./model";

/** What the Assistant is for, and a few things to ask it, where no thread is yet: the page's own words. */
export const ASKS: readonly string[] = [
  "Help me build a new world: a small harbour town with a few factions and a secret.",
  "Take on this chat's past: read what was played, then set up its cast and its story.",
  "Make the narrator write shorter, plainer replies in this chat.",
  "What did the last turn cost, and where did the tokens go?",
];

export interface AssistantViewProps {
  shown: AssistantShown;
  /** The thread being started (no id yet) rather than one opened or none. */
  starting: boolean;
  draft: string;
  /** A new thread goes into the chat (true) or into no chat. */
  inChat: boolean;
  /** No road to RPE, in words; null while there is one. */
  offline: string | null;
  onDraft(text: string): void;
  onInChat(inChat: boolean): void;
  onOpen(id: string | null): void;
  onChoose?(row: Earlier): void;
  onCustody?(row: Earlier, kept: boolean): void;
  onInspect?(row: Earlier): void;
  onPosition?(row: Earlier, at: number): void;
  onLeave?(): void;
  onLive?(session: string, run: string, generation: string): void;
  onStart(): void;
  onSend(): void;
  onRecord?(action: RecordAction, before?: Selection): void;
  onMore(list: ListName): void;
  onEarlier(): void;
  wide?: boolean;
  connection?: string;
  onRefresh?(): void;
  onNewest?(list: ListName): void;
  onRange?(entry: TalkEntryShown, field: Field, next?: boolean): void;
  onDismiss?(): void;
  onRespond?(q: Question, text: string): void;
  onCheck?(op: string): void;
  onStop(): void;
  onClose(): void;
  onUndo(change: number, page: Tool): void;
  onChanges?(page: Tool, back?: boolean): void;
  onAnswer(approval: string, go: boolean, observed: TalkAsk): void;
  now?: number;
  /** What Enter does in the box, as the setting `assistant.enter` holds it, and whether the device is typed on by touch. */
  enterMode: EnterMode;
  touch: boolean;
  onEnterMode(mode: EnterMode): void;
  /** Why the last choice of what Enter does was not saved; null when it was. */
  enterProblem: string | null;
  /** The box opened to take the page, for a long message. */
  drafting: boolean;
  onDrafting(drafting: boolean): void;
  /** How a message sent while it works joins that work (`talk.whileBusy`); null until read. */
  whileBusy: "steer" | "follow-up" | null;
  /** New words came below while he reads further up. */
  behind: boolean;
  onLatest(): void;
}

function ThreadLine(props: { talk: TalkShown; open: boolean; onOpen(): void }) {
  const { talk } = props;
  return (
    <li class="lre-listrow" data-talk={talk.id}>
      <button type="button" class="lre-listrow-hit" aria-current={props.open ? "page" : undefined} onClick={props.onOpen}>
        <span class="lre-listrow-content">
          <span class="lre-listrow-text">
            <span class="lre-listrow-title">{talk.first === "" ? "A thread" : talk.first}</span>
            <span class="lre-listrow-sub">{`last ${when(talk.last)}${talk.agent === "" || talk.agent === "assistant" ? "" : ` · with ${talk.agent}`}`}</span>
          </span>
          <span class="lre-inline">
            {talk.generation && atWork(talk) ? <Badge tone="accent">at work</Badge> : null}
            {talk.state === "closed" ? <Badge>closed</Badge> : null}
          </span>
        </span>
      </button>
    </li>
  );
}

function opening(row: Earlier, list: ListShown) {
  return `${labels.opened} ${when(row.opened)} · #${(list.offset ?? 0) + list.items.indexOf(row) + 1}`;
}

function EarlierView(props: AssistantViewProps & { history: History }) {
  const { row, custody, loading, position, result } = props.history;
  const list = props.shown.lists[row.chat === null ? "none" : "chat"];
  const pairs = result?.kind === "unverified" ? result.exchanges : [];
  const pair = pairs[position];
  return <section class="lre-stack" data-local-history aria-label={labels.history} tabIndex={-1}
    onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); props.onLeave?.(); } }}>
    <div class="lre-spread">
      <strong>{labels.history}</strong>
      <Button size="sm" onClick={props.onLeave}>{labels.back}</Button>
    </div>
    <span class="rpe-meta">{row.chat === null ? labels.none : labels.here} · {opening(row, list)}</span>
    <p class="rpe-line">{labels.limits}</p>
    {!row.eligible ? <p class="rpe-line">{labels.verify}</p> :
      result?.kind === "unavailable" ? <p class="lre-neg rpe-line" role="status">{labels.refused}</p> :
      pair ? <>
        <div class="lre-inline">
          <Button size="sm" disabled={!position} onClick={() => props.onPosition?.(row, position - 1)}>{labels.previousExchange}</Button>
          <span role="status">{position + 1} / {pairs.length}</span>
          <Button size="sm" disabled={position + 1 >= pairs.length} onClick={() => props.onPosition?.(row, position + 1)}>{labels.nextExchange}</Button>
        </div>
        <article key={position} class="lre-stack" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          <strong>{labels.question}</strong><p dir="auto">{pair.question}</p>
          <strong>{labels.answer}</strong><p dir="auto">{pair.answer}</p>
        </article>
      </> : <>
        <label class="lre-inline">
          <input type="checkbox" checked={custody} autoComplete="off" onChange={e => props.onCustody?.(row, e.currentTarget.checked)} />
          {labels.custody}
        </label>
        <Button variant="primary" disabled={!custody} busy={loading} onClick={() => props.onInspect?.(row)}>{labels.inspect}</Button>
      </>}
  </section>;
}

function ThreadList(props: { id: ListName; title: string; list: ListShown; open: string | null; onOpen(id: string): void; onMore(): void; onNewest?(): void; onChoose?(row: Earlier): void; selected?: Earlier }) {
  const { list } = props;
  if (list.items.length === 0 && !list.loading && list.problem === null) return null;
  return (
    <Section id={`talks-${props.id}`} title={props.title}>
      {list.problem === null ? null : <p class="lre-neg rpe-line">{list.problem}</p>}
      {list.items.length === 0 && list.loading ? <p class="lre-muted rpe-line">Reading the threads…</p> : null}
      <ul class="lre-list rpe-plain" data-talks={props.id}>
        {list.items.map(t => "kind" in t ? (
          <li key={t.id} class="lre-listrow" data-opening={t.id}>
            <button type="button" class="lre-listrow-hit" disabled={list.loading || !!list.problem}
              aria-current={props.selected === t ? "page" : undefined} onClick={() => props.onChoose?.(t)}>
              <span class="lre-listrow-content"><span class="lre-listrow-text">
                <span class="lre-listrow-title">{labels.earlier}</span>
                <span class="lre-listrow-sub">{opening(t, list)}</span>
              </span></span>
            </button>
          </li>
        ) : (
          <ThreadLine key={t.id} talk={t} open={t.id === props.open} onOpen={() => props.onOpen(t.id)} />
        ))}
      </ul>
      {list.displaced ? <Button onClick={props.onNewest}>{labels.start}</Button> : null}
      {list.next === null ? null : (
        <Button busy={list.loading} onClick={props.onMore}>
          More threads
        </Button>
      )}
    </Section>
  );
}

/** What the Assistant is, and things to ask it, where there is no thread. */
function Welcome(props: { onAsk(text: string): void }) {
  return (
    <Empty icon="sparkle" title="Your Assistant">
      <span>Your own agent outside the story: it reads every part of RPE and its documents, and on your word does what a page would, saying what each change did, with its Undo. Ask it, for instance:</span>
      <ul class="lre-stack rpe-plain" data-talk-asks>
        {ASKS.map((ask) => (
          <li key={ask}>
            <Button size="sm" variant="secondary" onClick={() => props.onAsk(ask)}>
              {ask}
            </Button>
          </li>
        ))}
      </ul>
    </Empty>
  );
}

/** What a row says once its changes were taken back, by this page or another road. */
const UNDONE_ALREADY = "Undone already.";

/** One Undo of a tool call: what its changes did, their numbers small beside it, and the Undo, or what its Undo said. */
function ChangeLine(props: { allowed: boolean; row: ChangeRow; said: string | undefined; busy: boolean; onUndo(): void }) {
  const { row } = props;
  return (
    <li class="rpe-talk-change" data-change={row.change}>
      <span class="rpe-talk-change-words">
        <span class="rpe-line">{row.words}</span>
        <span class="rpe-meta">{row.ids.length === 1 ? `change ${row.ids[0]}` : `changes ${row.ids.join(", ")}`}</span>
      </span>
      {row.size > row.ids.length ? <span class="rpe-meta">{`Showing ${row.ids.length} of ${row.size} changes in this edit.`}</span> : null}
      {props.said === undefined && props.allowed && row.size === row.ids.length ? (
        <Button icon="undo" busy={props.busy} onClick={props.onUndo}>
          Undo
        </Button>
      ) : props.said === undefined ? null : (
        <span class="rpe-line" data-undone>
          {props.said}
        </span>
      )}
    </li>
  );
}

type ChangeControls = Pick<AssistantViewProps, "onUndo" | "onChanges" | "onRange" | "onDismiss">;

function focusChanges(event: MouseEvent) {
  if (event && event.currentTarget instanceof HTMLElement) event.currentTarget.parentElement?.focus({ preventScroll: true });
}

function Parts(props: ChangeControls & { entry: TalkEntryShown; thread: ThreadShown }) {
  const { entry, thread } = props;
  const current = thread.part?.source === entry ? thread.part : undefined;
  const fields: Field[] = entry.kind === "tool" ? ["arguments", "answer"] : ["text"];
  return <>
    {entry.kind === "user" && entry.placement && !entry.steer && !entry.followUp && !entry.unanswered ? <span class="rpe-meta">{entry.placement}</span> : null}
    {entry.state && entry.state !== "completed" ? <span class="rpe-meta">{entry.state}</span> : null}
    {entry.partial ? <span class="rpe-meta">{labels.partial}</span> : null}
    {entry.partial && fields.map(field => {
      const size = entry.sizes?.[field];
      if (!size || (entry.kind !== "tool" && entry.text.length === size)) return null;
      return <Button key={field} size="sm" disabled={!entry.revision || thread.stale || !thread.pageGeneration}
        onClick={() => props.onRange?.(entry, field)}>{labels.range} · {field} ({size})</Button>;
    })}
    {current && <div class="lre-stack" aria-live="polite">
      {current.loading && <span class="rpe-meta">{labels.pending}</span>}
      {current.problem && <span class="rpe-meta">{current.problem}</span>}
      {current.value && <>
        <span class="rpe-meta">{current.field} · {current.value.from}–{current.value.to} / {current.value.total}</span>
        <Pre text={current.value.text ?? ""} mono={current.field === "arguments"} />
        {current.value.next !== undefined && <Button size="sm" onClick={() => props.onRange?.(entry, current.field, true)}>{labels.next}</Button>}
      </>}
      <Button size="sm" onClick={props.onDismiss}>{labels.dismiss}</Button>
    </div>}
  </>;
}

function reveal(event: MouseEvent, stint: string) {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  const rows = event.currentTarget.closest("[data-talk-open]")?.querySelectorAll<HTMLElement>("[data-stint]");
  const row = rows && Array.from(rows).find(el => el.dataset.stint === stint);
  row?.focus();
  row?.scrollIntoView({ block: "nearest" });
}

function ToolEntry(props: ChangeControls & { entry: Tool; thread: ThreadShown }) {
  const { entry, thread } = props;
  const { words, receipt } = answerParts(entry.answer);
  const running = entry.state === "pending" && currentWork(thread) && entry.work?.run === thread.work.run &&
    entry.work?.generation === thread.work.generation;
  const linked = thread.workProblem || thread.stale ? [] : children(entry, thread.work);
  const drill = thread.drill?.source === entry ? thread.drill : undefined;
  const page = drill?.page ?? entry;
  const rows = changeRows(page);
  const current = !thread.stale && thread.talk.state === "open" && !thread.problem;
  const state = page.changeState;
  const more = page.changeNext !== undefined || state === "pending";
  const status = state && {
    pending: "Changes pending.",
    oversize: "Some changes are too large to display.",
    uncertain: "Change ownership is uncertain.",
    malformed: "Some changes could not be verified.",
  }[state];
  const title = toolTitle(entry.tool, entry.arguments);
  return (
    <li class="rpe-talk-tool lre-stack" data-entry={entry.id} data-tool={entry.tool}>
      <div class="lre-spread">
        <span class="lre-stack">
          <span class="rpe-talk-tool-name" data-called={title.name}>
            {title.name}
          </span>
          {title.through === null ? null : <span class="rpe-meta">{`through ${title.through}`}</span>}
          {title.searched === null ? null : <span class="rpe-line" data-searched>{`Looked for tools: “${title.searched}”`}</span>}
        </span>
        {entry.error === true && !entry.state ? <Badge tone="neg">failed</Badge> : running ? <Badge tone="accent">running</Badge> : null}
      </div>
      <Parts {...props} />
      {linked.length ? linked.map(a => <Button key={a.stint} size="sm" onClick={e => reveal(e, a.stint)}>
        {labels.related} · {displayName(a.name)} · {displayName(a.id)}
      </Button>) : entry.work && <span class="rpe-meta">{labels.noLink}</span>}
      <Disclosure summary="What it was asked">
        <Pre text={entry.partial && entry.arguments === null ? labels.missing : json(entry.arguments)} />
      </Disclosure>
      {words === "" ? null : (
        <Disclosure summary={entry.error === true ? "How it failed" : "Its answer"}>
          <Pre text={words} mono={false} />
        </Disclosure>
      )}
      {receipt === null || receipt.changed.length === 0 || rows.some((row) => row.own) ? null : <p class="rpe-line" data-receipt>{`It changed: ${receipt.changed.join(", ")}.`}</p>}
      {status ? <span class="rpe-meta">{status}</span> : null}
      {current && props.onChanges && (more || drill) ? (
        <div class="lre-stack" tabIndex={-1} aria-label="Tool changes" role="group">
          {more ? <Button block busy={drill?.loading} disabled={thread.drill?.loading} onClick={(event) => {
            focusChanges(event);
            props.onChanges?.(page);
          }}>{state === "pending" ? "Load changes" : "Next changes"}</Button> : null}
          {drill ? <Button block onClick={(event) => {
            focusChanges(event);
            props.onChanges?.(page, true);
          }}>Back to first changes</Button> : null}
          <span role="status">{drill?.problem ?? (drill?.loading ? "Reading changes…" : drill ? `${page.changes.length} changes shown.` : "")}</span>
        </div>
      ) : null}
      {rows.length === 0 ? null : (
        <ul class="rpe-plain lre-stack" data-changes>
          {rows.map((row) => {
            const reply = thread.undone[row.change];
            const said = reply ? reply.get(page) ?? "Checking changes…" : row.undone ? UNDONE_ALREADY : undefined;
            return (
              <ChangeLine key={row.change} row={row} said={said} allowed={current && !state && !drill?.loading && !drill?.problem}
                busy={row.ids.some((id) => thread.busy.includes(id))} onUndo={() => props.onUndo(row.change, page)} />
            );
          })}
        </ul>
      )}
    </li>
  );
}

/** Whose answer it is, as its quiet line names it: the Assistant, or the definition it talks with where that is another. */
function answerer(definition: string | undefined): string {
  return definition === undefined || definition === "" || definition === "assistant" ? "Assistant" : definition;
}

function Entry(props: ChangeControls & { entry: TalkEntryShown; thread: ThreadShown }) {
  const { entry } = props;
  if (entry.kind === "user") {
    const joined = joinedWords(entry);
    return (
      <li class="rpe-talk-user lre-stack" data-entry={entry.id} data-joined={joined === null ? undefined : entry.steer === true ? "steer" : "follow-up"} data-unanswered={entry.unanswered === true ? "true" : undefined} data-too-large={entry.tooLarge === undefined ? undefined : "true"}>
        <span class="rpe-meta">{`You · ${when(entry.at)}`}</span>
        <Pre text={entry.text} mono={false} />
        <Parts {...props} />
        {joined === null ? null : <span class="rpe-meta">{joined}</span>}
        {entry.unanswered === true ? <span class="rpe-meta">{UNANSWERED_WORDS}</span> : null}
        {entry.tooLarge === undefined ? null : <span class="rpe-meta">{tooLargeWords(entry.tooLarge)}</span>}
      </li>
    );
  }
  if (entry.kind === "agent") {
    return (
      <li class="rpe-talk-agent lre-stack" data-entry={entry.id}>
        <span class="rpe-meta rpe-talk-who">{`${answerer(entry.agent.definition)} · ${when(entry.at)}`}</span>
        {entry.text === "" ? null : markdown(entry.text, "rpe-written-text")}
        <Parts {...props} />
        {entry.error === true ? <p class="lre-neg rpe-line">This answer failed or was stopped before it was done.</p> : null}
      </li>
    );
  }
  return <ToolEntry {...props} entry={entry} />;
}

/** What the agent writes as it comes, after the entries read. */
function TailView(props: { tail: Tail; working: boolean }) {
  const { tail } = props;
  if (tail.content === "" && tail.progress === null && tail.error === null) return props.working ? <li class="lre-muted rpe-line" data-talk-working>It is at work…</li> : null;
  return (
    <li class="rpe-talk-agent lre-stack" data-talk-tail>
      {tail.content === "" ? null : <span class="rpe-meta rpe-talk-who">Assistant · writing now</span>}
      {tail.incomplete ? <p class="lre-muted rpe-line">Live answer incomplete · missing text unknown until the answer is saved.</p> : null}
      {tail.progress === null ? null : <p class="lre-muted rpe-line">{tail.progress}</p>}
      {tail.content === "" ? null : markdown(tail.content, "rpe-written-text rpe-stream")}
      {tail.error === null ? null : <p class="lre-neg rpe-line">{`Its answer failed: ${tail.error}`}</p>}
    </li>
  );
}

function elapsed(now: number, since: number): string {
  return now < since ? "elapsed time unknown" : duration(now - since);
}

// The run, revision and provider call identify actions, never people.
function displayName(value: string, fallback = "helper") {
  return /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|[0-9a-f]{64}/i.test(value) ? fallback : value;
}

function activityTitle(t: ThreadShown) {
  const { work, talk } = t;
  const aligned = work.generation === talk.generation && (!talk.run || work.run === talk.run);
  if (t.workProblem === "preparing") return labels.preparing;
  if (!talk.run) {
    if (talk.stoppable && !work.ended) return labels.parked;
    if (!aligned || !work.agents.length) return t.moreWork ? labels.more : null;
  }
  if (t.loading) return labels.pending;
  if ((t.workProblem || !aligned) && (talk.run || !work.ended)) {
    if (aligned && work.agents.length) return t.workProblem === labels.more ? labels.more : labels.incomplete;
    if (t.workProblem) return t.workProblem === "offline" ? "Current activity unknown: offline" : "Current activity unknown.";
    return labels.noActivity;
  }
  const helpers = work.agents.filter(a => a.parent);
  const done = helpers.filter(a => a.status === "done").length;
  const failed = helpers.filter(a => a.status === "failed").length;
  if (helpers.length) return [counted(helpers.length, "helper"), `${done} done`, failed && `${failed} failed`].filter(Boolean).join(" · ");
  if (work.ended) return "Finished";
  if (work.asks.some(a => a.approval && !a.answer)) return "Waiting for approval";
  if (talk.run) return work.agents.length ? "In progress" : labels.preparing;
  return work.run ? labels.noActivity : labels.idle;
}

function Work(props: { thread: ThreadShown; now: number }) {
  const { work, talk } = props.thread;
  const current = currentWork(props.thread);
  if (work.generation !== talk.generation || talk.run && talk.run !== work.run || !work.agents.length) return null;
  return (
    <ul class="rpe-plain lre-stack" data-talk-activity>
      {taskTree(work).map(({ agent, depth }, index) => {
        const waiting = current && agent.status === null;
        const approval = waiting && work.asks.some((a) => a.agent === agent.id && a.answer === null && a.approval !== null);
        const failed = agent.status === "failed" || agent.status === "limit" || agent.status === "stopped";
        const status = agent.status === "done" && agent.result === null && agent.partial !== null ? "incomplete" :
          agent.status ?? (approval ? "awaiting approval" : waiting ? "working" : "last seen");
        return (
          <li key={agent.stint} class="rpe-talk-tool lre-stack" data-worker={agent.id} data-stint={agent.stint}
            data-depth={depth} tabIndex={-1} style={{ marginInlineStart: `${Math.min(4, depth)}em` }}>
            <div class="lre-spread">
              <strong>{agent.parent === null ? answerer(displayName(agent.name, "Assistant")) : `Helper · ${displayName(agent.id, String(index + 1))} · ${answerer(displayName(agent.name))}`}</strong>
              <Badge tone={failed ? "neg" : "accent"}>{status}</Badge>
            </div>
            {waiting && agent.model !== null ? <span class="rpe-line">{`Waiting for ${displayName(agent.model.name, "the model")} · ${elapsed(props.now, agent.model.since)}`}</span> : null}
            {waiting ? agent.tools.map((tool) => {
              const helpers = work.agents.filter((a) => a.parent?.run === tool.run && a.parent.agent === agent.id && a.parent.call === tool.call && a.status === null);
              const name = displayName(tool.name, displayName(tool.name.split(": ")[0]!, "tool"));
              const who = helpers.length === 0 ? name : `${name}: ${helpers.map((a) => displayName(a.id, displayName(a.name))).join(", ")}`;
              return <span key={tool.call} class="rpe-line">{`Waiting for ${who} · ${elapsed(props.now, tool.since)}`}</span>;
            }) : null}
            {agent.failure === null ? null : <span class="lre-neg rpe-line">{agent.failure}</span>}
            {agent.partial === null ? null : <><span class="rpe-meta">Partial output · not a final result.</span><Pre text={agent.partial} mono={false} /></>}
            {agent.result === null ? null : (
              <><span class="rpe-meta">{agent.status === "done" ? "Result" : "Output · outcome unknown"}</span><Pre text={agent.result} mono={false} /></>
            )}
            {agent.summary === null ? null : (
              <Disclosure summary="Thinking summary"><Pre text={agent.summary} mono={false} /></Disclosure>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function AskLine(props: { ask: TalkAsk; available: boolean; now: number; busy: boolean; onAnswer(go: boolean): void }) {
  const { ask } = props;
  if (ask.answer !== null) return <li class="rpe-line" data-ask={ask.callId}>{`Your word on ${ask.tool}: ${ask.answer.go ? "go ahead" : "no"}.`}</li>;
  return (
    <li data-ask={ask.callId}>
      <Banner
        tone="warn"
        icon="lock"
        title={`It waits for your word before ${ask.tool}`}
        actions={
          !props.available ? undefined : (
            <>
              <Button size="sm" variant="primary" busy={props.busy} onClick={() => props.onAnswer(true)}>
                Go ahead
              </Button>
              <Button size="sm" variant="danger" disabled={props.busy} onClick={() => props.onAnswer(false)}>
                No
              </Button>
            </>
          )
        }
      >
        <span>{`${displayName(ask.agent)} · ${ask.lane} · waiting ${elapsed(props.now, ask.since)}${!props.available ? ` · ${labels.approval}` : ""}`}</span>
      </Banner>
    </li>
  );
}

/** Closes the menu a press in it came from. */
function shutMenu(event: MouseEvent): void {
  (event.currentTarget as HTMLElement | null)?.closest("details")?.removeAttribute("open");
}

/** Keep Refresh available without the activity panel. Escape returns focus to the menu button. */
function ThreadMenu(props: { refresh?: () => void; close: { busy: boolean; onClose(): void } }) {
  return (
    <details
      class="rpe-talk-menu"
      data-talk-menu
      onKeyDown={(event) => {
        const menu = event.currentTarget as HTMLDetailsElement;
        if (event.key !== "Escape" || !menu.open) return;
        event.preventDefault();
        menu.removeAttribute("open");
        menu.querySelector("summary")?.focus();
      }}
    >
      <summary class="lre-iconbtn ghost" aria-label="The thread's menu" title="The thread's menu">
        <Icon name="more" />
      </summary>
      <div class="rpe-talk-menu-list" role="group" aria-label="The thread's menu">
        <button type="button" onClick={event => { shutMenu(event); props.refresh?.(); }}>{labels.refresh}</button>
        <button
          type="button"
          disabled={props.close.busy}
          onClick={(event) => {
            shutMenu(event);
            props.close.onClose();
          }}
        >
          <Icon name="close" size={16} />
          <span class="rpe-talk-menu-words">
            <span>Close thread</span>
            <span class="rpe-meta">It stays listed, and a message opens it again.</span>
          </span>
        </button>
      </div>
    </details>
  );
}

/** Fits the box to its draft, a line at a time, up to the height its style allows; then it scrolls inside itself. Opened to the page, the style alone sizes it. */
function fitBox(area: HTMLTextAreaElement | null): void {
  if (area === null || area.closest("[data-drafting]") !== null) {
    if (area !== null) area.style.height = "";
    return;
  }
  area.style.height = "auto";
  area.style.height = `${area.scrollHeight + area.offsetHeight - area.clientHeight}px`;
}

/** What Send does while it works, by `talk.whileBusy`. */
function whileBusyWords(whileBusy: AssistantViewProps["whileBusy"]): string {
  return whileBusy === "follow-up" ? "Sent now, it waits until it has finished what it is doing" : "Sent now, it joins the work under way";
}

function RecordChoice({ shown, starting, draft, offline, onRecord }: AssistantViewProps) {
  const pick = shown.selection;
  if (!onRecord || starting || !shown.thread || shown.thread.recent || shown.history) return null;
  const cancel = () => onRecord("cancel", pick);
  if (!pick) return !offline && canSelect(shown) ?
    <div data-record-open><Button size="sm" onClick={() => onRecord("open")}>{records.open}</Button></div> : null;
  const name = (type: string) => type === "input" || type === "release" || type === "saved" ? records.type[type] : records.other;
  return <div class="lre-stack" data-record-picker role="region" aria-label={records.open} tabIndex={-1}
    style={{ maxHeight: "min(32vh, 18rem)", overflowY: "auto", minWidth: 0 }}
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    }}>
    <div class="lre-spread">
      <strong class="rpe-line" role="status">{pick.kind === "loading" ? labels.pending :
        pick.kind === "checking" ? records.checking :
        pick.kind === "problem" ? records[pick.reason] :
        pick.kind === "attached" ? [records.attached, records.type[pick.type]].join(" · ") :
        pick.kind === "preview" ? records.type[pick.type] : records.choose}</strong>
      <Button size="sm" onClick={cancel}>{pick.kind === "attached" ? records.remove :
        pick.kind === "problem" ? records.dismiss : records.cancel}</Button>
    </div>
    {pick.kind === "choices" && <div class="lre-inline">
      {pick.types.map(type => <Button key={type} onClick={() => onRecord(type, pick)}>{records.type[type]}</Button>)}
    </div>}
    {pick.kind === "preview" && <>
      <strong>{records.focus} · {name(pick.focus)}</strong>
      {pick.missing && <p class="rpe-line">{records.missing}</p>}
      {pick.links.length ? <ul class="lre-stack">{pick.links.map((link, i) => {
        const [source, result] = link.direction === "from" ? [pick.focus, link.type] : [link.type, pick.focus];
        return <li class="rpe-line" key={i}>
          {[name(result), records.relation[link.relation], name(source)].join(" · ")}
          <div class="rpe-meta">{[records.strength[link.strength], records.category[link.category],
            link.unavailable && records.missing].filter(Boolean).join(" · ")}</div>
          {source === "release" && result === "saved" && link.relation === "replacement" && records.changedSave}
        </li>;
      })}</ul> : <p>{records.noLinks}</p>}
      <div class="rpe-meta">{records.active} · {pick.active} · {records.owed} · {pick.owed}</div>
      <p class="rpe-line">{[pick.unknown && records.coverage, pick.uncertain && records.partial,
        pick.truncated && records.truncated, pick.more && records.more].filter(Boolean).join(" ")}</p>
      {pick.more && <Button onClick={() => onRecord("next", pick)}>{records.next}</Button>}
      <p class="rpe-line">{records.limits} {records.retained}</p>
      {!draft.trim() && <span class="rpe-meta">{records.draft}</span>}
      <Button variant="primary" disabled={!draft.trim()} onClick={() => onRecord("attach", pick)}>{records.attach}</Button>
    </>}
  </div>;
}

function Composer(props: AssistantViewProps & { working: boolean; label: string }) {
  const { shown } = props;
  const disabled = (!!shown.selection && shown.selection.kind !== "attached") ||
    props.draft.trim() === "" || !!props.offline || !!shown.thread?.stale || !!shown.thread?.loading || !!shown.thread?.problem;
  const sendable = !disabled && !shown.sending;
  const send = () => {
    if (sendable) props.onSend();
  };
  const sends = enterSends(props.enterMode, props.touch);
  return (
    <form
      class="lre-stack rpe-talk-composer"
      data-talk-composer
      data-drafting={props.drafting ? "yes" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {props.drafting ? (
        <div class="lre-spread">
          <strong>{props.label}</strong>
          <Button size="sm" variant="ghost" icon="shrink" onClick={() => props.onDrafting(false)}>
            {props.starting ? "Back" : "Back to the thread"}
          </Button>
        </div>
      ) : null}
      {props.starting && shown.chat !== null ? (
        <fieldset class="lre-inline" data-talk-where>
          <label>
            <input type="radio" name="talk-where" checked={props.inChat} onChange={() => props.onInChat(true)} /> Of this chat
          </label>
          <label>
            <input type="radio" name="talk-where" checked={!props.inChat} onChange={() => props.onInChat(false)} /> Of no chat
          </label>
        </fieldset>
      ) : null}
      {shown.sendProblem === null ? null : <p class="lre-neg rpe-line">{`Not sent: ${shown.sendProblem} Your words are still here to send again.`}</p>}
      {shown.selection && <RecordChoice {...props} />}
      <div class="rpe-talk-under" data-touch={props.touch && !props.drafting ? "yes" : undefined}>
        {!shown.selection && <RecordChoice {...props} />}
        <select class="rpe-talk-enter" aria-label="What Enter does" title={enterWords(props.enterMode, props.touch)} value={props.enterMode} onChange={(event) => props.onEnterMode(event.currentTarget.value as EnterMode)}>
          {ENTER_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {enterChoiceWords(mode, props.touch)}
            </option>
          ))}
        </select>
        {props.drafting ? null : (
          <Button size="sm" variant="ghost" icon="expand" onClick={() => props.onDrafting(true)}>
            Write at length
          </Button>
        )}
      </div>
      <div class="rpe-talk-box">
        <textarea
          class="lre-input rpe-talk-input"
          aria-label={props.label}
          rows={1}
          value={props.draft}
          placeholder={props.label}
          enterkeyhint={sends ? "send" : "enter"}
          autocapitalize="sentences"
          autocorrect="on"
          spellcheck
          ref={(area) => fitBox(area)}
          onInput={(event) => {
            fitBox(event.currentTarget);
            props.onDraft(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (enterAction(event, props.enterMode, props.touch) !== "send") return;
            event.preventDefault();
            send();
          }}
        />
        <div class="rpe-talk-actions">
          {/* New words came below while he reads further up: the way down sits by Send, over none of the rows he reads. */}
          {props.behind && !props.drafting ? <IconButton icon="chevron-down" label="Jump to the latest" variant="secondary" onClick={props.onLatest} /> : null}
          {shown.thread && stopTarget(shown.thread) ? (
            <Button variant="danger" busy={shown.thread?.busy.includes("stop")} onClick={props.onStop}>
              Stop
            </Button>
          ) : props.working ? <span class="rpe-meta">{labels.stop}</span> : null}
          <Button type="submit" variant="primary" icon="send" busy={shown.sending} disabled={disabled}>
            Send
          </Button>
        </div>
      </div>
      {props.working ? (
        <span class="rpe-meta" data-talk-sends>
          {whileBusyWords(props.whileBusy)}
        </span>
      ) : null}
      {props.enterProblem === null ? null : <p class="lre-neg rpe-line">{props.enterProblem}</p>}
    </form>
  );
}

// Only a completed detail read can offer this location. Socket updates
// and list items alone cannot establish the current thread generation.
function liveLink(props: AssistantViewProps, thread: ThreadShown) {
  const talk = thread.talk;
  const { id, run, generation, stoppable } = talk;
  if (thread.recent || !props.onLive || props.offline || props.shown.open !== id || thread.stale !== false || thread.loading || thread.problem
    || talk.chat !== null || talk.state !== "open" || !run || !generation || !talk.rev || !talk.epoch
    || stoppable?.run !== run || stoppable.generation !== generation || stoppable.rev !== talk.rev
    || stoppable.epoch !== talk.epoch || thread.work.run === run && thread.work.ended) return null;
  return <Button size="sm" onClick={() => props.onLive?.(id, run, generation)}>{liveWords.live}</Button>;
}

type OpenProps = AssistantViewProps & { thread: ThreadShown };

function Decisions(props: OpenProps & { clock: number }) {
  const { thread, clock } = props;
  const { work, board } = thread;
  const active = currentWork(thread);
  return <div class="lre-stack" data-decisions>
    {thread.talk.run && !thread.workProblem && thread.stale && (!board || !active) && <span class="rpe-meta">{labels.unknownWait}</span>}
    {active && board?.waits?.filter(w => w.ended === undefined).map(w => {
      const r = w.reason;
      const target = r.on === "player" || r.on === "approval" ? "" :
        r.on === "answer" ? [r.tool, ...r.from].join(" · ") : r.on === "join" ? r.pieces.join(", ") :
        r.on === "hold" ? r.reason : r.on === "carry" ? `${r.root} · ${r.done}/${r.of}` : "";
      return <span key={w.id} class="rpe-line">{[w.agent && displayName(w.agent.id), labels.waits, r.on, displayName(target, ""), elapsed(clock, w.since)].filter(Boolean).join(" · ")}</span>;
    })}
    {active && board?.asking?.map(q => {
      const busy = thread.busy.includes(`answer:${q.id}`);
      return <form class="lre-stack" key={JSON.stringify([board.generation, board.run, q.agent.id, q.call, q.id, q.rev])}
        onSubmit={e => {
          e.preventDefault();
          const answer = new FormData(e.currentTarget).get("answer");
          if (typeof answer === "string" && answer.trim()) props.onRespond?.(q, answer);
        }}>
        <strong>{labels.question} · {displayName(q.agent.id)} · {elapsed(clock, q.at)}</strong>
        <Pre text={q.preview ?? labels.unknown} mono={false} />
        {canAnswer(thread, q) ? <>
          <textarea class="lre-input" aria-label={labels.answer} name="answer" required rows={2} />
          <div class="lre-inline">
            <Button type="submit" busy={busy}>{labels.answer}</Button>
            <Button disabled={busy} onClick={() => props.onRespond?.(q, "")}>{labels.go}</Button>
          </div>
        </> : <span class="rpe-meta">{labels.missing}</span>}
      </form>;
    })}
    {thread.talk.state !== "open" || !work.asks.length || work.ended || work.run !== thread.talk.run || thread.workProblem ||
        work.generation !== thread.talk.generation ? null : (
      <ul class="rpe-plain lre-stack" data-talk-asks-waiting>
        {work.asks.map(ask => {
          const id = approvalOf(thread, ask);
          return <AskLine key={JSON.stringify([work.generation, work.run, ask.agent, ask.callId, ask.question, ask.since])}
            ask={ask} available={!!id} now={clock} busy={!!id && thread.busy.includes(`approval:${id}`)}
            onAnswer={go => { if (id) props.onAnswer(id, go, ask); }} />;
        })}
      </ul>
    )}
    {thread.receipts?.map(r => <div key={r.op} class="rpe-meta" data-receipt={r.op}>
      {[labels.receipt, r.requested, r.state, r.reason && displayName(r.reason, "")].filter(Boolean).join(" · ")}
      {r.survivors?.length ? <span> · {labels.other} · {r.survivors.length}</span> : null}
      {r.state !== "effective" && r.state !== "refused" &&
        <Button size="sm" onClick={() => props.onCheck?.(r.op)}>{labels.check}</Button>}
    </div>)}
  </div>;
}

function SavedWork(props: OpenProps & { saved: TalkEntryShown[] }) {
  return <Disclosure summary={labels.saved}>
    <ol class="rpe-plain lre-stack" data-talk-saved>
      {threadRows(props.saved).map(row => "entry" in row ?
        <Entry key={row.entry.id} {...props} entry={row.entry} /> :
        <li key={row.work[0]?.id} class="rpe-talk-work" data-talk-work={row.work.length}>
          <Disclosure summary={row.summary}>
            <ol class="rpe-plain lre-stack">
              {row.work.map(entry => <Entry key={entry.id} {...props} entry={entry} />)}
            </ol>
          </Disclosure>
        </li>)}
    </ol>
  </Disclosure>;
}

function Activity(props: OpenProps & { saved: TalkEntryShown[]; clock: number; title: string }) {
  const { thread, shown } = props;
  const others = [...shown.lists.chat.items, ...shown.lists.none.items].filter((t): t is TalkShown =>
    !("kind" in t) && !!t.generation && !!t.run && (t.chat !== thread.talk.chat || t.id !== thread.talk.id));
  const memory = thread.memory;
  const connection = props.offline ?? props.connection;
  const lists = Object.values(shown.lists);
  return <aside class="lre-stack" aria-label={labels.work} data-work-pane
      style={props.wide ? { position: "sticky", top: 0, maxHeight: "calc(var(--rpe-room, 80vh) - 10rem)", overflowY: "auto" } : undefined}>
    <div class="lre-spread">
      <strong>{props.wide ? props.title : labels.work}</strong>
      <Button size="sm" onClick={props.onRefresh}>{labels.refresh}</Button>
    </div>
    {(connection || thread.checked) && <span class="rpe-meta">{[connection && `${labels.connection} · ${connection}`,
      thread.checked && `${labels.checked} ${when(thread.checked)}`].filter(Boolean).join(" · ")}</span>}
    {memory && <span class="rpe-meta">{labels.memory} · {bytesWords(memory.holds)}
      {memory.limit != null && ` / ${bytesWords(memory.limit)}`}</span>}
    <Work thread={thread} now={props.clock} />
    {thread.moreWork && !thread.stale && <Button size="sm" onClick={thread.moreWork}>Show more progress</Button>}
    {props.saved.length > 0 && <SavedWork {...props} />}
    <Disclosure summary={labels.other}>
      {!others.length && <span class="rpe-meta">{lists.some(l => l.problem) ? "Could not check other threads." :
        lists.some(l => l.loading) ? labels.pending : labels.noOther}</span>}
      {others.map(t => <Button key={JSON.stringify([t.chat, t.id, t.generation, t.run])} size="sm" onClick={() => props.onOpen(t.id)}>
        {t.chat === null ? "Of no chat" : "Of this chat"} · {t.first || when(t.opened)}
      </Button>)}
    </Disclosure>
  </aside>;
}

function ThreadView(props: OpenProps) {
  const { thread } = props;
  const working = !thread.recent && !!thread.talk.generation && atWork(thread.talk);
  const clock = (props.now ?? Date.now()) + thread.clockOffset;
  const main: TalkEntryShown[] = [], saved: TalkEntryShown[] = [];
  for (const entry of thread.entries) {
    if (entry.kind === "user" || (entry.kind === "agent" && entry.agent.id === thread.talk.agent &&
        entry.agent.definition === thread.talk.agent)) main.push(entry);
    else saved.push(entry);
  }
  const activity = activityTitle(thread);
  const title = [labels.work, activity].join(" · ");
  const showWork = !thread.recent && activity !== null;
  return (
    <div class="lre-stack" data-talk-open={thread.talk.id} data-layout={props.wide ? "wide" : "small"}>
      {liveLink(props, thread)}
      {thread.recent && <div class="lre-spread">
        <span class="rpe-meta">{labels.recent}</span>
        <Button size="sm" onClick={props.onRefresh}>{labels.refresh}</Button>
      </div>}
      {thread.problem && <div class="lre-spread"><p class="lre-neg rpe-line">{thread.problem}</p>
        {(!props.wide || !showWork) && <Button size="sm" onClick={props.onRefresh}>{labels.refresh}</Button>}</div>}
      <div class="lre-stack" style={props.wide && showWork ? { display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 40%)", alignItems: "start" } : undefined}>
        <div class="lre-stack">
          {thread.before && <Button size="sm" disabled={thread.stale} onClick={props.onEarlier}>Earlier messages</Button>}
          {thread.loading && !thread.entries.length && <p class="lre-muted rpe-line">Reading the thread…</p>}
          <ol class="rpe-plain lre-stack rpe-talk" data-talk-entries>
            {main.map(entry => <Entry key={entry.id} {...props} entry={entry} />)}
            {!thread.displaced && <TailView tail={thread.tail} working={working} />}
          </ol>
          {thread.displaced && <Button onClick={props.onLatest}>{labels.latest}</Button>}
          {!thread.recent && !showWork && saved.length > 0 && <SavedWork {...props} saved={saved} />}
        </div>
        {!showWork ? null : props.wide ? <Activity {...props} title={title} saved={saved} clock={clock} /> :
          <Disclosure summary={title}>
            <Activity {...props} title={title} saved={saved} clock={clock} />
          </Disclosure>}
      </div>
      {!!thread.talk.restartFailures && <p role="status" class="rpe-line">
        Recovery paused after {thread.talk.restartFailures} restarts at the same step. Your message is saved. Send a message to resume or use Stop to end this work.
      </p>}
      {!thread.recent && <Decisions {...props} clock={clock} />}
      {thread.said && <p class="rpe-line" data-talk-said>{thread.said}</p>}
      <Composer {...props} working={working} label={threadLabel(thread)} />
    </div>
  );
}

/** What the box is called in an open thread. */
function threadLabel(thread: ThreadShown): string {
  return thread.talk.state === "closed" ? "Your message (it opens the thread again)" : "Your message";
}

export function AssistantView(props: AssistantViewProps) {
  const { shown } = props;
  const opened = !!shown.history || shown.thread !== null || props.starting;
  const empty = !shown.lists.chat.problem && !shown.lists.none.problem && !shown.lists.chat.loading && !shown.lists.none.loading && shown.lists.chat.items.length === 0 && shown.lists.none.items.length === 0;
  if (!shown.history && props.drafting && opened) {
    // The box opened to take the page: the message alone, with Send and the way back.
    return (
      <div class="lre-stack rpe-page rpe-talk-drafting" data-page="assistant">
        <Composer {...props} working={shown.thread !== null && atWork(shown.thread.talk)} label={shown.thread !== null ? threadLabel(shown.thread) : "Your first message"} />
      </div>
    );
  }
  return (
    <div class="lre-stack rpe-page" data-page="assistant">
      {shown.history ? null : opened ? (
        // In a thread its title, the way back and its menu (Close thread) stay in reach at the top of the view, and
        // nothing else stands above the conversation.
        <div class="rpe-talk-head">
          <PageHeader
            title={shown.thread === null ? "A new thread" : shown.thread.talk.first === "" ? "A thread" : shown.thread.talk.first}
            {...(shown.thread === null ? {} : { subtitle: `${shown.thread.talk.chat === null ? "Of no chat" : "Of this chat"} · opened ${when(shown.thread.talk.opened)}${shown.thread.talk.state === "closed" ? " · closed" : ""}` })}
            onBack={() => props.onOpen(null)}
            backLabel="the threads"
            actions={shown.thread !== null && shown.thread.talk.state === "open" ? <ThreadMenu refresh={props.onRefresh} close={{ busy: !!shown.thread.stale || !!shown.thread.problem || shown.thread.loading || shown.thread.busy.includes("close"), onClose: props.onClose }} /> : undefined}
          />
        </div>
      ) : (
        <PageHeader title="Assistant" subtitle="Your own agent outside the story: it reads RPE and its documents, and works with you on your word." />
      )}
      {props.offline === null ? null : (
        <Banner tone="neg" icon="alert" title="No connection to RPE">
          <span>{props.offline}</span>
        </Banner>
      )}
      {shown.unavailable === null ? null : (
        <Banner tone="warn" icon="alert" title="The Assistant cannot work here yet">
          <span>{shown.unavailable}</span>
        </Banner>
      )}
      <div class="rpe-files-split" data-open={opened ? "yes" : "no"}>
        <div class="rpe-files-browser lre-stack" data-talk-lists>
          <Button variant="primary" icon="plus" onClick={props.onStart}>
            New thread
          </Button>
          <ThreadList id="chat" title={`This chat's threads${shown.lists.chat.items.length === 0 ? "" : ` (${counted(shown.lists.chat.items.length, "thread")})`}`} list={shown.lists.chat} onChoose={props.onChoose} selected={shown.history?.row} open={shown.open} onOpen={(id) => props.onOpen(id)} onNewest={() => props.onNewest?.("chat")} onMore={() => props.onMore("chat")} />
          <ThreadList id="none" title="Threads of no chat" list={shown.lists.none} onChoose={props.onChoose} selected={shown.history?.row} open={shown.open} onOpen={(id) => props.onOpen(id)} onNewest={() => props.onNewest?.("none")} onMore={() => props.onMore("none")} />
          {empty && shown.unavailable === null && !opened ? <Welcome onAsk={(ask) => { props.onDraft(ask); props.onStart(); }} /> : null}
        </div>
        {opened ? (
          <div class="lre-stack rpe-open-session">
            {shown.history ? <EarlierView {...props} history={shown.history} /> : shown.thread !== null ? (
              <ThreadView {...props} thread={shown.thread} />
            ) : (
              <div class="lre-stack" data-talk-new>
                {props.draft.trim() === "" ? <Welcome onAsk={props.onDraft} /> : null}
                <Composer {...props} working={false} label="Your first message" />
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
