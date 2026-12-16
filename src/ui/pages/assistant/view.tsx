// How the Assistant page draws what `desk.ts` knows (DESIGN-agents item 3, "Page Assistant"): the threads of the chat and of no
// chat, the one open as a conversation (his messages, the agent's words as Markdown, what each helper returned, its summary, each
// tool call with its name, what it was asked, its answer, what it changed and an Undo per change, the calls that changed nothing
// folded into one line; an error said plainly), what the agent writes as it comes, the approval asks of its run with their answers,
// and the message box: it grows with the draft, opens to take the page for a long one, says and
// sets what Enter does (`composer.ts`), stays live while the agent works with Stop beside Send, and carries the way to the latest
// words when he reads further up. Pure: the page gives it all.

import type { TalkAsk, TalkEntryShown, TalkShown } from "../../../shared/api";
import { Badge, Banner, Button, Disclosure, Empty, IconButton, PageHeader, Pre, Section } from "../../../frontend/components";
import { words as liveWords } from "../../board/desktop-words";
import { Icon } from "../../icons";
import { markdown } from "../../markdown";
import { counted, duration, json, when } from "../../words";
import type { AssistantShown, ListName, ListShown, ThreadShown } from "./desk";
import { type EnterMode, ENTER_MODES, enterAction, enterChoiceWords, enterSends, enterWords } from "./composer";
import { answerParts, atWork, changeRows, type ChangeRow, type Tool, joinedWords, type Tail, threadRows, tooLargeWords, toolTitle, UNANSWERED_WORDS } from "./model";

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
  onLive?(session: string, run: string, generation: string): void;
  onStart(): void;
  onSend(): void;
  onMore(list: ListName): void;
  onEarlier(): void;
  onStop(): void;
  onClose(): void;
  onUndo(change: number, page: Tool): void;
  onChanges?(page: Tool, back?: boolean): void;
  onAnswer(approval: string, go: boolean): void;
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
            {atWork(talk) ? <Badge tone="accent">at work</Badge> : null}
            {talk.state === "closed" ? <Badge>closed</Badge> : null}
          </span>
        </span>
      </button>
    </li>
  );
}

function ThreadList(props: { id: ListName; title: string; list: ListShown; open: string | null; onOpen(id: string): void; onMore(): void }) {
  const { list } = props;
  if (list.items.length === 0 && !list.loading && list.problem === null) return null;
  return (
    <Section id={`talks-${props.id}`} title={props.title}>
      {list.problem === null ? null : <p class="lre-neg rpe-line">{list.problem}</p>}
      {list.items.length === 0 && list.loading ? <p class="lre-muted rpe-line">Reading the threads…</p> : null}
      <ul class="lre-list rpe-plain" data-talks={props.id}>
        {list.items.map((t) => (
          <ThreadLine key={t.id} talk={t} open={t.id === props.open} onOpen={() => props.onOpen(t.id)} />
        ))}
      </ul>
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

type ChangeControls = Pick<AssistantViewProps, "onUndo" | "onChanges">;

function focusChanges(event: MouseEvent) {
  if (event && event.currentTarget instanceof HTMLElement) event.currentTarget.parentElement?.focus({ preventScroll: true });
}

function ToolEntry(props: ChangeControls & { entry: Tool; thread: ThreadShown }) {
  const { entry, thread } = props;
  const { words, receipt } = answerParts(entry.answer);
  const running = entry.answer === "" && entry.error !== true && atWork(thread.talk);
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
        {entry.error === true ? <Badge tone="neg">failed</Badge> : running ? <Badge tone="accent">running</Badge> : null}
      </div>
      <Disclosure summary="What it was asked">
        <Pre text={json(entry.arguments)} />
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
        {entry.error === true ? <p class="lre-neg rpe-line">This answer failed or was stopped before it was done.</p> : null}
      </li>
    );
  }
  return <ToolEntry entry={entry} thread={props.thread} onUndo={props.onUndo} onChanges={props.onChanges} />;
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

/** A helper's last words are not proof it finished. A parent's completion is not proof its helpers succeeded. */
function Work(props: { thread: ThreadShown; now: number }) {
  const { work, talk, workProblem } = props.thread;
  const current = !work.ended && talk.run !== null && talk.run === work.run && workProblem === null;
  if (talk.run !== null && talk.run !== work.run) return <p class="rpe-meta">Activity unknown.</p>;
  if (!work.agents.length) return talk.run !== null || workProblem !== null ? <p class="rpe-meta">Activity unknown.</p> : null;
  return (
    <ul class="rpe-plain lre-stack" data-talk-activity>
      {work.agents.map((agent) => {
        const waiting = current && agent.status === null;
        const approval = waiting && work.asks.some((a) => a.agent === agent.id && a.answer === null && a.approval !== null);
        const failed = agent.status === "failed" || agent.status === "limit" || agent.status === "stopped";
        const status = agent.status === "done" && agent.result === null && agent.partial !== null ? "incomplete" :
          agent.status ?? (approval ? "awaiting approval" : waiting && (agent.model || agent.tools.length) ? "working" : "unknown");
        return (
          <li key={agent.stint} class="rpe-talk-tool lre-stack" data-worker={agent.id}>
            <div class="lre-spread">
              <strong>{agent.parent === null ? answerer(agent.name) : `${agent.name} · ${agent.id}`}</strong>
              <Badge tone={failed ? "neg" : "accent"}>{status}</Badge>
            </div>
            {waiting && agent.model !== null ? <span class="rpe-line">{`Waiting for ${agent.model.name} · ${elapsed(props.now, agent.model.since)}`}</span> : null}
            {waiting ? agent.tools.map((tool) => {
              const helpers = work.agents.filter((a) => a.parent?.run === tool.run && a.parent.agent === agent.id && a.parent.call === tool.call && a.status === null);
              const who = helpers.length === 0 ? tool.name : `${tool.name}: ${helpers.map((a) => a.id).join(", ")}`;
              return <span key={tool.call} class="rpe-line">{`Waiting for ${who} · ${elapsed(props.now, tool.since)}`}</span>;
            }) : null}
            {agent.failure === null ? null : <span class="lre-neg rpe-line">{agent.failure}</span>}
            {agent.partial === null ? null : <><span class="rpe-meta">Partial output · not a final result.</span><Pre text={agent.partial} mono={false} /></>}
            {agent.result === null ? (agent.parent !== null && !waiting ? <span class="rpe-meta">Result unknown.</span> : null) : (
              <><span class="rpe-meta">{agent.status === "done" ? "Result" : "Output · outcome unknown"}</span><Pre text={agent.result} mono={false} /></>
            )}
            {agent.summary === null ? <span class="rpe-meta">Thinking summary unavailable.</span> : (
              <Disclosure summary="Thinking summary"><Pre text={agent.summary} mono={false} /></Disclosure>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function AskLine(props: { ask: TalkAsk; now: number; busy: boolean; onAnswer(go: boolean): void }) {
  const { ask } = props;
  if (ask.answer !== null) return <li class="rpe-line" data-ask={ask.callId}>{`Your word on ${ask.tool}: ${ask.answer.go ? "go ahead" : "no"}.`}</li>;
  return (
    <li data-ask={ask.callId}>
      <Banner
        tone="warn"
        icon="lock"
        title={`It waits for your word before ${ask.tool}`}
        actions={
          ask.approval === null ? undefined : (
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
        <span>{`${ask.agent} · ${ask.lane} · waiting ${elapsed(props.now, ask.since)}${ask.approval === null ? " · approval unavailable" : ""}`}</span>
      </Banner>
    </li>
  );
}

/** Closes the menu a press in it came from. */
function shutMenu(event: MouseEvent): void {
  (event.currentTarget as HTMLElement | null)?.closest("details")?.removeAttribute("open");
}

/** A thread's ⋯ menu in its header: Close thread, out of the conversation's way. It closes on Escape, giving the keys back to its button, and after any of its items is pressed. */
function ThreadMenu(props: { close: { busy: boolean; onClose(): void } }) {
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

function Composer(props: AssistantViewProps & { working: boolean; label: string }) {
  const { shown } = props;
  const sendable = props.draft.trim() !== "" && !shown.sending;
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
          {props.working ? (
            <Button variant="danger" busy={shown.thread?.busy.includes("stop")} onClick={props.onStop}>
              Stop
            </Button>
          ) : null}
          <Button type="submit" variant="primary" icon="send" busy={shown.sending} disabled={props.draft.trim() === ""}>
            Send
          </Button>
        </div>
      </div>
      {props.working ? (
        <span class="rpe-meta" data-talk-sends>
          {whileBusyWords(props.whileBusy)}
        </span>
      ) : null}
      <div class="rpe-talk-under">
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
      {props.enterProblem === null ? null : <p class="lre-neg rpe-line">{props.enterProblem}</p>}
    </form>
  );
}

// Only a completed detail read can offer this location. Socket updates
// and list items alone cannot establish the current thread generation.
function liveLink(props: AssistantViewProps, thread: ThreadShown) {
  const talk: TalkShown & { generation?: string; epoch?: string; rev?: string;
    stoppable?: { run: string; generation: string; epoch: string; rev: string } } = thread.talk;
  const { id, run, generation, stoppable } = talk;
  if (!props.onLive || props.offline || props.shown.open !== id || thread.stale !== false || thread.loading || thread.problem
    || talk.chat !== null || talk.state !== "open" || !run || !generation || !talk.rev || !talk.epoch
    || stoppable?.run !== run || stoppable.generation !== generation || stoppable.rev !== talk.rev
    || stoppable.epoch !== talk.epoch || thread.work.run === run && thread.work.ended) return null;
  return <Button size="sm" onClick={() => props.onLive?.(id, run, generation)}>{liveWords.live}</Button>;
}

function ThreadView(props: AssistantViewProps & { thread: ThreadShown }) {
  const { thread } = props;
  const working = atWork(thread.talk);
  const now = (props.now ?? Date.now()) + thread.clockOffset;
  const { work } = thread;
  return (
    <div class="lre-stack" data-talk-open={thread.talk.id}>
      {liveLink(props, thread)}
      {thread.problem === null ? null : <p class="lre-neg rpe-line">{thread.problem}</p>}
      {thread.before === null ? null : (
        <Button size="sm" onClick={props.onEarlier}>
          Earlier messages
        </Button>
      )}
      {thread.loading && thread.entries.length === 0 ? <p class="lre-muted rpe-line">Reading the thread…</p> : null}
      <ol class="rpe-plain lre-stack rpe-talk" data-talk-entries>
        {threadRows(thread.entries).map((row) =>
          "entry" in row ? (
            <Entry key={row.entry.id} entry={row.entry} thread={thread} onUndo={props.onUndo} onChanges={props.onChanges} />
          ) : (
            <li key={row.work[0]?.id} class="rpe-talk-work" data-talk-work={row.work.length}>
              <Disclosure summary={row.summary}>
                <ol class="rpe-plain lre-stack rpe-talk">
                  {row.work.map((entry) => (
                    <Entry key={entry.id} entry={entry} thread={thread} onUndo={props.onUndo} onChanges={props.onChanges} />
                  ))}
                </ol>
              </Disclosure>
            </li>
          ),
        )}
        <TailView tail={thread.tail} working={working} />
      </ol>
      {thread.workProblem === null ? null : <p class="lre-neg rpe-line">{`Current activity unknown: ${thread.workProblem}`}</p>}
      <Work thread={thread} now={now} />
      {thread.talk.state !== "open" || work.asks.length === 0 || work.ended || work.run !== thread.talk.run || thread.workProblem !== null ? null : (
        <ul class="rpe-plain lre-stack" data-talk-asks-waiting>
          {work.asks.map((ask) => (
            <AskLine key={ask.question ?? `${ask.agent}:${ask.callId}:${ask.since}`} ask={ask} now={now} busy={ask.approval !== null && thread.busy.includes(`approval:${ask.approval}`)} onAnswer={(go) => { if (ask.approval !== null) props.onAnswer(ask.approval, go); }} />
          ))}
        </ul>
      )}
      {thread.said === null ? null : (
        <p class="rpe-line" data-talk-said>
          {thread.said}
        </p>
      )}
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
  const opened = shown.thread !== null || props.starting;
  const empty = !shown.lists.chat.loading && !shown.lists.none.loading && shown.lists.chat.items.length === 0 && shown.lists.none.items.length === 0;
  if (props.drafting && opened) {
    // The box opened to take the page: the message alone, with Send and the way back.
    return (
      <div class="lre-stack rpe-page rpe-talk-drafting" data-page="assistant">
        <Composer {...props} working={shown.thread !== null && atWork(shown.thread.talk)} label={shown.thread !== null ? threadLabel(shown.thread) : "Your first message"} />
      </div>
    );
  }
  return (
    <div class="lre-stack rpe-page" data-page="assistant">
      {opened ? (
        // In a thread its title, the way back and its menu (Close thread) stay in reach at the top of the view, and
        // nothing else stands above the conversation.
        <div class="rpe-talk-head">
          <PageHeader
            title={shown.thread === null ? "A new thread" : shown.thread.talk.first === "" ? "A thread" : shown.thread.talk.first}
            {...(shown.thread === null ? {} : { subtitle: `${shown.thread.talk.chat === null ? "Of no chat" : "Of this chat"} · opened ${when(shown.thread.talk.opened)}${shown.thread.talk.state === "closed" ? " · closed" : ""}` })}
            onBack={() => props.onOpen(null)}
            backLabel="the threads"
            actions={shown.thread !== null && shown.thread.talk.state === "open" ? <ThreadMenu close={{ busy: shown.thread.busy.includes("close"), onClose: props.onClose }} /> : undefined}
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
          <ThreadList id="chat" title={`This chat's threads${shown.lists.chat.items.length === 0 ? "" : ` (${counted(shown.lists.chat.items.length, "thread")})`}`} list={shown.lists.chat} open={shown.open} onOpen={(id) => props.onOpen(id)} onMore={() => props.onMore("chat")} />
          <ThreadList id="none" title="Threads of no chat" list={shown.lists.none} open={shown.open} onOpen={(id) => props.onOpen(id)} onMore={() => props.onMore("none")} />
          {empty && shown.unavailable === null && !opened ? <Welcome onAsk={(ask) => { props.onDraft(ask); props.onStart(); }} /> : null}
        </div>
        {opened ? (
          <div class="lre-stack rpe-open-session">
            {shown.thread !== null ? (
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
