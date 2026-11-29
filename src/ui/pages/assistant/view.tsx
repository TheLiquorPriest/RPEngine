// How the Assistant page draws what `desk.ts` knows (DESIGN-agents item 3, "Page Assistant"): the threads of the chat and of no
// chat, the one open as a conversation (his messages, the agent's words as Markdown, its thinking folded once its words come, each
// tool call with its name, what it was asked, its answer, what it changed and an Undo per change, the calls that changed nothing
// folded into one line; an error said plainly), what the agent writes as it comes, the approval asks of its run with their answers,
// the spoiler gate with its control, and the message box: it grows with the draft, opens to take the page for a long one, says and
// sets what Enter does (`composer.ts`), stays live while the agent works with Stop beside Send, and carries the way to the latest
// words when he reads further up. The thinking and a tool's arguments and answer can give away what is coming, so they show with the
// gate open; the words he is given, what changed and its Undo show either way. Pure: the page gives it all.

import type { TalkEntryShown, TalkShown } from "../../../shared/api";
import { Badge, Banner, Button, Disclosure, Empty, IconButton, PageHeader, Pre, Section } from "../../../frontend/components";
import { Icon } from "../../icons";
import { markdown } from "../../markdown";
import { counted, json, when } from "../../words";
import type { AssistantShown, ListName, ListShown, ThreadShown } from "./desk";
import { type EnterMode, ENTER_MODES, enterAction, enterChoiceWords, enterSends, enterWords } from "./composer";
import { answerParts, type Ask, atWork, changeRows, type ChangeRow, joinedWords, type Tail, threadRows, toolTitle, UNANSWERED_WORDS } from "./model";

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
  gateOpen: boolean;
  /** Whose gate it is: this chat's, or the one of the work of no chat. */
  gateOfChat: boolean;
  draft: string;
  /** A new thread goes into the chat (true) or into no chat. */
  inChat: boolean;
  /** No road to RPE, in words; null while there is one. */
  offline: string | null;
  onGate(open: boolean): void;
  onDraft(text: string): void;
  onInChat(inChat: boolean): void;
  onOpen(id: string | null): void;
  onStart(): void;
  onSend(): void;
  onMore(list: ListName): void;
  onEarlier(): void;
  onStop(): void;
  onClose(): void;
  onUndo(change: number): void;
  onAnswer(callId: string, go: boolean): void;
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
function ChangeLine(props: { row: ChangeRow; said: string | undefined; busy: boolean; onUndo(): void }) {
  const { row } = props;
  return (
    <li class="rpe-talk-change" data-change={row.change}>
      <span class="rpe-talk-change-words">
        <span class="rpe-line">{row.words}</span>
        <span class="rpe-meta">{row.ids.length === 1 ? `change ${row.ids[0]}` : `changes ${row.ids.join(", ")}`}</span>
      </span>
      {props.said === undefined ? (
        <Button size="sm" icon="undo" busy={props.busy} onClick={props.onUndo}>
          Undo
        </Button>
      ) : (
        <span class="rpe-line" data-undone>
          {props.said}
        </span>
      )}
    </li>
  );
}

function ToolEntry(props: { entry: Extract<TalkEntryShown, { kind: "tool" }>; thread: ThreadShown; gateOpen: boolean; onUndo(change: number): void }) {
  const { entry, thread } = props;
  const { words, receipt } = answerParts(entry.answer);
  const running = entry.answer === "" && entry.error !== true && atWork(thread.talk);
  const rows = changeRows(entry, entry.changes.length > 0 ? entry.changes : (receipt?.changes ?? []), props.gateOpen);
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
      {props.gateOpen ? (
        <>
          <Disclosure summary="What it was asked">
            <Pre text={json(entry.arguments)} />
          </Disclosure>
          {words === "" ? null : (
            <Disclosure summary={entry.error === true ? "How it failed" : "Its answer"}>
              <Pre text={words} mono={false} />
            </Disclosure>
          )}
        </>
      ) : null}
      {receipt === null || receipt.changed.length === 0 || rows.some((row) => row.own) ? null : <p class="rpe-line" data-receipt>{`It changed: ${receipt.changed.join(", ")}.`}</p>}
      {rows.length === 0 ? null : (
        <ul class="rpe-plain lre-stack" data-changes>
          {rows.map((row) => (
            <ChangeLine key={row.change} row={row} said={thread.undone[row.change] ?? (row.undone ? UNDONE_ALREADY : undefined)} busy={thread.busy === row.change} onUndo={() => props.onUndo(row.change)} />
          ))}
        </ul>
      )}
    </li>
  );
}

function Thinking(props: { text: string; open: boolean; live?: boolean; gateOpen: boolean }) {
  if (props.text === "") return null;
  // Shut, a thinking that is over says nothing (the gate bar says what spoilers keep back); one under way says it is thinking.
  if (!props.gateOpen) return props.live === true && props.open ? <p class="lre-muted rpe-line">It is thinking; its thinking shows with spoilers open.</p> : null;
  return (
    <Disclosure summary={props.live === true && props.open ? "Its thinking, as it comes" : "Its thinking"} defaultOpen={props.open}>
      <Pre text={props.text} mono={false} live={props.live} />
    </Disclosure>
  );
}

/** Whose answer it is, as its quiet line names it: the Assistant, or the definition it talks with where that is another. */
function answerer(definition: string | undefined): string {
  return definition === undefined || definition === "" || definition === "assistant" ? "Assistant" : definition;
}

function Entry(props: { entry: TalkEntryShown; thread: ThreadShown; gateOpen: boolean; onUndo(change: number): void }) {
  const { entry } = props;
  if (entry.kind === "user") {
    const joined = joinedWords(entry);
    return (
      <li class="rpe-talk-user lre-stack" data-entry={entry.id} data-joined={joined === null ? undefined : entry.steer === true ? "steer" : "follow-up"} data-unanswered={entry.unanswered === true ? "true" : undefined}>
        <span class="rpe-meta">{`You · ${when(entry.at)}`}</span>
        <Pre text={entry.text} mono={false} />
        {joined === null ? null : <span class="rpe-meta">{joined}</span>}
        {entry.unanswered === true ? <span class="rpe-meta">{UNANSWERED_WORDS}</span> : null}
      </li>
    );
  }
  if (entry.kind === "agent") {
    // An answer with words says whose it is and when; its thinking alone (folded among its work) goes without.
    const said = entry.text !== "" || entry.error === true;
    return (
      <li class="rpe-talk-agent lre-stack" data-entry={entry.id}>
        {said ? <span class="rpe-meta rpe-talk-who">{`${answerer(entry.agent.definition)} · ${when(entry.at)}`}</span> : null}
        <Thinking text={entry.thinking ?? ""} open={false} gateOpen={props.gateOpen} />
        {entry.text === "" ? null : markdown(entry.text, "rpe-written-text")}
        {entry.error === true ? <p class="lre-neg rpe-line">This answer failed or was stopped before it was done.</p> : null}
      </li>
    );
  }
  return <ToolEntry entry={entry} thread={props.thread} gateOpen={props.gateOpen} onUndo={props.onUndo} />;
}

/** What the agent writes as it comes, after the entries read. */
function TailView(props: { tail: Tail; gateOpen: boolean; working: boolean }) {
  const { tail } = props;
  if (tail.thinking === "" && tail.content === "" && tail.progress === null && tail.error === null) return props.working ? <p class="lre-muted rpe-line" data-talk-working>It is at work…</p> : null;
  return (
    <li class="rpe-talk-agent lre-stack" data-talk-tail>
      {tail.content === "" ? null : <span class="rpe-meta rpe-talk-who">Assistant · writing now</span>}
      {tail.progress === null ? null : <p class="lre-muted rpe-line">{tail.progress}</p>}
      <Thinking text={tail.thinking} open={tail.content === ""} live={tail.content === ""} gateOpen={props.gateOpen} />
      {tail.content === "" ? null : markdown(tail.content, "rpe-written-text rpe-stream")}
      {tail.error === null ? null : <p class="lre-neg rpe-line">{`Its answer failed: ${tail.error}`}</p>}
    </li>
  );
}

function AskLine(props: { ask: Ask; busy: boolean; onAnswer(go: boolean): void }) {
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
        <span>{ask.approval === null ? `A write in the ${ask.lane} lane, which this chat asks you about. Reading the question…` : `A write in the ${ask.lane} lane, which this chat asks you about first.`}</span>
      </Banner>
    </li>
  );
}

/** What the gate shut keeps back, in words. */
function shutWords(ofChat: boolean): string {
  return ofChat ? "Spoilers are hidden: it keeps back what your character does not know." : "Spoilers are hidden: it keeps back secrets of the chats it reads.";
}

function GateBar(props: { open: boolean; ofChat: boolean; onGate(open: boolean): void }) {
  return (
    <div class="lre-spread rpe-gatebar" data-gate={props.open ? "open" : "shut"}>
      {props.open ? <Badge tone="gm">{props.ofChat ? "Spoilers shown for this chat" : "Spoilers shown for work of no chat"}</Badge> : <span class="rpe-meta">{shutWords(props.ofChat)}</span>}
      <Button size="sm" variant="ghost" onClick={() => props.onGate(!props.open)}>
        {props.open ? "Hide them" : "Show them"}
      </Button>
    </div>
  );
}

/** Closes the menu a press in it came from. */
function shutMenu(event: MouseEvent): void {
  (event.currentTarget as HTMLElement | null)?.closest("details")?.removeAttribute("open");
}

/** A thread's ⋯ menu in its header: the spoiler gate, with what it keeps back, and Close thread; out of the conversation's way. */
function ThreadMenu(props: { gateOpen: boolean; gateOfChat: boolean; onGate(open: boolean): void; close: { busy: boolean; onClose(): void } | null }) {
  return (
    <details class="rpe-talk-menu" data-talk-menu data-gate={props.gateOpen ? "open" : "shut"}>
      <summary class="lre-iconbtn ghost" aria-label="The thread's menu" title="The thread's menu">
        <Icon name="more" />
      </summary>
      <div class="rpe-talk-menu-list" role="group" aria-label="The thread's menu">
        <button
          type="button"
          onClick={(event) => {
            shutMenu(event);
            props.onGate(!props.gateOpen);
          }}
        >
          <Icon name={props.gateOpen ? "eye-off" : "eye"} size={16} />
          <span class="rpe-talk-menu-words">
            <span>{props.gateOpen ? "Hide spoilers" : "Show spoilers"}</span>
            <span class="rpe-meta">{props.gateOpen ? (props.gateOfChat ? "They are shown for this chat." : "They are shown for work of no chat.") : shutWords(props.gateOfChat)}</span>
          </span>
        </button>
        {props.close === null ? null : (
          <button
            type="button"
            disabled={props.close.busy}
            onClick={(event) => {
              shutMenu(event);
              props.close?.onClose();
            }}
          >
            <Icon name="close" size={16} />
            <span class="rpe-talk-menu-words">
              <span>Close thread</span>
              <span class="rpe-meta">It stays listed, and a message opens it again.</span>
            </span>
          </button>
        )}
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
            <Button variant="danger" busy={shown.thread?.busy === "stop"} onClick={props.onStop}>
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

function ThreadView(props: AssistantViewProps & { thread: ThreadShown }) {
  const { thread } = props;
  const working = atWork(thread.talk);
  return (
    <div class="lre-stack" data-talk-open={thread.talk.id}>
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
            <Entry key={row.entry.id} entry={row.entry} thread={thread} gateOpen={props.gateOpen} onUndo={props.onUndo} />
          ) : (
            <li key={row.work[0]?.id} class="rpe-talk-work" data-talk-work={row.work.length}>
              <Disclosure summary={row.summary}>
                <ol class="rpe-plain lre-stack rpe-talk">
                  {row.work.map((entry) => (
                    <Entry key={entry.id} entry={entry} thread={thread} gateOpen={props.gateOpen} onUndo={props.onUndo} />
                  ))}
                </ol>
              </Disclosure>
            </li>
          ),
        )}
        <TailView tail={thread.tail} gateOpen={props.gateOpen} working={working} />
      </ol>
      {thread.asks.length === 0 ? null : (
        <ul class="rpe-plain lre-stack" data-talk-asks-waiting>
          {thread.asks.map((ask) => (
            <AskLine key={ask.callId} ask={ask} busy={thread.busy === ask.callId} onAnswer={(go) => props.onAnswer(ask.callId, go)} />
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
        // In a thread its title, the way back and its menu (the spoiler gate, Close thread) stay in reach at the top of the view, and
        // nothing else stands above the conversation.
        <div class="rpe-talk-head">
          <PageHeader
            title={shown.thread === null ? "A new thread" : shown.thread.talk.first === "" ? "A thread" : shown.thread.talk.first}
            {...(shown.thread === null ? {} : { subtitle: `${shown.thread.talk.chat === null ? "Of no chat" : "Of this chat"} · opened ${when(shown.thread.talk.opened)}${shown.thread.talk.state === "closed" ? " · closed" : ""}` })}
            onBack={() => props.onOpen(null)}
            backLabel="the threads"
            actions={
              <>
                {props.gateOpen ? <Badge tone="gm">Spoilers shown</Badge> : null}
                <ThreadMenu gateOpen={props.gateOpen} gateOfChat={props.gateOfChat} onGate={props.onGate} close={shown.thread !== null && shown.thread.talk.state === "open" ? { busy: shown.thread.busy === "close", onClose: props.onClose } : null} />
              </>
            }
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
      {opened ? null : <GateBar open={props.gateOpen} ofChat={props.gateOfChat} onGate={props.onGate} />}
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
