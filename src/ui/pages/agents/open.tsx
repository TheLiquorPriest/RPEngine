// One definition open (plan §5.2, §5.4, §14 Agents, §2.1 point 5; Q5; build 2's 2.11): which connection, model and effort it will really
// run with and where each comes from; its connection, model, effort, limits and sampling as settings, each changed for every chat or this
// chat with what its header says beside it and the way back to it; what it is handed before it does anything, part by part and tool by
// tool, counted (`handed.tsx`); what it is given by name with what provides each; and its whole form (`form.tsx`): every field of its
// header but its name, and its text, saved as his own file at a level. Its connection and model are settings, set here or for many agents
// at once from the table; the form writes the connection its definition names, which they stand over.

import type { AgentShown as ListedDefinition } from "../../../shared/api";
import { useState } from "preact/hooks";
import type { AgentDetailReply, AgentWay, ConnectionShown, GivenName, SettingView } from "../../../shared/api";
import { useApp } from "../../app";
import { Badge, Button, Section } from "../../../frontend/components";
import { useRead } from "../../reading";
import { counted, LEVEL_WORDS, num } from "../../words";
import { DRAW_RIGHT_WORDS, drawRightOf } from "../../../shared/picture-failures";
import type { SettingsShown } from "../settings";
import type { RowActions } from "../settings/row";
import { windowOfModel } from "../run-usage";
import { AgentForm } from "./form";
import { HandedSection } from "./handed";
import { AgentInspectorView, type AgentKeyWrite } from "./inspector";
import { type Field, ownLevel, sentWords, sourceWords } from "./profiles";
import { AgentSettings } from "./settings";

/** What a name in `given:` is, in words, by the kind the route gives it. */
export const GIVEN_KIND_WORDS: Readonly<Record<string, string>> = {
  file: "a file of the tree",
  chat: "the chat's messages",
  lore: "the lore",
  prompt: "the prompt",
  world: "the world's state",
  story: "the story record",
  cast: "the cast",
  turn: "the turn",
  index: "the lore index",
  ruleset: "the ruleset",
  map: "the map",
  view: "a view of the world",
};

export interface AgentOpenProps extends RowActions {
  chat: string | null;
  agent: ListedDefinition;
  /** Every definition in force, which its form offers as its writer and the agents it may start. */
  agents: readonly ListedDefinition[];
  connections: readonly ConnectionShown[];
  /** The settings of the chat's levels, the ones set per agent among them. */
  settings: SettingsShown;
  /** Counts the files and settings written, so what it is handed is counted again. */
  changed: number;
  /** Called when a file was written, so the list is read again. */
  onChanged(): void;
  onConnection(id: string): void;
  onFile(path: string): void;
}

function ModelSection(props: { agent: ListedDefinition; settings: readonly SettingView[]; connections: readonly ConnectionShown[]; onConnection(id: string): void }) {
  const { agent } = props;
  const run = agent.runsOn;
  const connection = run.connection;
  const window = connection === null || run.model === null ? null : windowOfModel(props.connections, connection.id, run.model);
  const from = (field: Field): string => sourceWords(run.from[field], ownLevel(props.settings, agent.name, field));
  return (
    <Section id="model" title="What it runs on">
      {connection === null ? (
        <p class="rpe-line" data-no-connection>
          No connection resolves for it ({from("connection")}): add one on Connections, or choose one of yours for it below or in the table.
        </p>
      ) : (
        <p class="rpe-line" data-runs-on>
          <Button size="sm" variant="ghost" onClick={() => props.onConnection(connection.id)}>
            {connection.name}
          </Button>{" "}
          <span class="rpe-meta">({from("connection")})</span> {run.model === null ? "(no model named)" : <code>{run.model}</code>} <span class="rpe-meta">({from("model")})</span>
          {window === null ? "" : `, a window of ${num(window)} tokens`}
        </p>
      )}
      <p class="rpe-line" data-effort>
        {run.effort === null ? (
          "Its effort is left to its provider's own default"
        ) : (
          <>
            It is set to think at <strong>{run.effort}</strong>
            {sentWords(run) === null ? "" : `; it is ${sentWords(run)}`}
          </>
        )}{" "}
        <span class="rpe-meta">({from("effort")})</span>.{agent.model === undefined || agent.model === "default" ? "" : ` Its header names the connection ${agent.model}.`}
        {agent.effort === undefined ? "" : ` Its header says ${agent.effort}.`}
      </p>
      <p class="rpe-meta">Its own setting stands over the profile in force, the profile over the effort set for its connection, and that over its definition.</p>
    </Section>
  );
}

/** A size in tokens as a row says it; nothing where none is known (RPH's own kinds are measured at the run). */
export function tokensWords(tokens: number | null | undefined): string {
  return tokens === null || tokens === undefined ? "" : counted(tokens, "token");
}

/** One name a definition is given, with what provides it, its size at the chat's newest turn, and a mark where nothing provides it. */
function GivenRow(props: { name: string; found: GivenName | undefined; missing: boolean }) {
  const { name, found, missing } = props;
  const size = tokensWords(found?.tokens);
  return (
    <li class="rpe-line" data-given-name={name}>
      <code>{name}</code>{" "}
      {found === undefined ? null : (
        <span class="rpe-meta">
          {GIVEN_KIND_WORDS[found.kind] ?? found.kind}
          {found.by === "rpe" ? ", RPE's" : ", RPH's"}
          {size === "" ? null : <span data-given-tokens={found.tokens ?? ""}>, {size} here now</span>}
        </span>
      )}{" "}
      {missing || found?.found === false ? <Badge tone="warn">nothing provides it</Badge> : null}
    </li>
  );
}

function GivenSection(props: { chat: string | null; agent: ListedDefinition }) {
  const app = useApp();
  const chat = props.chat;
  const given = useRead(chat === null ? null : () => app.client.call("GET /api/v1/chats/:chat/given", { chat }), [chat, props.agent.name]);
  const mine = given.value?.definitions.find((d) => d.name === props.agent.name);
  const purposes = Object.entries(props.agent.purposes ?? {});
  /** The sizes RPE knows of a list, summed: what a start would be handed of RPE's views here now. */
  const sum = (rows: readonly GivenName[] | undefined): string => {
    const known = (rows ?? []).flatMap((g) => (g.tokens === null ? [] : [g.tokens]));
    return known.length === 0 ? "" : tokensWords(known.reduce((a, b) => a + b, 0));
  };
  const all = sum(mine?.given);
  return (
    <Section id="given" title="What it is given">
      {props.agent.given.length === 0 ? <p class="lre-muted rpe-line">Nothing by name.</p> : null}
      <ul class="rpe-plain lre-stack" data-given>
        {props.agent.given.map((name) => (
          <GivenRow key={name} name={name} found={mine?.given.find((g) => g.name === name)} missing={mine?.missing.includes(name) === true} />
        ))}
      </ul>
      {all === "" ? null : (
        <p class="rpe-meta" data-given-sum>
          A start that names no purpose would be handed {all} of RPE's views here now; what RPH finds itself (files, messages, lore, the prompt) is measured at the run.
        </p>
      )}
      {purposes.length === 0 ? null : (
        <div class="lre-stack" data-purposes>
          <span class="rpe-caption">For a purpose a start names</span>
          <p class="rpe-meta">A start that names one of these (`for`) is handed its list in place of the one above.</p>
          {purposes.map(([purpose, names]) => {
            const found = mine?.purposes.find((p) => p.name === purpose);
            const size = sum(found?.given);
            return (
              <div key={purpose} class="lre-stack" data-purpose={purpose}>
                <span class="rpe-line">
                  <code>{purpose}</code>
                  {size === "" ? null : <span class="rpe-meta">: {size} of RPE's views here now</span>}
                </span>
                {names.length === 0 ? <p class="lre-muted rpe-line">Nothing by name.</p> : null}
                <ul class="rpe-plain lre-stack">
                  {names.map((name) => (
                    <GivenRow key={name} name={name} found={found?.given.find((g) => g.name === name)} missing={mine?.missing.includes(name) === true} />
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
      {chat === null ? <p class="rpe-meta">Open a chat to see what each name brings there.</p> : given.problem === null ? null : <p class="rpe-line">{given.problem}</p>}
    </Section>
  );
}

function DrawRightSection(props: { agent: ListedDefinition }) {
  const draw = drawRightOf({ sources: props.agent.sources });
  const words = DRAW_RIGHT_WORDS[draw.value];
  const where = draw.source === undefined ? "closed as shipped" : `${draw.source.path}${draw.source.line === undefined ? "" : ` line ${draw.source.line}`} (${LEVEL_WORDS[draw.source.level as keyof typeof LEVEL_WORDS].toLowerCase()})`;
  return (
    <Section id="draw-right" title="Drawing pictures">
      <p class="rpe-line" data-draw-right={draw.value}>
        <Badge tone={draw.value === "no" ? undefined : "pos"}>{`draw: ${draw.value}`}</Badge> <strong>{words.label}.</strong> {words.about} <span class="rpe-meta">({where}.)</span>
      </p>
    </Section>
  );
}

/** Converts a scenario section id (`""`, `"as.job"`, `"for.table"`, `"playing.user"`, `"session.gm"`) to query parameters. */
function scenarioQuery(chat: string | null, scenarioId: string): { chat?: string; as?: AgentWay; for?: string; playingUser?: boolean; session?: string } {
  const base: { chat?: string; as?: AgentWay; for?: string; playingUser?: boolean; session?: string } = chat === null ? {} : { chat };
  if (scenarioId.startsWith("as.")) base.as = scenarioId.slice("as.".length) as AgentWay;
  else if (scenarioId.startsWith("for.")) base.for = scenarioId.slice("for.".length);
  else if (scenarioId === "playing.user") base.playingUser = true;
  else if (scenarioId.startsWith("session.")) base.session = scenarioId.slice("session.".length);
  return base;
}

/** Validates that a detail reply came from the real route (guards against minimal mocks returning `{}`). */
function isAgentDetail(value: unknown): value is AgentDetailReply {
  return typeof value === "object" && value !== null && "agent" in value && "scenarios" in value && Array.isArray((value as AgentDetailReply).scenarios);
}

export function AgentOpen(props: AgentOpenProps) {
  const app = useApp();
  const { agent, chat } = props;
  const [scenarioId, setScenarioId] = useState("");
  const detailRead = useRead(
    () => app.client.call("GET /api/v1/agents/:agent/detail", { agent: agent.name }, { query: scenarioQuery(chat, scenarioId) }).catch(() => null),
    [agent.name, chat, scenarioId, props.changed],
  );
  const detail = isAgentDetail(detailRead.value) ? detailRead.value : null;
  const shownAgent = detail?.agent ?? agent;
  const draw = drawRightOf({ sources: shownAgent.sources });

  const onWriteKey = async (write: AgentKeyWrite): Promise<void> => {
    await app.client.call(
      "PUT /api/v1/agents/:agent/key",
      { agent: agent.name },
      {
        body: {
          chat,
          level: write.level,
          file: write.file,
          key: write.key,
          ...(write.section !== undefined ? { section: write.section } : {}),
          ...(write.remove === true ? { remove: true } : { value: write.value }),
        },
      },
    );
    detailRead.again();
    props.onChanged();
  };

  return (
    <div class="lre-stack" data-agent={agent.name}>
      <p class="rpe-line">
        <Badge>{LEVEL_WORDS[shownAgent.level]}</Badge> {shownAgent.off ? <Badge tone="warn">switched off</Badge> : <Badge tone="pos">in force</Badge>}
        {shownAgent.standing === true ? <Badge data-standing>standing</Badge> : null}
        {shownAgent.tier === undefined ? null : <Badge>{`tier ${shownAgent.tier}`}</Badge>} {shownAgent.lane === undefined ? null : <Badge>{`the agent's lane: ${shownAgent.lane}`}</Badge>}
        <Badge tone={draw.value === "no" ? undefined : "pos"} data-draw-right={draw.value}>{`draw: ${draw.value}`}</Badge>
        {shownAgent.replaces.length === 0 ? "" : ` replaces ${shownAgent.replaces.map((r) => LEVEL_WORDS[r.level].toLowerCase()).join(", ")}`}
      </p>
      <p class="rpe-line">{shownAgent.description}</p>
      <ModelSection agent={shownAgent} settings={props.settings.reply?.settings ?? []} connections={props.connections} onConnection={props.onConnection} />
      <DrawRightSection agent={shownAgent} />
      {detail === null ? null : (
        <AgentInspectorView
          chat={chat}
          detail={detail}
          scenarioId={scenarioId}
          onScenario={setScenarioId}
          onWriteKey={onWriteKey}
          onFile={props.onFile}
        />
      )}
      <AgentSettings client={app.client} chat={props.chat} agent={shownAgent} shown={props.settings} connections={props.connections.map((c) => c.name)} onWrite={props.onWrite} onTakeAway={props.onTakeAway} />
      <HandedSection chat={props.chat} agent={shownAgent} changed={props.changed} onChanged={props.onChanged} />
      <GivenSection chat={props.chat} agent={shownAgent} />
      <AgentForm key={`${agent.level}:${agent.path}`} chat={props.chat} agent={shownAgent} detail={detail} agents={props.agents} connections={props.connections} onChanged={props.onChanged} onFile={props.onFile} />
    </div>
  );
}
