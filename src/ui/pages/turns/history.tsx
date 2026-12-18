// PLAN §2B. Render only the selected run or ledger piece from its saved records.
import { SETTLE_WORDS, TURN_KIND_WORDS, replyErrorWords, runTitle, statusWords } from "../../live/turn-words";
import { Icon } from "../../icons";
import { Markdown, Written } from "../../markdown";
import type { ToolResult, TurnRunKind } from "../../../shared/api";
import { displayDefinitionName } from "../../../shared/moves";
import { Badge, Disclosure, drawnOnChange, Pre } from "../../../frontend/components";
import { type AgentNode, type AgentState, agentState, agentUsage, type CallStep, lanesOf, type RunNode, runTotals, type SessionNode, type Step, stretchState, type ToolStep } from "../../live/types";
import { type NoticeLines, NO_NOTICES } from "../../notice-words";
import { JOB_STATE_WORDS } from "../jobs/words";
import { counted, duration, json, num, tokenWords, usageCostWords } from "../../words";
import { AGENT_WORDS, TodoList, stretchLineWords, NoteView } from "./history-notes";

/** How an agent or a stretch stands, as a mark. */
function AgentStateBadge(props: { state: AgentState }) {
  return <Badge tone={AGENT_WORDS[props.state].tone}>{AGENT_WORDS[props.state].words}</Badge>;
}

/** How long a run has gone on, or took. */
function runSpan(run: RunNode, now: number): number | null {
  const from = run.startedAt ?? run.firstAt;
  if (from === null) return null;
  return (run.endedAt ?? (run.outcome === null ? now : run.lastAt ?? from)) - from;
}

/** A run's head; `kind`, where the page knows it from RPE, names a settle run as one (the harness runs it as a continue) and its ending with no reply as normal. A job's run stands as its job does, in the Jobs page's words. */
export function RunHead(props: { run: RunNode; now: number; kind?: TurnRunKind }) {
  const { run } = props;
  const kind = props.kind ?? run.kind ?? undefined;
  const outcome = run.outcome?.status ?? "running";
  const released = run.released !== null || run.outcome?.released === true;
  const status = run.job === null ? statusWords(kind, outcome, released) : JOB_STATE_WORDS[run.job.state];
  const span = runSpan(run, props.now);
  const totals = runTotals(run);
  const failure = run.outcome?.error === undefined || (kind === "settle" && outcome === "no-reply") ? null : replyErrorWords(run.outcome.error, run.outcome.status);
  return (
    <div class="rpe-runhead" data-run={run.run}>
      <div class="lre-spread">
        <strong class="rpe-runhead-title">{kind === "settle" && run.started !== null ? `${TURN_KIND_WORDS.settle}, led by ${run.started.lead}` : runTitle(run)}</strong>
        <span class="lre-inline">
          <Badge tone={status.tone}>{status.words}</Badge>
          {span === null ? null : <span class="lre-muted lre-num">{run.outcome === null ? `for ${duration(span)}` : `in ${duration(span)}`}</span>}
        </span>
      </div>
      <div class="rpe-stats">
        <span>{counted(totals.agents, "agent")}</span>
        <span>{counted(totals.calls, "model call")}</span>
        <span>{counted(totals.tools, "tool call")}</span>
        <span>{counted(totals.rules, "rule fired", "rules fired")}</span>
        <span class="lre-num">{`${tokenWords(totals.usage)}${totals.usage.calls > 0 || totals.usage.cost !== undefined ? ` · ${usageCostWords(totals.usage)}` : ""}`}</span>
      </div>
      {kind === "settle" ? <p class="rpe-meta" data-settle>{SETTLE_WORDS}</p> : null}
      {failure === null ? null : <p class="lre-neg rpe-line">{failure}</p>}
    </div>
  );
}

/** What went to the chat: the reply's text as it streams, and the progress lines its thinking block was given. */
export function ReplyBox(props: { run: RunNode }) {
  const { reply } = props.run;
  const streaming = props.run.released === null && props.run.outcome === null;
  const progress = reply.progress.filter((line) => line !== "");
  if (reply.text === "" && progress.length === 0) return <p class="lre-muted rpe-line">{streaming ? "Nothing has gone to the chat yet." : "Nothing went to the chat."}</p>;
  return (
    <div class="lre-stack">
      {progress.length === 0 ? null : (
        <ul class="rpe-progress" aria-label="Progress lines in the chat's thinking block">
          {progress.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
      {reply.text === "" ? null : <Pre text={reply.text} mono={false} live={streaming} />}
    </div>
  );
}

// ---------------------------------------------------------------- the tree

/**
 * The run's agents as a tree, by lane and by standing session: each lane its definitions name (the lead's first), each session in
 * it with its tier as a mark, its stretches in one place and the owner's words said to it, then its agents, each with the helpers it
 * started under it. An agent of no session stands in its lane alone. A run whose agents name no session and no lane is the plain
 * tree: the lead first, each agent under the one that started it. The owner's words in the run said to no session come first.
 * `notices` are the words of the notices file, for the records that are notices.
 */
export function AgentTree(props: { run: RunNode; now: number; notices?: NoticeLines }) {
  const notices = props.notices ?? NO_NOTICES;
  const { run, now } = props;
  const lanes = lanesOf(run);
  const plain = run.sessions.size === 0 && lanes.every((lane) => lane.lane === null);
  const told = run.told.filter((note) => note.record.event.kind !== "spoke" || note.record.event.window === true);
  return (
    <div class="rpe-tree">
      {told.length === 0 ? null : (
        <ol class="rpe-steps" aria-label="Your words in this run">
          {told.map((note) => (
            <li key={note.key} class="rpe-step note" data-seqs={note.seqs.join(",")}>
              <NoteView step={note} notices={notices} />
            </li>
          ))}
        </ol>
      )}
      {plain
        ? run.roots.map((id) => <AgentBox key={id} run={run} id={id} now={now} depth={0} notices={notices} />)
        : lanes.map((lane) => (
            <section key={lane.lane ?? ""} class="rpe-lane" data-lane={lane.lane ?? ""}>
              <p class="rpe-caption">{lane.lane === null ? "The Author and its staff" : `Lane: ${lane.lane}`}</p>
              {lane.items.map((item) =>
                "session" in item ? <SessionBox key={`session:${item.session.key}`} run={run} session={item.session} now={now} notices={notices} /> : <AgentBox key={item.agent.ref.id} run={run} id={item.agent.ref.id} now={now} depth={0} notices={notices} />,
              )}
            </section>
          ))}
    </div>
  );
}

/**
 * One standing session in a run. It is made new whenever anything of it changes (live-model.ts), so one that is the same object as at
 * the last redraw, and has no agent at work while the clock moves, is not drawn again: a redraw costs the session that changed.
 */
const SessionBox = drawnOnChange(
  (props: { run: RunNode; session: SessionNode; now: number; notices: NoticeLines }) => {
    const { run, session } = props;
    const lead = run.started !== null && run.started.lead === session.key;
    const defName = session.definition === null ? null : displayDefinitionName(session.definition);
    const what = defName === null ? null : session.plays === null ? defName : `${defName}, playing ${session.plays}`;
    return (
      <details class="rpe-session" open data-session={session.key}>
        <summary class="rpe-session-head">
          <Icon name={lead ? "wand" : "users"} size={18} />
          <span class="rpe-agent-name">{session.key}</span>
          {session.tier === null ? null : (
            <Badge tone="gm" title="Its tier">
              {session.tier}
            </Badge>
          )}
          <span class="rpe-meta">
            {[lead ? "the run's lead" : "standing session", what, session.stretches.length === 0 ? null : counted(session.stretches.length, "stretch", "stretches")].filter((part) => part !== null).join(" · ")}
          </span>
        </summary>
        <div class="rpe-agent-body">
          {session.stretches.length === 0 ? null : (
            <ul class="rpe-reports" aria-label="Its stretches in this run" data-stretches>
              {session.stretches.map((shown) => (
                <li key={shown.stretch.id} data-stretch={shown.stretch.id}>
                  {stretchLineWords(shown.stretch)}. <AgentStateBadge state={stretchState(run, shown)} />
                </li>
              ))}
            </ul>
          )}
          {session.told.length === 0 ? null : (
            <ol class="rpe-steps" aria-label="Your words to it">
              {session.told.map((note) => (
                <li key={note.key} class="rpe-step note" data-seqs={note.seqs.join(",")}>
                  <NoteView step={note} notices={props.notices} />
                </li>
              ))}
            </ol>
          )}
          {session.roots.map((id) => (
            <AgentBox key={id} run={run} id={id} now={props.now} depth={0} notices={props.notices} />
          ))}
        </div>
      </details>
    );
  },
  (before, after) => before.session === after.session && before.notices === after.notices && before.run.outcome === after.run.outcome && (before.now === after.now || after.session.open === 0 || after.run.outcome !== null),
);

function agentName(agent: AgentNode): string {
  const def = displayDefinitionName(agent.ref.definition);
  return agent.ref.plays === undefined ? def : `${def}, playing ${agent.ref.plays}`;
}

/** An agent another started, under it: drawn whole where it works for the same session, else named, since it is drawn under its own session. */
function Started(props: { run: RunNode; id: string; under: string | null; now: number; depth: number; notices: NoticeLines }) {
  const session = props.run.agents.get(props.id)?.session ?? null;
  if (session !== null && session !== props.under) return <p class="rpe-meta" data-elsewhere={props.id}>Started {props.id}, whose work is under the session {session}.</p>;
  return <AgentBox run={props.run} id={props.id} now={props.now} depth={props.depth} notices={props.notices} />;
}

/**
 * One agent, with the agents it started under it. A change to an agent makes it and every agent it works under new (live-model.ts),
 * so one that is the same object as at the last redraw, and is not at work while the clock moves, is not drawn again.
 */
const AgentBox = drawnOnChange(
  (props: { run: RunNode; id: string; now: number; depth: number; notices: NoticeLines }) => {
    const agent = props.run.agents.get(props.id);
    if (agent === undefined) return null;
    const state = agentState(agent, props.run);
    const usage = agentUsage(agent);
    const calls = agent.steps.filter((s) => s.kind === "call").length;
    const rules = agent.steps.filter((s) => s.kind === "note" && s.record.event.kind === "rule_fired").length;
    const placed = new Set(agent.steps.flatMap((s) => (s.kind === "tool" ? s.agents : [])));
    const loose = agent.children.filter((id) => !placed.has(id));
    const last = agent.steps.findLast((s) => s.kind === "call")?.key;
    const tier = agent.ref.tier !== undefined && agent.session === null ? agent.ref.tier : null;
    return (
      <details class="rpe-agent" open data-agent={agent.ref.id} data-depth={props.depth}>
        <summary class="rpe-agent-head">
          <Icon name={props.depth === 0 ? "wand" : agent.ref.plays === undefined ? "users" : "user"} size={18} />
          <span class="rpe-agent-name">{agentName(agent)}</span>
          <Badge tone={AGENT_WORDS[state].tone}>{AGENT_WORDS[state].words}</Badge>
          {agent.stretch === null ? null : <Badge>stretch {agent.stretch.id}</Badge>}
          {tier === null ? null : (
            <Badge tone="gm" title="Its tier">
              {tier}
            </Badge>
          )}
          <span class="rpe-meta lre-num">
            {counted(calls, "call")}
            {rules > 0 ? ` · ${counted(rules, "rule fired", "rules fired")}` : ""} · {tokenWords(usage)}
            {usage.calls > 0 || usage.cost !== undefined ? ` · ${usageCostWords(usage)}` : ""}
          </span>
        </summary>
        <div class="rpe-agent-body">
          {agent.todo === null || agent.todo.length === 0 ? null : <TodoList items={agent.todo} />}
          <ol class="rpe-steps">
            {agent.steps.map((step) => (
              <li key={step.key} class={`rpe-step ${step.kind}`} data-seqs={step.seqs.join(",")}>
                <StepView step={step} run={props.run} now={props.now} depth={props.depth} last={step.key === last} under={agent.session} notices={props.notices} />
              </li>
            ))}
          </ol>
          {loose.length === 0 ? null : (
            <div class="rpe-children">
              {loose.map((id) => (
                <Started key={id} run={props.run} id={id} under={agent.session} now={props.now} depth={props.depth + 1} notices={props.notices} />
              ))}
            </div>
          )}
        </div>
      </details>
    );
  },
  (before, after) => {
    const agent = after.run.agents.get(after.id);
    return (
      before.id === after.id &&
      before.depth === after.depth &&
      before.notices === after.notices &&
      before.run.agents.get(before.id) === agent &&
      before.run.outcome === after.run.outcome &&
      (before.now === after.now || agent === undefined || agent.ended !== null || after.run.outcome !== null)
    );
  },
);

/** Whether a step's words still move with the clock: a call not yet answered, a tool not yet ended. */
function moving(step: Step): boolean {
  return step.kind === "call" ? step.answer === null : step.kind === "tool" && step.ended === null;
}

/**
 * One step of an agent. A run changes only along the path of what came (live-model.ts), so a step that
 * is the same object as at the last redraw, and does not move with the clock, is not drawn again: a
 * redraw of a long run costs what changed in it, not all it holds. A tool call that started agents is
 * drawn again when one of those agents changed, since their steps live in the run beside it. `under` is
 * the session the step's agent works for.
 */
const StepView = drawnOnChange(
  (props: { step: Step; run: RunNode; now: number; depth: number; last: boolean; under: string | null; notices: NoticeLines }) => {
    const { step } = props;
    if (step.kind === "call") return <CallView step={step} open={props.last} now={props.now} />;
    if (step.kind === "tool") return <ToolView step={step} run={props.run} now={props.now} depth={props.depth} under={props.under} notices={props.notices} />;
    return <NoteView step={step} notices={props.notices} />;
  },
  (before, after) =>
    before.step === after.step &&
    before.last === after.last &&
    before.depth === after.depth &&
    before.under === after.under &&
    before.notices === after.notices &&
    (before.now === after.now || !moving(after.step)) &&
    (after.step.kind !== "tool" || after.step.agents.length === 0 || (before.run.outcome === after.run.outcome && after.step.agents.every((id) => before.run.agents.get(id) === after.run.agents.get(id)))),
);

function CallView(props: { step: CallStep; open: boolean; now: number }) {
  const { step } = props;
  const answer = step.answer;
  const thinking = answer?.thinking ?? "";
  return (
    <div class="lre-stack">
      <div class="rpe-step-head">
        <Icon name="sparkle" size={16} />
        <span class="rpe-step-title">Model call {step.call}</span>
        <Badge>{answer?.model ?? step.sent.model}</Badge>
        {answer?.stop === "resending" || answer?.cutToFit === true ? <Badge tone="warn">resent smaller</Badge> : null}
        <span class="rpe-meta lre-num">
          {counted(step.sent.messages, "message")} · {counted(step.sent.tools, "tool")}
          {answer === null
              ? ` · sent, no answer yet for ${duration(props.now - step.at)}`
            : ` · ${duration(answer.ms)} · ${tokenWords(answer.usage)}${answer.usage.calls > 0 || answer.usage.cost !== undefined ? ` · ${usageCostWords(answer.usage, answer.cutShort ? { cutShort: true } : undefined)}` : ""} · ${answer.stop}`}
        </span>
      </div>
      {answer?.stop === "resending" || answer?.cutToFit === true ? (
        <p class="rpe-meta">The provider cut the request to fit its window with nothing written: this try was made again smaller.</p>
      ) : answer?.error === undefined ? null : (
        <p class="lre-neg rpe-line">{answer.error}</p>
      )}
      {thinking === "" ? null : (
        <Disclosure summary="Thinking" defaultOpen={props.open}>
          <Pre text={thinking} mono={false} />
        </Disclosure>
      )}
      {answer === null || answer.text === "" ? null : (
        <Disclosure summary="What it wrote" defaultOpen={props.open}>
          <Markdown text={answer.text} class="lre-md rpe-written" />
        </Disclosure>
      )}
      {answer === null || answer.toolCalls.length === 0 ? null : <p class="rpe-meta">Asked for: {answer.toolCalls.map((c) => c.name).join(", ")}</p>}
    </div>
  );
}

/** A tool's answer as its model was shown it: text as written, a picture by its type. */
function resultText(result: ToolResult): string {
  return result.content.map((part) => (part.type === "text" ? part.text : `[a picture, ${part.mimeType}]`)).join("\n");
}

function ToolView(props: { step: ToolStep; run: RunNode; now: number; depth: number; under: string | null; notices: NoticeLines }) {
  const { step } = props;
  const ended = step.ended;
  const result = ended?.result;
  return (
    <div class="lre-stack">
      <div class="rpe-step-head">
        <Icon name="wrench" size={16} />
        <span class="rpe-step-title">{step.started.tool}</span>
        {step.started.via === undefined ? null : <Badge>{step.started.via === "codemode" ? "from a script (code mode)" : `through ${step.started.via}`}</Badge>}
        {ended === null ? <Badge tone="accent">running</Badge> : result?.error === true ? <Badge tone="neg">failed</Badge> : ended.clean ? <Badge tone="pos">clean</Badge> : <Badge tone="warn">with reports</Badge>}
        {ended?.endedRun === true ? <Badge>ended the run</Badge> : null}
        <span class="rpe-meta lre-num">{ended === null ? `for ${duration(props.now - step.at)}` : duration(ended.ms)}</span>
      </div>
      <Disclosure summary="Arguments">
        <Pre text={json(step.started.args)} />
      </Disclosure>
      {step.updates.map((update, i) => (
        <Disclosure key={i} summary={`While it ran (${i + 1})`}>
          <Pre text={resultText(update)} />
        </Disclosure>
      ))}
      {step.agents.length === 0 ? null : (
        <div class="rpe-children">
          {step.agents.map((id) => (
            <Started key={id} run={props.run} id={id} under={props.under} now={props.now} depth={props.depth + 1} notices={props.notices} />
          ))}
        </div>
      )}
      {result === undefined ? null : (
        <div class="lre-stack" data-answer>
          <span class="rpe-caption">Its answer</span>
          {step.agents.length === 0 ? <Pre text={resultText(result)} /> : <Written text={resultText(result)} />}
          {result.reports === undefined || result.reports.length === 0 ? null : (
            <ul class="rpe-reports" aria-label="What it reported">
              {result.reports.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          )}
          {result.marks === undefined || result.marks.length === 0 ? null : (
            <span class="lre-inline">
              {result.marks.map((mark) => (
                <Badge key={mark} tone="gm">
                  {mark}
                </Badge>
              ))}
            </span>
          )}
          {result.details === undefined ? null : (
            <Disclosure summary="Details">
              <Pre text={json(result.details)} />
            </Disclosure>
          )}
        </div>
      )}
    </div>
  );
}
