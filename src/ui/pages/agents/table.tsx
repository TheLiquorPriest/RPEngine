// The Agents page's table (Q5: "bulk edit for agents, so users can easily change models and effort and providers across agents"): a
// row for every definition in force, with its connection, model and effort and where each comes from, its level, whether it is off
// and whether an update waits; rows chosen by a box each, every row the filter shows, or all; and one form that sets the connection,
// model and effort of the chosen rows at a level in one press (one write of that level's file), or takes their own settings away so
// the profile, else the definition, holds. What changed is said after it, agent by agent. A row's name opens the agent. The rows are
// grouped by the tier their headers name (Top, Heads, Staff, Cast, Outside the company) and within a tier by the agent's lane, each
// group's rows chosen together by its heading; a column says what each agent is handed before it does anything, in tokens (build 2's
// 2.11), its tools marked where what is held of them against `tools.fixedTokens` passes it (`toolMark`: the list less the tools that
// write the reply).

import type { AgentShown as ListedDefinition } from "../../../shared/api";
import { Fragment } from "preact";
import { useContext, useState } from "preact/hooks";
import { Badge, Banner, Button, SearchField, Section } from "../../../frontend/components";
import type { AgentsHandedReply, ConnectionShown, SettingView, WholeFileSplitPreview } from "../../../shared/api";
import { overMark } from "../../../shared/tool-mark";
import { AppContext } from "../../app";
import { useRead } from "../../reading";
import { EffortSelect, effortsForModel, ModelPicker, type ModelPickerClient, type ModelPickerModel } from "../../model-picker";
import { counted, errorWords, LEVEL_WORDS, num } from "../../words";
import { DRAW_RIGHT_WORDS, drawRightOf } from "../../../shared/picture-failures";
import { LevelBar } from "../settings/levelbar";
import { type ChangeLevel, SET_AT_WORDS } from "../settings/model";
import { agentMatches, backWrites, changedWords, chosenWrites, FIELDS, type Field, type FieldChoice, fieldWords, LEAVE, type LevelWrites, ownLevel, sourceWords } from "./profiles";

/** Each column as the table heads it. */
const FIELD_WORDS: Readonly<Record<Field, string>> = { connection: "Connection", model: "Model", effort: "Effort" };

/** What "back" brings, by field, as the form's last choice names it. */
const BACK_WORDS: Readonly<Record<Field, string>> = {
  connection: "as the profile, else its definition, says",
  model: "as the profile, else its connection, says",
  effort: "as the profile, its connection or its definition says",
};

/** What `~` means for the model and the effort: the connection's own, over the profile and the definition. */
const CONNECTION_OWN = "its connection's own";

/** The tiers in the order the table groups them, each with its heading; a tier no definition of the design names is headed by its name, after these. */
const TIER_WORDS: readonly (readonly [string, string])[] = [
  ["top", "Top"],
  ["head", "Heads"],
  ["staff", "Staff"],
  ["cast", "Cast"],
  ["none", "Outside the company"],
];

/** The agent's lanes in the order a tier's rows are grouped by them; another lane follows these by its name. */
const LANE_ORDER: readonly string[] = ["gm", "story", "record", "reply", "cast", "world", "build", "none"];

/** A tier's heading, or a lane's within it: its name in words, and the agents under it in the table's order. */
export interface AgentGroup {
  /** The tier or lane as the header names it; null where it names none. */
  name: string | null;
  words: string;
  agents: ListedDefinition[];
}

/** Where a name stands in an order: its place among those named, else after them all. */
function rank(order: readonly string[], name: string | null): number {
  if (name === null) return order.length + 1;
  const at = order.indexOf(name);
  return at < 0 ? order.length : at;
}

/** The agents in their tiers, in the tiers' order, and within each tier in their lanes; the agents keep the order they were given in. */
export function agentGroups(agents: readonly ListedDefinition[]): (AgentGroup & { lanes: AgentGroup[] })[] {
  const by = <K extends "tier" | "lane">(list: readonly ListedDefinition[], key: K): Map<string | null, ListedDefinition[]> => {
    const out = new Map<string | null, ListedDefinition[]>();
    for (const a of list) out.set(a[key] ?? null, [...(out.get(a[key] ?? null) ?? []), a]);
    return out;
  };
  const tierOrder = TIER_WORDS.map(([t]) => t);
  const sorted = <T,>(map: Map<string | null, T>, order: readonly string[]): [string | null, T][] => [...map].sort(([a], [b]) => rank(order, a) - rank(order, b) || (a ?? "").localeCompare(b ?? ""));
  return sorted(by(agents, "tier"), tierOrder).map(([tier, list]) => ({
    name: tier,
    words: tier === null ? "No tier in its header" : (TIER_WORDS.find(([t]) => t === tier)?.[1] ?? `The tier ${tier}`),
    agents: list,
    lanes: sorted(by(list, "lane"), LANE_ORDER).map(([lane, under]) => ({ name: lane, words: lane === null ? "No lane in its header" : lane === "none" ? "No lane" : `The agent's lane: ${lane}`, agents: under })),
  }));
}

/** What each agent is handed, by its name, as the table's column reads it. */
export type HandedRows = { most: number | null; rows: ReadonlyMap<string, AgentsHandedReply["agents"][number]> };

/** One agent's handed cell: its total, its opening and its tools whole, what of them is held against the mark where the reply's tools are left out, and a mark where that passes what he allows. */
function HandedCell(props: { handed: HandedRows | null; agent: string }) {
  const row = props.handed?.rows.get(props.agent);
  if (row === undefined) return <td data-field="handed">{props.handed === null ? "…" : ""}</td>;
  const most = props.handed?.most ?? null;
  const over = most === null ? 0 : overMark(row.held, most);
  return (
    <td data-field="handed" data-total={row.total}>
      <span class="lre-stack">
        <span>{`${counted(row.total, "token")} (${num(row.opening)} prompt · ${num(row.tools)} tools)`}</span>
        {most === null ? null : <span class="rpe-meta" data-held={row.held}>{`Tool budget: ${num(row.held)} / ${counted(most, "token")}`}</span>}
        {row.held === row.tools ? null : <span class="rpe-meta">{`Excludes ${counted(row.tools - row.held, "token")} for reply tools.`}</span>}
        {over > 0 ? <Badge tone="warn">{`Tools over budget (+${counted(over, "token")})`}</Badge> : null}
        {row.kept === undefined || (row.kept.opening === row.opening && row.kept.tools === row.tools) ? null : <span class="rpe-meta">{`Open session: ${counted(row.kept.opening + row.kept.tools, "token")}`}</span>}
      </span>
    </td>
  );
}

/** A tier's or a lane's heading row: its words, how many agents are under it, and a box that chooses them all, or none where all are chosen. */
function GroupHead(props: { group: AgentGroup; depth: "tier" | "lane"; chosen: ReadonlySet<string>; onChoose(names: readonly string[], on: boolean): void }) {
  const names = props.group.agents.map((a) => a.name);
  const all = names.every((n) => props.chosen.has(n));
  return (
    <tr class="rpe-group-row" data-group={`${props.depth}:${props.group.name ?? ""}`}>
      <th scope="rowgroup" colSpan={5}>
        <label class={`lre-inline rpe-group-head${props.depth === "lane" ? " rpe-group-lane" : ""}`}>
          <input type="checkbox" aria-label={`Choose every agent of ${props.group.words}`} checked={all} onChange={() => props.onChoose(names, !all)} />
          <span class={props.depth === "tier" ? "rpe-strong" : undefined}>{props.group.words}</span>
          <span class="rpe-meta">{counted(names.length, "agent")}</span>
        </label>
      </th>
    </tr>
  );
}

/** Formats the restriction notice beside a whole-file definition carrying `speaks:` or `starts:` (`4.01-tasks.md` §5.5 line 643). */
export function wholeFileRestrictionWords(split: Pick<WholeFileSplitPreview, "speaks" | "starts">): string | null {
  const speaks = split.speaks ?? [];
  const starts = split.starts ?? [];
  if (speaks.length > 0 && starts.length > 0) {
    return `This file keeps this agent from speaking to ${speaks.join(", ")} and from starting ${starts.join(", ")} until it is split.`;
  }
  if (speaks.length > 0) {
    return `This file keeps this agent from speaking to ${speaks.join(", ")} until it is split.`;
  }
  if (starts.length > 0) {
    return `This file keeps this agent from starting ${starts.join(", ")} until it is split.`;
  }
  return null;
}

export interface AgentsTableProps {
  client?: ModelPickerClient;
  chat: string | null;
  agents: readonly ListedDefinition[];
  settings: readonly SettingView[];
  connections: readonly ConnectionShown[];
  /** The agent open, by name. */
  open: string | null;
  /** Where an update waits for an agent's file, in words; null where none does. */
  waits(path: string): string | null;
  /** Whole-file split preview by path, where an agent's definition is a whole file from an earlier build. */
  splitsByPath?: ReadonlyMap<string, WholeFileSplitPreview>;
  onOpen(name: string): void;
  /** What each agent is handed, in tokens; null while it is read. */
  handed: HandedRows | null;
  /** Sends the writes, level by level, and answers the agents as they then stand. */
  onWrite(writes: readonly LevelWrites[]): Promise<readonly ListedDefinition[]>;
}

/** A choice of the form as its select holds it: `leave`, `set:<value>`, `name` (a model typed beside it), `none` or `back`. */
function choiceOf(held: string, typed: string): FieldChoice {
  if (held.startsWith("set:")) return { do: "set", value: held.slice(4) };
  if (held === "name") return typed.trim() === "" ? LEAVE : { do: "set", value: typed.trim() };
  if (held === "none") return { do: "none" };
  if (held === "back") return { do: "back" };
  return LEAVE;
}

export function AgentsTable(props: AgentsTableProps) {
  const app = useContext(AppContext);
  const pickerClient = props.client ?? app?.client;
  const { agents, settings } = props;
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [held, setHeld] = useState<Record<Field, string>>({ connection: "leave", model: "leave", effort: "leave" });
  const [model, setModel] = useState("");
  const [loadedModels, setLoadedModels] = useState<readonly ModelPickerModel[]>([]);
  const [level, setLevel] = useState<ChangeLevel>("global");
  const [busy, setBusy] = useState<"set" | "back" | null>(null);
  const [said, setSaid] = useState<{ lead: string; lines: string[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const shown = agents.filter((a) => agentMatches(a, query, settings) || (query.trim() !== "" && [a.tier, a.lane].some((n) => n !== undefined && n.toLowerCase().includes(query.trim().toLowerCase()))));
  const groups = agentGroups(shown);
  const names = agents.map((a) => a.name).filter((n) => chosen.has(n));
  const allShown = shown.length > 0 && shown.every((a) => chosen.has(a.name));
  const choices = { connection: choiceOf(held.connection, ""), model: choiceOf(held.model, model), effort: choiceOf(held.effort, "") };
  const anything = FIELDS.some((f) => choices[f].do !== "leave");
  const where = props.chat === null ? "global" : level;
  const models = [...new Set(props.connections.flatMap((c) => (c.model === undefined ? [] : [c.model])))].sort();
  const fallbackModels: ModelPickerModel[] = models.map((id) => ({ id, name: id }));
  const selected = agents.filter(a => chosen.has(a.name));
  const sameConnection = selected[0]?.runsOn.connection?.id;
  const common = selected.every(a => a.runsOn.connection?.id === sameConnection) ? sameConnection : undefined;
  const bulkConnection = held.connection.startsWith("set:") ? held.connection.slice(4) : held.connection === "leave" && common || "default";
  const current = selected[0]?.runsOn.model;
  const inherited = held.model === "none"
    ? props.connections.find(c => bulkConnection === "default" ? c.default : c.name === bulkConnection || c.id === bulkConnection)?.model
    : held.model === "leave" && selected.every(a => a.runsOn.model === current) ? current : null;
  const catalog = useRead(!pickerClient || !inherited || !names.length ? null : () =>
    pickerClient.call("GET /api/v1/connections/:id/models", { id: bulkConnection }, { query: { of: "chat" } }), [bulkConnection]);
  const choose = (picked: readonly string[], on: boolean): void =>
    setChosen((was) => {
      const next = new Set(was);
      for (const name of picked) {
        if (on) next.add(name);
        else next.delete(name);
      }
      return next;
    });
  const press = (what: "set" | "back"): void => {
    if (busy !== null || names.length === 0) return;
    const writes = what === "set" ? chosenWrites(names, choices) : backWrites(names);
    setBusy(what);
    setProblem(null);
    setSaid(null);
    props.onWrite([{ level: where, writes }]).then(
      (after) => {
        setBusy(null);
        const lines = changedWords(agents, after, names);
        const whom = `${names.length} ${names.length === 1 ? "agent" : "agents"}`;
        const lead = what === "set" ? `Written ${SET_AT_WORDS[where]} for ${whom}: ${writes.length} ${writes.length === 1 ? "setting" : "settings"}.` : `Their own settings ${SET_AT_WORDS[where]} are taken away for ${whom}.`;
        setSaid({ lead: lines.length === 0 ? `${lead} What they run on is as it was: a nearer level's own setting may stand over this one.` : lead, lines });
      },
      (error: unknown) => {
        setBusy(null);
        setProblem(errorWords(error));
      },
    );
  };
  return (
    <div class="lre-stack" data-agents-table>
      <SearchField value={query} label="Find an agent" placeholder="Find an agent by its name, tier, lane, connection, model or effort" status={query.trim() === "" ? undefined : `${shown.length} shown`} onInput={setQuery} />
      <div class="rpe-set-tablewrap">
        <table class="rpe-set-table" data-agents>
          <thead>
            <tr>
              <th scope="col">
                <label class="lre-inline">
                  <input type="checkbox" aria-label="Choose every agent shown" checked={allShown} disabled={shown.length === 0} onChange={() => choose(shown.map((a) => a.name), !allShown)} />
                  Agent
                </label>
              </th>
              <th scope="col" title="What it is handed before it does anything: its opening block and its tools">
                Tokens
              </th>
              {FIELDS.map((f) => (
                <th key={f} scope="col">
                  {FIELD_WORDS[f]}
                </th>
              ))}
            </tr>
          </thead>
          {groups.map((tier) => (
            <tbody key={`tier:${tier.name ?? ""}`} data-tier={tier.name ?? ""}>
              <GroupHead group={tier} depth="tier" chosen={chosen} onChoose={choose} />
              {tier.lanes.map((lane) => (
                <Fragment key={`lane:${lane.name ?? ""}`}>
                  {tier.lanes.length === 1 && lane.name === null ? null : <GroupHead group={lane} depth="lane" chosen={chosen} onChoose={choose} />}
                  {lane.agents.map((a) => {
                    const waits = props.waits(a.path);
                    const draw = drawRightOf({ sources: a.sources });
                    const wholeSplit = props.splitsByPath?.get(a.path);
                    const restriction = wholeSplit === undefined ? null : wholeFileRestrictionWords(wholeSplit);
                    return (
                      <tr key={`${a.level}:${a.path}`} data-agent-row={a.name} data-draw-right={draw.value} aria-current={props.open === a.name ? "true" : undefined}>
                        <th scope="row">
                          <span class="lre-inline">
                            <input type="checkbox" aria-label={`Choose ${a.name}`} checked={chosen.has(a.name)} onChange={() => choose([a.name], !chosen.has(a.name))} />
                            <Button size="sm" variant="ghost" current={props.open === a.name} onClick={() => props.onOpen(a.name)}>
                              {a.name}
                            </Button>
                          </span>
                          <span class="lre-inline">
                            <Badge>{LEVEL_WORDS[a.level]}</Badge>
                            {a.off ? <Badge tone="warn">off</Badge> : null}
                            {draw.value === "no" ? null : (
                              <Badge tone="pos" title={DRAW_RIGHT_WORDS[draw.value].about}>{`draw: ${draw.value}`}</Badge>
                            )}
                            {wholeSplit === undefined ? null : <Badge tone="warn">A definition from an earlier build</Badge>}
                            {waits === null ? null : <Badge tone="warn">{waits}</Badge>}
                          </span>
                          {restriction === null ? null : (
                            <span class="rpe-meta" data-whole-file-restriction={a.name}>
                              {restriction}
                            </span>
                          )}
                        </th>
                        <HandedCell handed={props.handed} agent={a.name} />
                        {FIELDS.map((f) => (
                          <td key={f} data-field={f}>
                            <span class="lre-stack">
                              <span>{fieldWords(a, f)}</span>
                              <span class="rpe-meta" data-from={a.runsOn.from[f].by}>
                                {sourceWords(a.runsOn.from[f], ownLevel(settings, a.name, f))}
                              </span>
                            </span>
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </Fragment>
              ))}
            </tbody>
          ))}
        </table>
      </div>
      {shown.length === 0 && agents.length > 0 ? <p class="lre-muted rpe-line">No agent matches that.</p> : null}
      {names.length === 0 ? null : (
        <div class="lre-stack" data-bulk-panel>
          <p class="rpe-line rpe-meta lre-inline" data-chosen>
            <span>{`${names.length} of ${agents.length} chosen.`}</span>
            <Button size="sm" variant="ghost" disabled={names.length === agents.length} onClick={() => choose(agents.map((a) => a.name), true)}>
              Choose all
            </Button>
            {query.trim() === "" ? null : (
              <Button size="sm" variant="ghost" disabled={allShown} onClick={() => choose(shown.map((a) => a.name), true)}>
                Choose those shown
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setChosen(new Set())}>
              Choose none
            </Button>
          </p>
          <Section id="bulk" title={`Change ${names.length === 1 ? names[0] : `${names.length} agents`}`}>
            {props.chat === null ? <p class="rpe-meta">A change here is for every chat; open a chat to make one for its character or for it alone.</p> : <LevelBar level={level} onLevel={setLevel} />}
            <div class="lre-inline rpe-wrap" data-bulk>
              <label class="lre-field">
                <span class="label">Connection</span>
                <select class="lre-input" value={held.connection} onChange={(e) => setHeld({ ...held, connection: (e.currentTarget as HTMLSelectElement).value })}>
                  <option value="leave">as it is</option>
                  <option value="set:default">your default connection</option>
                  {props.connections.map((c) => (
                    <option key={c.id} value={`set:${c.name}`}>
                      {c.name}
                      {c.model === undefined ? "" : ` · ${c.model}`}
                    </option>
                  ))}
                  <option value="back">{BACK_WORDS.connection}</option>
                </select>
              </label>
              <label class="lre-field">
                <span class="label">Model</span>
                <select class="lre-input" value={held.model} onChange={(e) => setHeld({ ...held, model: (e.currentTarget as HTMLSelectElement).value })}>
                  <option value="leave">as it is</option>
                  <option value="name">this one…</option>
                  <option value="none">{CONNECTION_OWN}</option>
                  <option value="back">{BACK_WORDS.model}</option>
                </select>
              </label>
              {held.model === "name" ? (
                <div class="lre-field">
                  <span class="label">Its id</span>
                  <ModelPicker
                    client={pickerClient}
                    connection={bulkConnection}
                    useDefaultWhenEmpty
                    value={model}
                    ariaLabel="Model id"
                    fallbackModels={fallbackModels}
                    onModelsLoaded={setLoadedModels}
                    onInput={(next) => setModel(next)}
                  />
                </div>
              ) : null}
              <label class="lre-field">
                <span class="label">Effort</span>
                <EffortSelect
                  value={held.effort}
                  valuePrefix="set:"
                  extraPrefixOptions={[{ value: "leave", label: "as it is" }]}
                  extraSuffixOptions={[
                    { value: "none", label: CONNECTION_OWN },
                    { value: "back", label: BACK_WORDS.effort },
                  ]}
                  supported={held.model === "name" ? effortsForModel(loadedModels, model) : effortsForModel(catalog.value?.models ?? [], inherited || "")}
                  onChange={(next) => setHeld({ ...held, effort: next })}
                />
              </label>
            </div>
            <div class="lre-inline rpe-wrap">
              <Button busy={busy === "set"} disabled={!anything || (busy !== null && busy !== "set")} onClick={() => press("set")}>
                {`Set for ${names.length === 1 ? names[0] : `${names.length} agents`}`}
              </Button>
              <Button variant="ghost" busy={busy === "back"} disabled={busy !== null && busy !== "back"} onClick={() => press("back")}>
                Back to what the profile and definition say
              </Button>
            </div>
          </Section>
        </div>
      )}
      {said === null ? null : (
        <Banner tone="info" icon="check" title="Done">
          <span class="lre-stack" data-said>
            <span>{said.lead}</span>
            {said.lines.map((line) => (
              <span key={line} data-changed-line>
                {line}
              </span>
            ))}
          </span>
        </Banner>
      )}
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Nothing was written">
          <span data-problem>{problem}</span>
        </Banner>
      )}
    </div>
  );
}
