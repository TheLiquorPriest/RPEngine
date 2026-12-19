// The bootstrap (plan §12) as the pages offer it. On a chat's Story page: the record health summary of "done
// enough" as the route gives them, each with its counts, or "not known" in the page's words for why;
// no verdict on any of them, since whether the record is done enough is the bootstrap skill's to say;
// the start as it stands before any press (whether the skill is in force, the token limit at which a
// job asks him whether to go on and how it is counted, each cap that ends a bootstrap job's run, a limit
// of his own for this job, the relive words the skill offers, and the job already under way, beside
// which a second start asks him first); the question of each job that waits for his word, with what it
// spent and what it has done, and his two answers; and the chat's bootstrap jobs a page at a time,
// newest first, with a way to older ones. On the Migration page: every chat the migration carried, a
// page at a time, with how its bootstrap stands, its own start and its question; and the start for all
// of them, with which started and which were refused, and why. Nothing starts by itself, and nothing
// polls: the pages read again when the live view says a job changed.

import { Skeleton } from "../../frontend/skeleton";
import { wallTime } from "../../frontend/format";
import { useCatalogRevision, useRpeDaemon } from "../rph/use-rpe-daemon";
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { BootstrapBatchReply, BootstrapChatReply, BootstrapJobShown, BootstrapQuestion, BootstrapStartShown, CarriedBootstrap, DoneEnoughShown, FactNotKnown, JobView, MessageStretch } from "../../shared/api";
import { type UiApp, useApp } from "../app";
import { Badge, Banner, Button, Row, Section } from "../../frontend/components";
import type { RpeClient } from "../client";
import { Written } from "../markdown";
import { counted, errorWords, limitCount, limitName, num, tokenWords, usageCostWords } from "../words";
import { numberWords } from "./settings/model";
import { useSettingView } from "./settings/names";
import { JOB_STATE_WORDS } from "./jobs";
import type { JobRef } from "./jobs/follow";
import { RphChatDesk } from "../rph/desk";
import { logAt } from "./runtime/logs";
import { ChatName, type ChatNames, NO_NAMES, useChatNames } from "./chat-names";

/** What he asks of a start: how much to relive (null: as the skill decides), and his own token limit for the job (null: the setting's). */
export interface StartChoice {
  relive: string | null;
  tokenLimit: number | null;
}

/** His word to a job that asks: go on, asking again after `more` tokens (null: its limit again), or end with what it has. */
export type AnswerWord = { go: "on"; more: number | null } | { go: "end" };

/** A chat's bootstrap as the page holds it: the route's answer, its jobs read so far and where the next page starts, a start or an answer out, and what could not be read or was refused. */
export interface BootstrapShown {
  chat: BootstrapChatReply | null;
  jobs: BootstrapJobShown[];
  next: string | null;
  loading: boolean;
  problem: string | null;
  starting: boolean;
  started: JobView | null;
  refused: string | null;
  answering: string | null;
}

export const NO_BOOTSTRAP: BootstrapShown = { chat: null, jobs: [], next: null, loading: true, problem: null, starting: false, started: null, refused: null, answering: null };

export interface BootstrapReader {
  start(choice: StartChoice): void;
  answer(job: string, word: AnswerWord): void;
  older(): void;
  refresh(): void;
  stop(): void;
}

/** The body a start sends: only what he chose. */
function startBody(choice: StartChoice): { relive?: string; tokenLimit?: number } {
  return { ...(choice.relive === null ? {} : { relive: choice.relive }), ...(choice.tokenLimit === null ? {} : { tokenLimit: choice.tokenLimit }) };
}

/** The body an answer sends. */
function answerBody(word: AnswerWord): { go: "on"; more?: number } | { go: "end" } {
  return word.go === "end" ? { go: "end" } : { go: "on", ...(word.more === null ? {} : { more: word.more }) };
}

/** Reads a chat's bootstrap and the first page of its jobs; starts one, answers one, walks to older jobs, and reads again. What comes back once `stop()` is called is let go. */
export function readBootstrap(client: Pick<RpeClient, "call">, chat: string, onChange: (shown: BootstrapShown) => void): BootstrapReader {
  let shown = NO_BOOTSTRAP;
  let alive = true;
  const show = (next: Partial<BootstrapShown>): void => {
    if (!alive) return;
    shown = { ...shown, ...next };
    onChange(shown);
  };
  let latest = 0;
  const read = (): void => {
    const mine = ++latest;
    Promise.all([client.call("GET /api/v1/chats/:chat/bootstrap", { chat }), client.call("GET /api/v1/chats/:chat/bootstrap/jobs", { chat }, { query: {} })]).then(
      ([answer, page]) => { if (mine === latest) show({ chat: answer, jobs: page.items, next: page.next, loading: false, problem: null }); },
      (error: unknown) => { if (mine === latest) show({ loading: false, problem: errorWords(error) }); },
    );
  };
  read();
  return {
    start(choice) {
      if (shown.starting) return;
      show({ starting: true, started: null, refused: null });
      client.call("POST /api/v1/chats/:chat/bootstrap", { chat }, { body: startBody(choice) }).then(
        (started) => {
          show({ starting: false, started });
          read();
        },
        (error: unknown) => show({ starting: false, refused: errorWords(error) }),
      );
    },
    answer(job, word) {
      if (shown.answering !== null) return;
      show({ answering: job, refused: null });
      client.call("POST /api/v1/chats/:chat/bootstrap/:job/answer", { chat, job }, { body: answerBody(word) }).then(
        () => {
          show({ answering: null });
          read();
        },
        (error: unknown) => show({ answering: null, refused: errorWords(error) }),
      );
    },
    older() {
      if (shown.next === null) return;
      client.call("GET /api/v1/chats/:chat/bootstrap/jobs", { chat }, { query: { cursor: shown.next } }).then(
        (page) => show({ jobs: [...shown.jobs, ...page.items], next: page.next }),
        (error: unknown) => show({ problem: errorWords(error) }),
      );
    },
    refresh: read,
    stop() {
      alive = false;
    },
  };
}

const stretch = (s: MessageStretch | null): string => (s === null ? "none" : `messages ${s.from} to ${s.to}`);

/** Why a fact is not known, in the page's words for each code the route gives. */
const NOT_KNOWN_WORDS: Record<FactNotKnown["why"], string> = {
  unreadable: "Its records could not be read; RPE's log says what failed.",
};

/** Each fact's title and its numbers, in the skill's order. */
function factLines(facts: DoneEnoughShown): { id: keyof DoneEnoughShown; title: string; fact: DoneEnoughShown[keyof DoneEnoughShown]; lines: () => string[] }[] {
  const { lore, history, cast, story, horizon, principals } = facts;
  return [
    { id: "lore", title: "The lore index", fact: lore, lines: () => (lore.known ? [`${num(lore.entries)} entries, ${num(lore.indexed)} indexed as they stand, ${num(lore.stale)} indexed at an earlier revision`] : []) },
    {
      id: "history",
      title: "The history the window leaves out",
      fact: history,
      lines: () =>
        history.known
          ? [
              `${num(history.messages)} messages; ${num(history.leftOut)} lie before the first message the prompt holds, of which the record covers ${num(history.covered)}`,
              `${counted(history.stretches, "covered stretch", "covered stretches")}, ${num(history.summarized)} with their summary`,
              `Nearest not covered: ${stretch(history.nearestUncovered)}; nearest with beats and no summary: ${stretch(history.nearestUnsummarized)}`,
            ]
          : [],
    },
    { id: "cast", title: "The cast", fact: cast, lines: () => (cast.known ? [`${counted(cast.listed, "character")}, ${num(cast.cast)} cast`, ...(cast.uncast.length === 0 ? [] : [`Not cast: ${cast.uncast.join(", ")}`])] : []) },
    {
      id: "story",
      title: "The story model",
      fact: story,
      lines: () =>
        story.known
          ? [
              `${counted(story.premise, "premise")}, ${counted(story.chapters, "chapter")}, ${counted(story.scenes, "scene")}, ${counted(story.beats, "beat")}`,
              `${counted(story.threads, "thread")} (${num(story.openThreads)} open), ${counted(story.arcs, "arc")}, ${counted(story.player, "reading of you", "readings of you")}`,
              `${num(story.principalsWithArc)} of ${counted(story.principals, "principal")} with an arc`,
            ]
          : [],
    },
    {
      id: "horizon",
      title: "The horizon",
      fact: horizon,
      lines: () =>
        horizon.known
          ? [
              `${counted(horizon.entries, "entry", "entries")}, ${num(horizon.named)} naming a place or thing of the world; story time ${horizon.clock ? "kept" : "not kept"}`,
              ...(
                [
                  ["The time", horizon.time],
                  ["The place", horizon.place],
                  ["Who is on stage", horizon.onStage],
                  ["What they have", horizon.holdings],
                ] as const
              ).map(([label, p]) => `${label}: ${p.recorded ? "recorded" : "not recorded"}; ${num(p.established)} established, ${num(p.assumed)} assumed, ${num(p.proposed)} proposed, ${num(p.none)} with no standing`),
            ]
          : [],
    },
    {
      id: "principals",
      title: "Each principal's base and memories",
      fact: principals,
      lines: () =>
        principals.known
          ? principals.principals.length === 0
            ? ["No principal yet"]
            : principals.principals.map(
                (p) =>
                  `${p.name}: base ${p.base.length === 0 ? "none written" : p.base.join(", ")}; ${counted(p.memories, "memory", "memories")}, ${num(p.own)} written by its own agent (${num(p.ownFromPerceptions)} from perceptions), ${num(p.memories - p.own)} otherwise`,
              )
          : [],
    },
  ];
}

/**
 * Opens RPE's log on Runtime where a fact whose records could not be read says what failed: the lines of the job whose question shows the facts
 * (`job`), else the chat's warnings, for facts read now and no job's.
 */
function openLog(app: UiApp, chat: string, job?: string): void {
  app.go({ page: "runtime", chat, at: logAt(job === undefined ? { chat, level: "warn" } : { chat, job }) });
}

/** Record health summary, each with its counts or why it is not known; none says whether it holds. One whose records could not be read leads to RPE's log (`onLog`), where the failure is. */
export function FactsView(props: { facts: DoneEnoughShown; onLog?(): void }) {
  const { onLog } = props;
  return (
    <div class="lre-stack" data-facts="true">
      <h3 class="lre-section-title">Record Health Summary</h3>
      {factLines(props.facts).map(({ id, title, fact, lines }) => (
        <div key={id} class="lre-stack" data-fact={id}>
          <Row k={title} v={fact.known ? null : <Badge>not known</Badge>} />
          {fact.known ? (
            lines().map((line, i) => (
              <p key={i} class="rpe-fact">
                {line}
              </p>
            ))
          ) : (
            <p class="rpe-fact">
              {NOT_KNOWN_WORDS[fact.why]}
              {onLog === undefined ? null : (
                <Button size="sm" variant="ghost" onClick={onLog}>
                  Open the log
                </Button>
              )}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

/** One job of the chat's bootstrap: how it stands, what it was given, what it spent, and its report once it ended. */
function JobLine(props: { job: BootstrapJobShown; onOpen(): void }) {
  const { job } = props;
  const view = job.view;
  const state = view === null ? null : JOB_STATE_WORDS[view.state];
  return (
    <li class="rpe-entry lre-stack" data-job={job.id}>
      <div class="lre-inline rpe-wrap">
        <Button size="sm" onClick={props.onOpen}>Open in Studio</Button>
        {state === null ? <Badge>no longer held by the harness</Badge> : <Badge tone={state.tone}>{state.words}</Badge>}
      </div>
      <span class="rpe-meta">
        Relive: {job.relive ?? "as the skill decides"} · asks you at {num(job.tokenLimit)} tokens sent and written
        {view === null ? "" : ` · started ${wallTime(view.started)}${view.ended === undefined ? "" : `, ended ${wallTime(view.ended)}`} · ${tokenWords(view.usage)}${view.usage.calls > 0 || view.usage.cost !== undefined ? ` · ${usageCostWords(view.usage)}` : ""}`}
      </span>
      {view?.limit === undefined ? null : (
        <span class="rpe-meta">
          {`Ended at its limit on ${limitName(view.limit)}: ${limitCount(view.limit)}.`}
        </span>
      )}
      {view?.report === undefined ? null : <Written text={view.report} />}
    </li>
  );
}

/** A cap that ends a bootstrap job's run: the setting's own name, its value in words with its unit ("no limit" where it has none), and a press that opens it on Settings. */
function CapRow(props: { cap: { key: string; value: number | null }; chat: string | null }) {
  const app = useApp();
  const { cap } = props;
  const setting = useSettingView(cap.key);
  const words = cap.value === null ? (setting?.none ?? "no limit") : numberWords(cap.value, setting?.unit ?? null);
  return (
    <Row
      k={setting === undefined ? "A limit of its run" : setting.name}
      v={words}
      sub={
        <>
          Ends its run when reached.{" "}
          <Button size="sm" variant="ghost" title={cap.key} onClick={() => app.go({ page: "settings", chat: props.chat, at: [cap.key] })}>
            Change it
          </Button>
        </>
      }
    />
  );
}

/** A whole number above 0 he typed, null for none typed, or undefined for one that is not. */
function wholeOf(text: string): number | null | undefined {
  const t = text.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isInteger(n) && n >= 1 ? n : undefined;
}

/**
 * The start: the token limit and the caps in force, a limit of his own for this job, and one button for each relive word the skill
 * offers and one leaving it to the skill (just one while the skill is off), each saying that it starts a job and beside it what its word
 * means, in the skill's own line for it. With a job under way it says so, and a press asks him to confirm a second beside it. No button
 * is live while a start is out.
 */
export function StartForm(props: { start: BootstrapStartShown; underWay: readonly BootstrapJobShown[]; busy: boolean; label: string; chat?: string | null; onStart(choice: StartChoice): void }) {
  const { start, underWay } = props;
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState<string | null | undefined>(undefined);
  const limit = wholeOf(typed);
  const go = (relive: string | null): void => {
    if (limit === undefined) return;
    if (underWay.length > 0 && asked === undefined) {
      setAsked(relive);
      return;
    }
    setAsked(undefined);
    props.onStart({ relive, tokenLimit: limit });
  };
  const choices: (string | null)[] = [...start.relive, null];
  return (
    <div class="lre-stack" data-start="true">
      <span class="rpe-caption">{props.label}</span>
      {start.skill ? null : <p class="rpe-meta">The bootstrap skill is switched off: a job started now is given nothing of it, and has no stated end.</p>}
      <Row
        k="Asks you before going past"
        v={`${num(start.tokenLimit)} tokens`}
        sub={`Tokens sent and written by every agent of the job, a token read again from a cache counting as ${start.cachedWeight} of one; it then waits for your word to go on or end.`}
      />
      {start.caps.map((cap) => (
        <CapRow key={cap.key} cap={cap} chat={props.chat ?? null} />
      ))}
      <label class="lre-stack">
        <span class="rpe-caption">Its own token limit (left empty: the setting's)</span>
        <input class="lre-input" inputMode="numeric" value={typed} onInput={(e) => setTyped((e.currentTarget as HTMLInputElement).value)} />
      </label>
      {limit === undefined ? <p class="rpe-meta">A token limit is a whole number above 0.</p> : null}
      {underWay.length === 0 ? null : (
        <p class="rpe-meta">
          Under way already: {underWay.map((j) => `${j.view === null ? "not held" : JOB_STATE_WORDS[j.view.state].words}`).join("; ")}. Another start begins a second job beside it.
        </p>
      )}
      {asked === undefined ? (
        <div class="lre-stack" data-relive>
          <p class="rpe-meta">{start.relive.length === 0 ? "The button starts a job now." : "Each button starts a job now. Its word is how much of the past the characters relive."}</p>
          <ul class="rpe-plain lre-stack">
            {choices.map((word) => {
              // The skill's own line for its word, and for no word its line for no choice, else the page's.
              const means = word !== null ? (start.means.find((m) => m.word === word)?.line ?? null) : (start.noChoice ?? (start.skill ? "The skill decides how much the characters relive." : null));
              return (
                <li key={word ?? ""} class="lre-inline rpe-wrap" data-relive-word={word ?? ""}>
                  <Button size="sm" variant={word === null ? "ghost" : undefined} busy={props.busy} disabled={props.busy || limit === undefined} onClick={() => go(word)}>
                    {word === null ? (start.relive.length === 0 ? "Start" : "Start: as the skill decides") : `Start: ${word}`}
                  </Button>
                  {means === null ? null : <span class="rpe-meta">{means}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <div class="lre-inline rpe-wrap" data-confirm="true">
          <span class="rpe-meta">Start a second bootstrap job beside the one under way?</span>
          <Button size="sm" busy={props.busy} disabled={props.busy} onClick={() => go(asked)}>
            Start a second
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAsked(undefined)}>
            Not now
          </Button>
        </div>
      )}
    </div>
  );
}

/** A job held at its token limit: what it reached and spent and how that is counted, what its agent last wrote, the record health summary now, and his two answers. Given for the Jobs page and the Migration page too. */
export function QuestionView(props: { question: BootstrapQuestion; chat: string; busy: boolean; onAnswer(word: AnswerWord): void }) {
  const { question: q } = props;
  const app = useApp();
  const [typed, setTyped] = useState(String(q.more));
  const more = wholeOf(typed);
  return (
    <div class="lre-stack" data-question={q.job}>
      <Banner tone="warn" icon="alert" title={"This job reached its limit and needs your decision"}>
        <span>
          It asked at {num(q.at)} tokens, having counted {num(q.tokens)} (tokens sent and written by all its agents, a cached token as {q.cachedWeight} of one). Spent: {tokenWords(q.usage)}{q.usage.calls > 0 || q.usage.cost !== undefined ? ` · ${usageCostWords(q.usage)}` : ""}.
        </span>
      </Banner>
      {q.wrote === null ? null : <Written text={q.wrote} />}
      <FactsView facts={q.facts} onLog={() => openLog(app, props.chat, q.job)} />
      <label class="lre-stack">
        <span class="rpe-caption">Tokens more before it asks again</span>
        <input class="lre-input" inputMode="numeric" value={typed} onInput={(e) => setTyped((e.currentTarget as HTMLInputElement).value)} />
      </label>
      <div class="lre-inline rpe-wrap">
        <Button size="sm" busy={props.busy} disabled={props.busy || more === undefined} onClick={() => more !== undefined && props.onAnswer({ go: "on", more })}>
          Go on
        </Button>
        <Button size="sm" variant="ghost" busy={props.busy} disabled={props.busy} onClick={() => props.onAnswer({ go: "end" })}>
          End with what it has
        </Button>
      </div>
    </div>
  );
}

function BootstrapDesk({ job }: { job: JobRef }) {
  return <RphChatDesk key={job.id} chat={job.chat} scopeFilter={job.chat ? "chat" : "none"}
    kindFilter="bootstrap" initialSessionId={job.view?.scope.session || job.id} badges="Bootstrap" />;
}

function bootstrapJob(chat: string, job: BootstrapJobShown): JobRef {
  return { chat, id: job.id, view: job.view ?? undefined };
}

export interface BootstrapViewProps {
  shown: BootstrapShown;
  onStart(choice: StartChoice): void;
  onAnswer(job: string, word: AnswerWord): void;
  onOlder(): void;
}

/** The chat's bootstrap: the record health summary, the start, the questions of jobs that wait, and its jobs a page at a time. */
export function BootstrapView(props: BootstrapViewProps) {
  const { shown } = props;
  const app = useApp();
  const answer = shown.chat;
  const [picked, open] = useState<JobRef>();
  const active = picked ?? (shown.started ? { id: shown.started.id, chat: shown.started.scope.chat ?? null, view: shown.started }
    : answer?.underWay[0] ? bootstrapJob(answer.chat, answer.underWay[0]) : undefined);
  useEffect(() => open(undefined), [shown.started?.id, answer?.chat]);
  return (
    <Section id="bootstrap" title="Bootstrap">
      <p class="rpe-meta">The Author can build a story record from this chat’s history. You decide when to start.</p>
      {shown.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The bootstrap could not be read">
          <span>{shown.problem}</span>
        </Banner>
      )}
      {shown.refused === null ? null : (
        <Banner tone="neg" icon="alert" title="Not done">
          <span>{shown.refused}</span>
        </Banner>
      )}
      {active && <BootstrapDesk job={active} />}
      {answer === null ? (
        shown.loading ? (
          <Skeleton label="Loading the record health summary" />
        ) : null
      ) : (
        <>
          {answer.questions.map((q) => (
            <QuestionView key={q.job} question={q} chat={answer.chat} busy={shown.answering === q.job} onAnswer={(word) => props.onAnswer(q.job, word)} />
          ))}
          <FactsView facts={answer.facts} onLog={() => openLog(app, answer.chat)} />
          <StartForm start={answer.start} underWay={answer.underWay} busy={shown.starting} label="Start a bootstrap job" chat={answer.chat} onStart={props.onStart} />
          <span class="rpe-caption">Its jobs, newest first</span>
          {shown.jobs.length === 0 ? (
            <p class="lre-muted rpe-line">No bootstrap job of this chat yet.</p>
          ) : (
            <ul class="lre-stack rpe-plain">
              {shown.jobs.map((job) => (
                <JobLine key={job.id} job={job} onOpen={() => open(bootstrapJob(answer.chat, job))} />
              ))}
            </ul>
          )}
          {shown.next === null ? null : (
            <Button size="sm" variant="ghost" onClick={props.onOlder}>
              Older jobs
            </Button>
          )}
        </>
      )}
    </Section>
  );
}

/** The words for how a carried chat's bootstrap stands. */
const CARRIED_WORDS: Readonly<Record<CarriedBootstrap["state"], string>> = {
  none: "no bootstrap job yet",
  queued: "its job waits for a place",
  held: "its job is held",
  running: "its job is running",
  asking: "its job waits for your word",
  ended: "its job ended",
};

/** One carried chat on the Migration page: how its bootstrap stands, its newest job, its question, and its own start. */
function CarriedChat(props: { studio(job: JobRef): void; item: CarriedBootstrap; name: string | null; busy: boolean; onOpen?(chat: string): void; onStart(choice: StartChoice): void; onAnswer(job: string, word: AnswerWord): void }) {
  const { item } = props;
  const [open, setOpen] = useState(false);
  const underWay = item.job !== null && item.state !== "none" && item.state !== "ended" ? [item.job] : [];
  return (
    <li class="rpe-entry lre-stack" data-carried={item.chat}>
      <div class="lre-inline rpe-wrap">
        <ChatName chat={item.chat} name={props.name && props.name !== item.chat ? props.name : "Untitled chat"} {...(props.onOpen === undefined ? {} : { onOpen: props.onOpen })} />
        <Badge>{CARRIED_WORDS[item.state]}</Badge>
        {item.job && <Button size="sm" onClick={() => props.studio(bootstrapJob(item.chat, item.job!))}>Open in Studio</Button>}
        {item.job?.view?.limit === undefined ? null : <span class="rpe-meta">{`ended at its limit on ${limitName(item.job.view.limit)}`}</span>}
      </div>
      {item.job?.view?.report === undefined ? null : <Written text={item.job.view.report} />}
      {item.question === null ? null : <QuestionView question={item.question} chat={item.chat} busy={props.busy} onAnswer={(word) => props.onAnswer(item.question!.job, word)} />}
      {open ? (
        <StartForm start={item.start} underWay={underWay} busy={props.busy} label={`Start a bootstrap job for ${props.name ?? "this chat"}`} chat={item.chat} onStart={props.onStart} />
      ) : (
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          Start one for this chat
        </Button>
      )}
    </li>
  );
}

/** The Migration page's offer, read and steered: the carried chats a page at a time, each with its own start, and the start for all of them. */
export interface OfferShown {
  items: CarriedBootstrap[];
  next: string | null;
  loading: boolean;
  problem: string | null;
  busy: boolean;
  batch: BootstrapBatchReply | null;
  said: string | null;
  /** The job a start for one chat made, followed where it was started. */
  followed: JobRef | null;
}

const NO_OFFER: OfferShown = { items: [], next: null, loading: true, problem: null, busy: false, batch: null, said: null, followed: null };

/** The offer on the Migration page, reading itself: the carried chats with how each bootstrap stands, read again when a job changes. */
export function CarriedOffer() {
  const app = useApp();
  const names = useChatNames();
  const [shown, setShown] = useState<OfferShown>(NO_OFFER);
  const [stamp, setStamp] = useState(0);
  const revision = useCatalogRevision(useRpeDaemon(app.client).catalog, "job");
  const set = (next: Partial<OfferShown>): void => setShown((s) => ({ ...s, ...next }));
  useEffect(() => {
    app.client.call("GET /api/v1/bootstrap", {}, { query: {} }).then(
      (page) => set({ items: page.items, next: page.next, loading: false, problem: null }),
      (error: unknown) => set({ loading: false, problem: errorWords(error) }),
    );
  }, [stamp, revision]);
  const more = (): void => {
    if (shown.next === null) return;
    app.client.call("GET /api/v1/bootstrap", {}, { query: { cursor: shown.next } }).then(
      (page) => set({ items: [...shown.items, ...page.items], next: page.next }),
      (error: unknown) => set({ problem: errorWords(error) }),
    );
  };
  const startOne = (chat: string, choice: StartChoice): void => {
    set({ busy: true, said: null, followed: null });
    app.client.call("POST /api/v1/chats/:chat/bootstrap", { chat }, { body: startBody(choice) }).then(
      (job) => {
        set({ busy: false, followed: { id: job.id, chat, view: job }, said: `Started a job for ${names(chat) ?? "this chat"}.` });
        setStamp((n) => n + 1);
      },
      (error: unknown) => set({ busy: false, said: errorWords(error) }),
    );
  };
  const startAll = (choice: StartChoice): void => {
    set({ busy: true, batch: null, said: null, followed: null });
    app.client.call("POST /api/v1/bootstrap", {}, { body: { chats: "migrated", ...startBody(choice) } }).then(
      (batch) => {
        set({ busy: false, batch });
        setStamp((n) => n + 1);
      },
      (error: unknown) => set({ busy: false, said: errorWords(error) }),
    );
  };
  const answer = (chat: string, job: string, word: AnswerWord): void => {
    set({ busy: true, said: null });
    app.client.call("POST /api/v1/chats/:chat/bootstrap/:job/answer", { chat, job }, { body: answerBody(word) }).then(
      () => {
        set({ busy: false });
        setStamp((n) => n + 1);
      },
      (error: unknown) => set({ busy: false, said: errorWords(error) }),
    );
  };
  return <OfferView shown={shown} names={names} open={(chat) => app.go({ page: "live", chat })} onMore={more} onStartOne={startOne} onStartAll={startAll} onAnswer={answer} />;
}

/** The offer as drawn: every carried chat with its state, its start and its question, and the start for all of them. */
export function OfferView(props: { shown: OfferShown; names?: ChatNames; open?(chat: string): void; onMore(): void; onStartOne(chat: string, choice: StartChoice): void; onStartAll(choice: StartChoice): void; onAnswer(chat: string, job: string, word: AnswerWord): void }) {
  const { shown } = props;
  const names = props.names ?? NO_NAMES;
  const [picked, open] = useState<JobRef>();
  useEffect(() => open(undefined), [shown.followed?.id]);
  const active = picked ?? shown.followed;
  const first = shown.items[0];
  let body: ComponentChildren;
  if (shown.loading) body = <Skeleton label="Loading the carried chats" />;
  else if (shown.items.length === 0) body = <p class="lre-muted rpe-line">The last migration carried no chat.</p>;
  else
    body = (
      <>
        <ul class="lre-stack rpe-plain">
          {shown.items.map((item) => (
            <CarriedChat studio={open} key={item.chat} item={item} name={names(item.chat)} busy={shown.busy} {...(props.open === undefined ? {} : { onOpen: props.open })} onStart={(choice) => props.onStartOne(item.chat, choice)} onAnswer={(job, word) => props.onAnswer(item.chat, job, word)} />
          ))}
        </ul>
        {shown.next === null ? null : (
          <Button size="sm" variant="ghost" onClick={props.onMore}>
            More carried chats
          </Button>
        )}
        {first === undefined ? null : <StartForm start={first.start} underWay={[]} busy={shown.busy} label="Start for every carried chat, one after another" onStart={props.onStartAll} />}
      </>
    );
  return (
    <Section id="bootstrap" title="Bootstrap the carried chats">
      <p class="rpe-meta">Each chat the migration carried, with how its bootstrap stands. Start one for a chat, or one for every chat: RPE runs as many at once as its jobs settings allow and queues the rest.</p>
      {shown.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The carried chats could not be read">
          <span>{shown.problem}</span>
        </Banner>
      )}
      {shown.said === null ? null : <p class="rpe-meta">{shown.said}</p>}
      {active && <BootstrapDesk job={active} />}
      {shown.batch === null ? null : (
        <div class="lre-stack" data-batch="true">
          <span class="rpe-caption">Started ({shown.batch.started.length})</span>
          {shown.batch.started.map((s) => (
            <Row key={s.chat} k={<ChatName chat={s.chat} name={names(s.chat) ?? "Untitled chat"} {...(props.open === undefined ? {} : { onOpen: props.open })} />} v={`${JOB_STATE_WORDS[shown.items.find((i) => i.chat === s.chat && i.job?.id === s.job.id)?.job?.view?.state ?? s.job.state].words}`} />
          ))}
          <span class="rpe-caption">Refused ({shown.batch.refused.length})</span>
          {shown.batch.refused.map((r) => (
            <Row key={r.chat} k={<ChatName chat={r.chat} name={names(r.chat) ?? "Untitled chat"} {...(props.open === undefined ? {} : { onOpen: props.open })} />} v={r.why} />
          ))}
        </div>
      )}
      {body}
    </Section>
  );
}
