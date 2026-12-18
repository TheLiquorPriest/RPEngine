// The Agents page's routes (plan §4.4 "agents", §14 Agents; `4.01-definitions.md` §6, §9;
// `4.01-tasks.md` §4.64 (a), (b), (e), (f), §5.5):
// - Every definition in force for a chat (or none), resolved for an optional scenario (`RunAs`:
//   `as`, `for`, `playingUser`, `session`), with what each runs on and whether this is before the
//   first turn after an update.
// - Per-agent scenario-aware six-part detail inspector: files (`"from {level}"`), declared
//   scenarios, shadowed general keys (`"Does not reach: {scenarios}."`), tool/right disagreements
//   (`"Held, and its right is closed"` / `"Its right is open, and it is off"`), runs that fell to
//   general keys (`DefinitionsApi.generalRuns`), user own words (`<agent>.md`), and shipped/replaced
//   markdown parts.
// - Single-key YAML write (`PUT /api/v1/agents/:agent/key`) via `OwnFiles.writeYamlKeys` (leaves
//   untouched lines and comments byte-for-byte intact and keeps versions; never saves a whole-file
//   copy).
// - Single-part markdown write (`PUT /api/v1/agents/:agent/part`) for `<agent>.md` (`own`) or
//   shipped part replacements (`identity`, `system-prompt`, named part).
// - Copy as a new agent folder (`POST /api/v1/agents/:agent/copy`).
// - Skills view one-press lay-before-cast (`POST /api/v1/agents/skills/lay`): writes `always` into
//   `_tier.cast`, `director`, `co-writer`, `narrator`, and `editor`, and `listed` into `_all`, and
//   nothing else.

import type { AgentWay, DeclaredTools, DefinitionRun, DefinitionSkill, GeneralRunView, Handed, HostTool, ListedDefinition, RegisteredTool, RunAs, RunSource, WorkflowView } from "../shared/host-contracts";
import type { JsonValue, LayerLevel, Scope, UserScope } from "rp-harness/contracts";
import { movesOf } from "rp-harness/helpers";
import { parseWhole } from "../tree/split";
import { type Exactly, type Holds, type Infer, route, RouteError, shape } from "../app";
import { readText } from "../app/disk";
import { effort, layerLevel } from "../app/live";
import { splitFile, type YamlValue } from "../shared/definition-file";
import { toolMark } from "../shared/tool-mark";
import type { OwnFiles } from "../tree/own-files";
import { stackPartKind } from "../tree/shapes";
import { locate, treeLayers, viewPath } from "../tree/view";
import { AGENT_WAYS, AGENT_YAML_FILES, findToolRightDisagreements, inspectAgentFolder, laySkillBeforeCast, normalizeYamlFile, parseAgentKeyPath, resolveAgentPartFile } from "./inspect";

const T = shape.text();
const N = shape.number();
const opt = shape.optional;
const nullable = shape.nullable;

const agentWay = shape.named("AgentWay", "How an agent is run: session, helper, fork, job, job-helper, reader, or talk.", shape.oneOf(...AGENT_WAYS));
const toolsAs = shape.named("ToolsAs", "How a definition's tools are offered to its model: as the connection does best (`auto`), as native tool calls, or as text.", shape.oneOf("auto", "native", "text"));

const definitionLimits = shape.named(
  "DefinitionLimitsView",
  "An agent's limits as a definition's header and the settings write them: `time` and `callTime` in seconds. Each absent is no limit of its own.",
  shape.object({
    calls: opt(N),
    tokensIn: opt(N),
    tokensOut: opt(N),
    time: opt(N),
    callTokensIn: opt(N),
    callTokensOut: opt(N),
    callTime: opt(N),
    toolRounds: opt(N),
    toolsPerAnswer: opt(N),
    toolsAtOnce: opt(N),
    messages: opt(N),
  }),
);

const definitionKeySource = shape.named(
  "DefinitionKeySource",
  "Where a key of an agent's definition is set: its key, file, level, line, value, and any whole file that holds it back.",
  shape.object({ key: T, path: T, level: layerLevel, line: opt(N), value: opt(shape.json()), heldBy: opt(T) }),
);
const definitionPartView = shape.named(
  "DefinitionPartView",
  "One part of an agent's prompt as its stack holds it: its part name, file, level, SHA-256, and any whole file that holds it back.",
  shape.object({ part: T, path: T, level: layerLevel, hash: T, heldBy: opt(T) }),
);

const runSource = shape.named(
  "RunSource",
  "Where one of what an agent runs on comes from: a connection given outright; a key of the agent's files; a profile; its connection's effort setting; its own setting or definition header; the user's default connection; the connection's own model or effort; or the provider's own.",
  shape.union(
    shape.object({ by: shape.literal("given") }),
    shape.object({ by: shape.literal("key"), source: definitionKeySource, ours: shape.yesNo() }),
    shape.object({ by: shape.literal("setting") }),
    shape.object({ by: shape.literal("profile"), profile: T, selector: T, section: opt(T), path: opt(T), line: opt(N) }),
    shape.object({ by: shape.literal("connection-setting") }),
    shape.object({ by: shape.literal("definition") }),
    shape.object({ by: shape.literal("default") }),
    shape.object({ by: shape.literal("connection") }),
    shape.object({ by: shape.literal("provider") }),
  ),
);
type SourceMirrored = Holds<Exactly<Infer<typeof runSource>, RunSource>>;

const runsOn = shape.named(
  "DefinitionRun",
  "What a definition runs on, resolved among the user's connections for the chat it is listed for, each of the three field by field: the connection (its own setting, else the profile in force's nearest row that names one, else its header's `model:`, else his default), the model on it (its own setting, else the profile's, else the connection's own), and the effort it thinks at (its own setting, else the profile's, else the setting for its connection, else its definition's, else its connection's own); the level its model is really sent for that effort (where it differs from the one set: the nearest level its model takes, up or down, or off where its model does not think; null where its provider's own default stands or no connection resolves); the limits it is held to (its header's, each one the settings set standing over it; absent where none holds); where each of the three comes from; and the profile in force for the chat (null where none is named, or the name is no profile).",
  shape.object({
    connection: nullable(shape.object({ id: T, name: T })),
    model: nullable(T),
    effort: nullable(effort),
    sent: nullable(effort),
    limits: opt(definitionLimits),
    from: shape.object({ connection: runSource, model: runSource, effort: runSource }),
    profile: nullable(T),
  }),
);
type RunMirrored = Holds<Exactly<Infer<typeof runsOn>, DefinitionRun>>;

const agentShown = shape.named(
  "AgentShown",
  "A definition in force for a chat, as RPH lists it: its file and level, the farther files it replaces, whether it is switched off, its profile, effort and limits as its header says them, how its tools are offered, its fixed tools and the families its search does not reach, the instruction files it reads, what it is given at a run's start and what it is given for each purpose a start may name, the definition its reply goes to a writer through, its tier and lane as its header names them, whether its agents are standing sessions of the chat and whom they may speak to, and what it runs on.",
  shape.object({
    name: T,
    description: T,
    path: T,
    level: layerLevel,
    replaces: shape.list(shape.object({ level: layerLevel, path: T })),
    off: shape.yesNo(),
    parts: opt(shape.list(definitionPartView)),
    sources: opt(shape.list(definitionKeySource)),
    model: opt(T),
    effort: opt(effort),
    limits: opt(definitionLimits),
    toolsAs: opt(toolsAs),
    tools: shape.list(T),
    reads: shape.list(T),
    given: shape.list(T),
    purposes: opt(shape.record(shape.list(T))),
    starts: opt(shape.list(T)),
    writer: opt(T),
    tier: opt(T),
    lane: opt(T),
    standing: opt(shape.literal(true), "Its header's standing: its agents are standing sessions of the chat, keyed by what they play."),
    speaks: opt(shape.list(T), "Its header's speaks: the sessions and windows its agents may speak to; absent, every session and every window it is a member of."),
    outOfReach: shape.list(T),
    runsOn,
  }),
);
type AgentMirrored = Holds<Exactly<Infer<typeof agentShown>, ListedDefinition>>;

const agentsReply = shape.named(
  "AgentsReply",
  "Every definition in force for a chat, or for none: the shipped and global levels as a new chat takes them, and whether this is before the first turn after an update.",
  shape.object({ chat: nullable(T), agents: shape.list(agentShown), beforeFirstTurnAfterUpdate: opt(shape.yesNo()) }),
);

const registeredTool = shape.named(
  "RegisteredTool",
  "A tool the registry holds for a chat: its name, its family, and whose it is: RPH's own, the host's, or his own from a manifest.",
  shape.object({ name: T, family: T, from: shape.oneOf("rph", "host", "owner") }),
);
type RegisteredMirrored = Holds<Exactly<Infer<typeof registeredTool>, RegisteredTool>>;

const toolsReply = shape.named(
  "AgentToolsReply",
  "What an agent's requests carry as its fixed list for a chat, as declared (each tool's name and description), the whole's size in tokens against the most the user allows (`tools.fixedTokens`; a list over it is marked, nothing is refused), and every tool the registry holds.",
  shape.object({
    agent: T,
    declared: shape.list(shape.object({ name: T, description: T })),
    tokens: N,
    most: N,
    registered: shape.list(registeredTool),
  }),
);

const skillMode = shape.named(
  "SkillMode",
  "How a skill stands before an agent: not shown and not loaded (`off`), in its list of skills (`listed`), a few lines of it in every call and its whole text on load (`brief`), its whole text in the agent's opening (`always`), or loaded by name or put before it by a rule (`when`).",
  shape.oneOf("off", "listed", "always", "when", "brief"),
);

const skillCell = shape.named(
  "DefinitionSkill",
  "How one skill stands before one definition's agents, as a run reads it: its mode; what says so, the first that names it (the setting `agents.<definition>.skills`'s entry for it at a level, the definition's `skills:` entry for it, the setting's `*`, the header's `*`; else the default, `listed`), with the entry (the skill's name or `*`) and the file that decides it; the rules in force for the definition that put the skill before it when they fire; and, for a definition that holds `workflow`, the phases of workflows in force that give it whole.",
  shape.object({
    definition: T,
    skill: T,
    mode: skillMode,
    from: shape.union(
      shape.object({ by: shape.literal("setting"), entry: T, level: layerLevel, path: T, line: opt(N) }),
      shape.object({ by: shape.literal("header"), entry: T, level: layerLevel, path: T, line: opt(N) }),
      shape.object({ by: shape.literal("default") }),
    ),
    rules: shape.list(shape.object({ name: T, path: T, level: layerLevel, trigger: shape.oneOf("always", "pattern", "question", "moment", "command", "interval") })),
    phases: shape.list(shape.object({ workflow: T, phase: T, path: T, level: layerLevel })),
  }),
);
type SkillMirrored = Holds<Exactly<Infer<typeof skillCell>, DefinitionSkill>>;

const skillsReply = shape.named(
  "AgentSkillsReply",
  "How each skill in force stands before each definition's agents in a chat (or for none: the shipped and global levels a new chat takes), for the Agents page's grid: each skill with its description, the level of its file, its whole text's size in tokens at the chat's characters to a token (what `always` adds to every call of an agent), and its brief's size where it has a `brief:` (what `brief` adds to every call); each definition with whether it can load skills (it holds `skill_load` or `tool_use`); and a cell for each definition and skill, as RPH reads it.",
  shape.object({
    chat: nullable(T),
    skills: shape.list(shape.object({ name: T, description: T, level: layerLevel, tokens: N, briefTokens: opt(N) })),
    definitions: shape.list(shape.object({ name: T, loads: shape.yesNo() })),
    cells: shape.list(skillCell),
  }),
);

const workflowView = shape.named(
  "WorkflowView",
  "A workflow in force for a chat (its file `<name>.md` in a level's workflows folder, the nearest of its name): its name, file and level, the farther files it replaces, when it fits (listed in the index; absent, never listed), the situations that hand it to the briefing whole, its phases in order (each a name, one line, and the skills it gives whole), and every field of its header as written, a host's own among them.",
  shape.object({
    name: T,
    path: T,
    level: layerLevel,
    replaces: shape.list(shape.object({ level: layerLevel, path: T })),
    when: opt(T),
    situations: opt(shape.list(T)),
    phases: shape.list(shape.object({ name: T, line: T, skills: opt(shape.list(T)) })),
    header: shape.record(shape.json()),
  }),
);
type WorkflowMirrored = Holds<Exactly<Infer<typeof workflowView>, WorkflowView>>;

const workflowsReply = shape.named("AgentWorkflowsReply", "Every workflow in force for a chat, or for none: the shipped and global levels a new chat takes.", shape.object({ chat: nullable(T), workflows: shape.list(workflowView) }));

const handed = shape.named(
  "Handed",
  "What an agent is handed before it does anything, as a run starting now would hand it, counted as RPH counts a call at the chat's characters to a token: each part of its opening block in order (a part the briefing is handed for a situation listed with its situations and not counted), the block whole as a call's `openingTokens` counts it; each tool of its fixed list and the list whole as a call's `toolTokens` counts it, against the most the user allows (`tools.fixedTokens`); their sum; and for a lead whose session in the chat is open, what its kept block and list come to, which its runs send until Apply now or a new session.",
  shape.object({
    agent: T,
    opening: shape.object({
      parts: shape.list(
        shape.object({ kind: stackPartKind, part: T, path: T, level: layerLevel, where: shape.oneOf("opening", "briefing"), situations: opt(shape.list(T)), chars: N, tokens: N }),
      ),
      chars: N,
      tokens: N,
    }),
    tools: shape.object({ list: shape.list(shape.object({ name: T, family: T, chars: N, tokens: N })), chars: N, tokens: N, most: N }),
    total: N,
    kept: opt(shape.object({ opening: N, tools: N })),
  }),
);
type HandedMirrored = Holds<Exactly<Infer<typeof handed>, Handed>>;

const handedAllReply = shape.named(
  "AgentsHandedReply",
  "What every definition in force for a chat (or for none) is handed before it does anything, in tokens, for the Agents page's table: its opening block, its fixed list whole, what of the list is held against `most` (the user's `tools.fixedTokens`: the list less the tools that write the reply, `toolMark`), their sum, and for a lead whose session in the chat is open what its kept block and list come to. `most` is null where no definition is in force.",
  shape.object({
    chat: nullable(T),
    most: nullable(N),
    agents: shape.list(shape.object({ agent: T, opening: N, tools: N, held: N, total: N, kept: opt(shape.object({ opening: N, tools: N })) })),
  }),
);

const carryDiffView = shape.named(
  "CarryDiffView",
  "One difference recorded when the install carry compared what each agent ran on before and after carrying per-agent config settings into agent folders.",
  shape.object({
    id: N,
    chat: nullable(T),
    at: N,
    agent: T,
    scenario: T,
    key: T,
    before: shape.json(),
    now: shape.json(),
    seen: shape.yesNo(),
  }),
);
export type CarryDiffView = Infer<typeof carryDiffView>;

const carryReportReply = shape.named(
  "CarryReportReply",
  "Every difference the install carry's comparison recorded for the chat (and the shared global level), for the Agents page and the first message after an update.",
  shape.object({ chat: nullable(T), diffs: shape.list(carryDiffView) }),
);

const carryReportSeenBody = shape.named(
  "CarryReportSeenBody",
  "Marks the carry comparison report's differences as seen for the chat (or global when omitted).",
  shape.object({ chat: opt(nullable(T)) }),
);

const generalRunView = shape.named(
  "GeneralRunShown",
  "A run of an agent in a way or for a purpose its files have no section for: it ran on its general keys.",
  shape.object({
    agent: T,
    ways: shape.list(agentWay),
    purpose: opt(T),
    missingWays: shape.list(agentWay),
    missingPurpose: opt(T),
    at: N,
  }),
);

const generalRunsReply = shape.named(
  "AgentGeneralRunsReply",
  "Every run that fell back to general keys in this chat or globally.",
  shape.object({ chat: nullable(T), runs: shape.list(generalRunView) }),
);

const agentDetailReply = shape.named(
  "AgentDetailReply",
  "Scenario-aware six-part inspector for one agent: its resolved definition, all files in its chain, declared scenarios, general keys shadowed by a scenario section, tool/right disagreements, runs that fell to general keys, user own words, and shipped/replaced markdown parts.",
  shape.object({
    chat: nullable(T),
    agent: agentShown,
    scenario: shape.object({ as: opt(agentWay), for: opt(T), playingUser: opt(shape.yesNo()), session: opt(T) }),
    scenarios: shape.list(shape.object({ id: T, label: T, as: opt(agentWay), for: opt(T), playingUser: opt(shape.yesNo()), session: opt(T) })),
    files: shape.list(shape.object({ name: T, folder: T, path: T, level: layerLevel, kind: shape.oneOf("yaml", "markdown", "whole"), shared: shape.yesNo() })),
    shadowed: shape.list(shape.object({ file: shape.oneOf(...AGENT_YAML_FILES), key: T, scenarios: shape.list(T) })),
    disagreements: shape.list(shape.object({ tool: T, right: T, kind: shape.oneOf("held-closed", "open-off"), message: T })),
    generalRuns: shape.list(generalRunView),
    ownWords: shape.list(shape.object({ path: T, level: layerLevel, text: T })),
    shippedParts: shape.list(shape.object({ name: T, path: T, level: layerLevel, replaced: shape.yesNo() })),
  }),
);
export type AgentDetail = Infer<typeof agentDetailReply>;

const agentKeyWriteBody = shape.named(
  "AgentKeyWriteBody",
  "Writes or removes one key in one YAML file of an agent's folder at a user level, leaving every other line and comment byte-for-byte intact.",
  shape.object({
    chat: opt(nullable(shape.text({ blank: false }))),
    level: shape.oneOf("global", "character", "chat"),
    file: shape.oneOf(...AGENT_YAML_FILES),
    key: shape.text({ blank: false }),
    section: opt(shape.text({ blank: false })),
    value: opt(shape.json()),
    remove: opt(shape.yesNo()),
    none: opt(shape.yesNo()),
  }),
);

const agentKeyWrittenReply = shape.named(
  "AgentKeyWrittenReply",
  "Result of writing or removing one YAML key in an agent's folder, with any scenario sections that shadow a general key.",
  shape.object({
    agent: T,
    file: shape.oneOf(...AGENT_YAML_FILES),
    key: T,
    section: nullable(T),
    path: T,
    level: layerLevel,
    changed: shape.yesNo(),
    shadowedBy: shape.list(T),
  }),
);

const agentPartWriteBody = shape.named(
  "AgentPartWriteBody",
  "Writes or removes one markdown part of an agent's folder (`own` for `<agent>.md`, or `identity`, `system-prompt`, or a named part). Empty text removes the user's part at that level.",
  shape.object({
    chat: opt(nullable(shape.text({ blank: false }))),
    level: shape.oneOf("global", "character", "chat"),
    part: shape.text({ blank: false }),
    text: T,
  }),
);

const agentPartWrittenReply = shape.named(
  "AgentPartWrittenReply",
  "Result of writing or removing one markdown part of an agent's folder.",
  shape.object({ agent: T, part: T, path: T, level: layerLevel, removed: shape.yesNo() }),
);

const agentCopyBody = shape.named(
  "AgentCopyBody",
  "Copies an agent as a new agent folder at the global level (`@global/.agents/<name>/`), never as a whole-file `.md` copy.",
  shape.object({
    chat: opt(nullable(shape.text({ blank: false }))),
    name: shape.text({ blank: false }),
  }),
);

const agentCopiedReply = shape.named(
  "AgentCopiedReply",
  "Result of copying an agent as a new folder at the global level.",
  shape.object({ agent: T, name: T, folder: T, files: shape.list(T) }),
);

const skillLayBody = shape.named(
  "SkillLayBody",
  "Lays a skill before everyone who plays, leads, settles, tells or reads people (`always` in `_tier.cast`, `director`, `co-writer`, `narrator`, `editor`, and `listed` in `_all`, at `level`).",
  shape.object({
    chat: opt(nullable(shape.text({ blank: false }))),
    level: shape.oneOf("global", "character", "chat"),
    skill: shape.text({ blank: false }),
  }),
);

const skillLayReply = shape.named(
  "SkillLayReply",
  "Files written by laying a skill before the cast.",
  shape.object({ skill: T, level: layerLevel, files: shape.list(T) }),
);

export type Mirrors = [SourceMirrored, RunMirrored, AgentMirrored, RegisteredMirrored, SkillMirrored, WorkflowMirrored, HandedMirrored];

/** A skill's file as it stands at a scope: its description, the level that holds it, its whole text's size in tokens, and its brief's where it has one. */
export interface SkillSize {
  description: string;
  level: LayerLevel;
  tokens: number;
  briefTokens?: number;
}

/** What the routes take from the harness and the application: RPH's definitions, and the scope it asks a chat's in (a chat of none being the user's shipped and global levels). */
export interface AgentsRoutesDeps {
  definitions: {
    list(scope: Scope, run?: RunAs): Promise<ListedDefinition[]>;
    declared(scope: Scope, agent: string, run?: RunAs): Promise<DeclaredTools>;
    tools(scope: Scope): Promise<RegisteredTool[]>;
    skills(scope: Scope): Promise<DefinitionSkill[]>;
    workflows(scope: Scope): Promise<WorkflowView[]>;
    handed(scope: Scope, agent: string, run?: RunAs): Promise<Handed>;
    handedAll?(scope: Scope): Promise<Handed[]>;
    generalRuns?(scope: Scope | UserScope): Promise<GeneralRunView[]>;
  };
  scope(user: string, chat: string | null): Scope;
  /** Each named skill's file as it stands for a chat (or for none), by name; one that no level holds is left out. */
  skillSizes(user: string, chat: string | null, names: readonly string[]): Promise<ReadonlyMap<string, SkillSize>>;
  /** Persisted carry comparison differences for the chat (and global), newest first. */
  carryReport?(user: string, chat: string | null): Promise<{ id: number; chat: string | null; at: number; agent: string; scenario: string; key: string; before: JsonValue; now: JsonValue; seen: boolean }[]> | { id: number; chat: string | null; at: number; agent: string; scenario: string; key: string; before: JsonValue; now: JsonValue; seen: boolean }[];
  /** Marks carry comparison differences as seen for the chat (or global). */
  markCarryReportSeen?(user: string, chat: string | null): Promise<void>;
  /** Tree root folder (`app.paths.files`) and `OwnFiles` writer for inspecting and editing agent folders. */
  filesRoot?: string;
  own?(): OwnFiles;
  /** Host tools' declared rights and any restricted states for disagreement detection. */
  toolRights?(user: string, chat: string | null): Promise<ReadonlyMap<string, Pick<HostTool, "right" | "rightStates">>>;
  /** Whether the chat (or globally when null) is before its first turn after an update (`4.01-tasks.md` §4.64 (f)). */
  beforeFirstTurnAfterUpdate?(user: string, chat: string | null): Promise<boolean> | boolean;
}

/** The tools a definition loads skills with: `skill_load`, or `tool_use`, which reaches every family. */
const LOADS = ["skill_load", "tool_use"];

const chatQuery = opt(shape.text({ blank: false }), "The chat whose stack of definitions is read; left out, the shipped level and the user's own.");
const runQuery = {
  as: opt(agentWay, "A way the agent is run: session, helper, fork, job, job-helper, reader, or talk."),
  for: opt(shape.text({ blank: false }), "A purpose the agent is run for (table, take-in, referee, ...)."),
  playingUser: opt(shape.yesNo(), "Whether the agent plays the user's own character."),
  session: opt(shape.text({ blank: false }), "The session key."),
};

function runAsFrom(q: { as?: AgentWay; for?: string; playingUser?: boolean; session?: string }): RunAs | undefined {
  if (q.as === undefined && q.for === undefined && q.playingUser !== true && q.session === undefined) return undefined;
  return {
    ...(q.as !== undefined ? { ways: [q.as] } : {}),
    ...(q.for !== undefined ? { purpose: q.for } : {}),
    ...(q.playingUser === true ? { playsUser: true as const } : {}),
    ...(q.session !== undefined ? { session: q.session } : {}),
  };
}

function generalRunShown(r: GeneralRunView): Infer<typeof generalRunView> {
  return {
    agent: r.agent,
    ways: [...(r.run.ways ?? [])],
    ...(r.run.purpose !== undefined ? { purpose: r.run.purpose } : {}),
    missingWays: [...(r.missing.ways ?? [])],
    ...(r.missing.purpose !== undefined ? { missingPurpose: r.missing.purpose } : {}),
    at: r.at,
  };
}

/** What an agent's requests carry as its fixed list for a chat, and every tool the registry holds there. */
export type AgentTools = Infer<typeof toolsReply>;
export type AgentKeyWritten = Infer<typeof agentKeyWrittenReply>;
export type AgentPartWritten = Infer<typeof agentPartWrittenReply>;
export type AgentCopied = Infer<typeof agentCopiedReply>;
export type SkillLaid = Infer<typeof skillLayReply>;

/** What the routes read and write, as functions: for the parts of RPE that act on definitions as the Agents page does (the Assistant's tools). */
export interface AgentsReads {
  /** Every definition in force for a chat, as RPH lists it, with what each runs on, optionally resolved for a scenario `run`. */
  list(user: string, chat: string | null, run?: RunAs): Promise<ListedDefinition[]>;
  /** The fixed list of tools an agent's requests carry in a chat (for an optional scenario `run`), as declared and counted in tokens, and every tool the registry holds there. */
  tools(user: string, chat: string | null, agent: string, run?: RunAs): Promise<AgentTools>;
  /** Scenario-aware six-part detail inspector for one agent. */
  detail(user: string, chat: string | null, agent: string, run?: RunAs): Promise<AgentDetail>;
  /** Writes or removes one YAML key in one file of an agent's folder via `OwnFiles.writeYamlKeys`. */
  writeKey(user: string, ask: { chat: string | null; agent: string; level: LayerLevel; file: string; key: string; section?: string; value?: JsonValue; remove?: boolean; none?: boolean }): Promise<AgentKeyWritten>;
  /** Writes or removes one markdown part of an agent's folder (`own` -> `<agent>.md`, or `identity`, `system-prompt`, named part). */
  writePart(user: string, ask: { chat: string | null; agent: string; level: LayerLevel; part: string; text: string }): Promise<AgentPartWritten>;
  /** Runs that fell back to general keys for a chat or globally. */
  generalRuns(user: string, chat: string | null): Promise<Infer<typeof generalRunView>[]>;
  /** One-press lay-before-cast for a skill at a level. */
  laySkill(user: string, ask: { chat: string | null; level: LayerLevel; skill: string }): Promise<SkillLaid>;
  /** Copies an agent as a new folder at the global level. */
  copyAgent(user: string, ask: { chat: string | null; agent: string; name: string }): Promise<AgentCopied>;
}

export function agentsReads(deps: AgentsRoutesDeps): AgentsReads {
  const requireOwn = (): { own: OwnFiles; filesRoot: string } => {
    if (deps.own === undefined || deps.filesRoot === undefined) {
      throw new RouteError(501, "Writing agent folders is not wired here.");
    }
    return { own: deps.own(), filesRoot: deps.filesRoot };
  };

  return {
    list: (user, chat, run) => deps.definitions.list(deps.scope(user, chat), run),

    async tools(user, chat, agent, run) {
      const at = deps.scope(user, chat);
      const [declared, registered] = await Promise.all([deps.definitions.declared(at, agent, run), deps.definitions.tools(at)]);
      return { agent, declared: declared.tools.map((t) => ({ name: t.name, description: t.description })), tokens: declared.tokens, most: declared.most, registered };
    },

    async generalRuns(user, chat) {
      if (deps.definitions.generalRuns === undefined) return [];
      const scope = chat === null ? { user } : deps.scope(user, chat);
      return (await deps.definitions.generalRuns(scope)).map(generalRunShown);
    },

    async detail(user, chat, agentName, run) {
      const at = deps.scope(user, chat);
      const listed = await deps.definitions.list(at, run);
      const agent = listed.find((a) => a.name === agentName);
      if (agent === undefined) throw new RouteError(404, `No agent named ${agentName} is in force here.`);

      const [inspected, toolRights, runs] = await Promise.all([
        deps.own !== undefined && deps.filesRoot !== undefined
          ? inspectAgentFolder(deps.filesRoot, await deps.own().locationOf(user, chat), agent)
          : Promise.resolve({ files: [], scenarios: [{ id: "", label: "General" }], shadowed: [], ownWords: [], shippedParts: [] }),
        deps.toolRights !== undefined ? deps.toolRights(user, chat) : Promise.resolve(new Map<string, Pick<HostTool, "right" | "rightStates">>()),
        this.generalRuns(user, chat),
      ]);

      const disagreements = findToolRightDisagreements(agent, toolRights);
      return {
        chat,
        agent,
        scenario: {
          ...(run?.ways?.[0] !== undefined ? { as: run.ways[0] } : {}),
          ...(run?.purpose !== undefined ? { for: run.purpose } : {}),
          ...(run?.playsUser === true ? { playingUser: true } : {}),
          ...(run?.session !== undefined ? { session: run.session } : {}),
        },
        scenarios: inspected.scenarios,
        files: inspected.files,
        shadowed: inspected.shadowed,
        disagreements,
        generalRuns: runs.filter((r) => r.agent === agentName),
        ownWords: inspected.ownWords,
        shippedParts: inspected.shippedParts,
      };
    },

    async writeKey(user, ask) {
      if (ask.level === "shipped") {
        throw new RouteError(400, "The shipped level is read-only: choose global, character, or chat.");
      }
      const yamlFile = normalizeYamlFile(ask.file);
      if (yamlFile === null) {
        throw new RouteError(400, `"${ask.file}" is not one of the six agent YAML files (${AGENT_YAML_FILES.join(", ")}).`);
      }
      const needsChat = ask.level === "chat" || ask.level === "character";
      if (needsChat && ask.chat === null) {
        throw new RouteError(400, `Name a chat to write at the ${ask.level} level.`);
      }
      const { own, filesRoot } = requireOwn();
      const keyPath = parseAgentKeyPath(yamlFile, ask.key, ask.section);
      const loc = await own.locationFor(user, needsChat ? ask.chat : null);
      const layer = treeLayers().find((l) => l.level === ask.level);
      const agentsFolder = layer?.folders.agents;
      if (agentsFolder === undefined) throw new RouteError(400, `The ${ask.level} level has no agents folder.`);

      const targetPath = viewPath(ask.level, [agentsFolder, ask.agent, `${yamlFile}.yml`]);
      const yamlValue: YamlValue | undefined =
        ask.remove === true
          ? undefined
          : ask.none === true
            ? null
            : ask.value === undefined || ask.value === null
              ? undefined
              : (ask.value as YamlValue);

      const res = await own.writeYamlKeys(user, loc, targetPath, ask.level, [{ path: keyPath, value: yamlValue }]);

      // If writing a general key (no section), report any scenarios that shadow this key.
      let shadowedBy: string[] = [];
      if (ask.section === undefined && !/^(?:as|for|playing|session)\./.test(ask.key.trim())) {
        const listed = await deps.definitions.list(deps.scope(user, ask.chat));
        const def = listed.find((a) => a.name === ask.agent);
        if (def !== undefined) {
          const inspected = await inspectAgentFolder(filesRoot, loc, def);
          const cleanKey = ask.key.trim();
          const hit = inspected.shadowed.find((s) => s.file === yamlFile && (s.key === cleanKey || s.key.replaceAll('"', "") === cleanKey.replaceAll('"', "")));
          if (hit !== undefined) shadowedBy = hit.scenarios;
        }
      }

      return {
        agent: ask.agent,
        file: yamlFile,
        key: ask.key,
        section: ask.section ?? null,
        path: res.path,
        level: ask.level,
        changed: res.changed,
        shadowedBy,
      };
    },

    async writePart(user, ask) {
      if (ask.level === "shipped") {
        throw new RouteError(400, "The shipped level is read-only: choose global, character, or chat.");
      }
      const needsChat = ask.level === "chat" || ask.level === "character";
      if (needsChat && ask.chat === null) {
        throw new RouteError(400, `Name a chat to write at the ${ask.level} level.`);
      }
      if (/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.test(ask.text)) {
        throw new RouteError(400, "A markdown part holds prose alone, never a whole-file definition header.");
      }
      const { own } = requireOwn();
      const { part, filename } = resolveAgentPartFile(ask.agent, ask.part);
      const loc = await own.locationFor(user, needsChat ? ask.chat : null);
      const layer = treeLayers().find((l) => l.level === ask.level);
      const agentsFolder = layer?.folders.agents;
      if (agentsFolder === undefined) throw new RouteError(400, `The ${ask.level} level has no agents folder.`);

      const targetPath = viewPath(ask.level, [agentsFolder, ask.agent, filename]);
      if (ask.text === "") {
        const lookup = await locate(loc, targetPath);
        if (lookup.ok && lookup.at.is === "file" && lookup.at.disk !== null) {
          await own.remove(user, loc, { ...lookup.at, disk: lookup.at.disk }, false);
        }
        return { agent: ask.agent, part, path: targetPath, level: ask.level, removed: true };
      }

      const writtenPath = await own.writeAsUser(user, loc, targetPath, ask.level, ask.text);
      return { agent: ask.agent, part, path: writtenPath, level: ask.level, removed: false };
    },

    async laySkill(user, ask) {
      const { own } = requireOwn();
      const files = await laySkillBeforeCast(own, user, ask.chat, ask.level, ask.skill);
      return { skill: ask.skill.trim(), level: ask.level, files };
    },

    async copyAgent(user, ask) {
      const newName = ask.name.trim();
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(newName)) {
        throw new RouteError(400, `Agent name "${newName}" must be lower-case letters, digits, hyphens, or underscores.`);
      }
      const at = deps.scope(user, ask.chat);
      const listed = await deps.definitions.list(at);
      if (listed.some((a) => a.name === newName)) {
        throw new RouteError(409, `An agent named ${newName} is in force already: choose another name.`);
      }
      const source = listed.find((a) => a.name === ask.agent);
      if (source === undefined) throw new RouteError(404, `No agent named ${ask.agent} is in force here.`);

      const { own, filesRoot } = requireOwn();
      const loc = await own.locationOf(user, ask.chat);
      const inspected = await inspectAgentFolder(filesRoot, loc, source);
      const globalAgents = treeLayers().find((l) => l.level === "global")?.folders.agents ?? ".agents";
      const folderPath = viewPath("global", [globalAgents, newName]);
      const written: string[] = [];

      // Collect nearest non-shared folder files for this agent.
      const nearestFolderFiles = new Map<string, string>();
      for (const f of inspected.files) {
        if (!f.shared && f.kind !== "whole") nearestFolderFiles.set(f.name, f.path);
      }

      if (nearestFolderFiles.size > 0) {
        for (const [fileName, srcPath] of nearestFolderFiles) {
          const lookup = await locate(loc, srcPath);
          if (!lookup.ok || lookup.at.disk === null) continue;
          const text = await readText(lookup.at.disk);
          if (text === null) continue;
          const targetFileName = fileName === `${source.name}.md` ? `${newName}.md` : fileName;
          const dest = viewPath("global", [globalAgents, newName, targetFileName]);
          await own.writeAsUser(user, loc, dest, "global", text);
          written.push(dest);
        }
      } else {
        // Source is a whole-file definition: copy it into a new folder (YAML files + system-prompt.md), never a whole-file `.md`.
        const lookup = await locate(loc, source.path);
        if (!lookup.ok || lookup.at.disk === null) throw new RouteError(404, `Source file ${source.path} could not be read.`);
        const raw = (await readText(lookup.at.disk)) ?? "";
        const parsed = parseWhole(source.path, source.level, source.name, raw, movesOf({})).definition;
        const agentEdits: { path: string[]; value: YamlValue }[] = [];
        if (parsed?.description) agentEdits.push({ path: ["description"], value: parsed.description });
        if (parsed?.tier) agentEdits.push({ path: ["tier"], value: parsed.tier });
        if (parsed?.lane) agentEdits.push({ path: ["lane"], value: parsed.lane });
        if (parsed?.standing) agentEdits.push({ path: ["standing"], value: true });
        if (parsed?.writer) agentEdits.push({ path: ["writer"], value: parsed.writer });
        if (agentEdits.length > 0) {
          const p = viewPath("global", [globalAgents, newName, "agent.yml"]);
          await own.writeYamlKeys(user, loc, p, "global", agentEdits);
          written.push(p);
        }
        const configEdits: { path: string[]; value: YamlValue }[] = [];
        if (parsed?.model) configEdits.push({ path: ["connection"], value: parsed.model });
        if (parsed?.effort) configEdits.push({ path: ["effort"], value: parsed.effort });
        if (parsed?.toolsAs) configEdits.push({ path: ["toolsAs"], value: parsed.toolsAs });
        if (configEdits.length > 0) {
          const p = viewPath("global", [globalAgents, newName, "config.yml"]);
          await own.writeYamlKeys(user, loc, p, "global", configEdits);
          written.push(p);
        }
        const toolEdits: { path: string[]; value: YamlValue }[] = [
          ...(parsed?.tools ?? []).map((t) => ({ path: ["tools", t], value: "held" as YamlValue })),
          ...(parsed?.outOfReach ?? []).map((f) => ({ path: ["families", f], value: "out" as YamlValue })),
        ];
        if (toolEdits.length > 0) {
          const p = viewPath("global", [globalAgents, newName, "tools.yml"]);
          await own.writeYamlKeys(user, loc, p, "global", toolEdits);
          written.push(p);
        }
        const ctxEdits: { path: string[]; value: YamlValue }[] = [
          ...(parsed?.reads ?? []).map((r) => ({ path: ["reads", r], value: "on" as YamlValue })),
          ...(parsed?.opening ?? []).map((o) => ({ path: ["opening", o], value: "on" as YamlValue })),
          ...(parsed?.given ?? []).map((g) => ({ path: ["given", g], value: "on" as YamlValue })),
        ];
        if (ctxEdits.length > 0) {
          const p = viewPath("global", [globalAgents, newName, "context.yml"]);
          await own.writeYamlKeys(user, loc, p, "global", ctxEdits);
          written.push(p);
        }
        const body = splitFile(raw).body;
        if (body.trim() !== "") {
          const p = viewPath("global", [globalAgents, newName, "system-prompt.md"]);
          await own.writeAsUser(user, loc, p, "global", body);
          written.push(p);
        }
      }

      return { agent: ask.agent, name: newName, folder: folderPath, files: written };
    },
  };
}

export function agentsRoutes(deps: AgentsRoutesDeps) {
  const reads = agentsReads(deps);
  return [
    route({
      method: "GET",
      path: "/api/v1/agents",
      access: "page",
      group: "agents",
      does: "Every definition in force for a chat, or for none, resolved for an optional scenario (`as`, `for`, `playingUser`, `session`): its file, level, what it replaces, whether it is off, its effort and limits, its tools, what it reads and is given, what it runs on, and whether this is before the first turn after an update.",
      query: { chat: chatQuery, ...runQuery },
      reply: agentsReply,
      handle: async ({ user, query }) => {
        const chat = query.chat ?? null;
        const before = await deps.beforeFirstTurnAfterUpdate?.(user, chat);
        return {
          chat,
          agents: await reads.list(user, chat, runAsFrom(query)),
          ...(before !== undefined ? { beforeFirstTurnAfterUpdate: before } : {}),
        };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/agents/:agent/detail",
      access: "page",
      group: "agents",
      does: "Scenario-aware six-part inspector for one agent: its files by name, resolved keys with file and level, declared scenarios, general keys shadowed by a scenario section, tool/right disagreements, runs that fell to general keys, user own words, and shipped/replaced parts.",
      query: { chat: chatQuery, ...runQuery },
      reply: agentDetailReply,
      handle: ({ user, params, query }) => reads.detail(user, query.chat ?? null, params.agent, runAsFrom(query)),
    }),
    route({
      method: "PUT",
      path: "/api/v1/agents/:agent/key",
      access: "page",
      group: "agents",
      does: "Writes or removes one key in one YAML file (`agent`, `config`, `tools`, `skills`, `permissions`, `context`) of an agent's folder at a user level, leaving every other line and comment byte-for-byte intact and keeping earlier versions.",
      body: agentKeyWriteBody,
      reply: agentKeyWrittenReply,
      handle: ({ user, params, body }) =>
        reads.writeKey(user, {
          chat: body.chat ?? null,
          agent: params.agent,
          level: body.level,
          file: body.file,
          key: body.key,
          section: body.section,
          value: body.value,
          remove: body.remove,
          none: body.none,
        }),
    }),
    route({
      method: "PUT",
      path: "/api/v1/agents/:agent/part",
      access: "page",
      group: "agents",
      does: "Writes or removes one markdown part of an agent's folder (`own` for `<agent>.md`, or `identity`, `system-prompt`, or a named part). Empty text removes the user's part at that level.",
      body: agentPartWriteBody,
      reply: agentPartWrittenReply,
      handle: ({ user, params, body }) =>
        reads.writePart(user, {
          chat: body.chat ?? null,
          agent: params.agent,
          level: body.level,
          part: body.part,
          text: body.text,
        }),
    }),
    route({
      method: "POST",
      path: "/api/v1/agents/:agent/copy",
      access: "page",
      group: "agents",
      does: "Copies an agent into a new agent folder at the global level (`@global/.agents/<name>/`), never as a whole-file `.md` copy.",
      body: agentCopyBody,
      reply: agentCopiedReply,
      handle: ({ user, params, body }) => reads.copyAgent(user, { chat: body.chat ?? null, agent: params.agent, name: body.name }),
    }),
    route({
      method: "GET",
      path: "/api/v1/agents/:agent/tools",
      access: "page",
      group: "agents",
      does: "The fixed list of tools an agent's requests carry in a chat (for an optional scenario), as declared and counted in tokens, and every tool the registry holds there, so one a definition lists and nobody registers can be told.",
      query: { chat: chatQuery, ...runQuery },
      reply: toolsReply,
      handle: ({ user, params, query }) => reads.tools(user, query.chat ?? null, params.agent, runAsFrom(query)),
    }),
    route({
      method: "GET",
      path: "/api/v1/agents/skills",
      access: "page",
      group: "agents",
      does: "How each skill in force stands before each definition's agents in a chat, for the Agents page's grid: the mode in force and what says so (a setting at a level, the definition's header, or the default), the rules that put it before an agent and the workflows' phases that give it whole, each skill's description, level, size in tokens and its brief's size, and whether each definition can load skills.",
      query: { chat: chatQuery },
      reply: skillsReply,
      handle: async ({ user, query }) => {
        const chat = query.chat ?? null;
        const at = deps.scope(user, chat);
        const [cells, listed] = await Promise.all([deps.definitions.skills(at), deps.definitions.list(at)]);
        const names = [...new Set(cells.map((c) => c.skill))].sort((a, b) => a.localeCompare(b));
        const sizes = await deps.skillSizes(user, chat, names);
        return {
          chat,
          skills: names.flatMap((name) => {
            const size = sizes.get(name);
            return size === undefined ? [] : [{ name, ...size }];
          }),
          definitions: [...new Set(cells.map((c) => c.definition))].map((name) => ({ name, loads: listed.find((d) => d.name === name)?.tools.some((t) => LOADS.includes(t)) ?? false })),
          cells,
        };
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/agents/skills/lay",
      access: "page",
      group: "agents",
      does: "Lays a skill before everyone who plays, leads, settles, tells or reads people: writes `always` into `_tier.cast/skills.yml` and the `skills.yml` of `director`, `co-writer`, `narrator`, and `editor`, and `listed` into `_all/skills.yml`, at the chosen level, and nothing else.",
      body: skillLayBody,
      reply: skillLayReply,
      handle: ({ user, body }) => reads.laySkill(user, { chat: body.chat ?? null, level: body.level, skill: body.skill }),
    }),
    route({
      method: "GET",
      path: "/api/v1/agents/general-runs",
      access: "page",
      group: "agents",
      does: "Every run whose agent's files had no section for its way or purpose and fell back to its general keys.",
      query: { chat: chatQuery },
      reply: generalRunsReply,
      handle: async ({ user, query }) => ({ chat: query.chat ?? null, runs: await reads.generalRuns(user, query.chat ?? null) }),
    }),
    route({
      method: "GET",
      path: "/api/v1/agents/workflows",
      access: "page",
      group: "agents",
      does: "Every workflow in force for a chat, or for none, by name: its file and level, what it replaces, when it fits, the situations that hand it to the briefing, its phases with the skills each gives, and its header as written.",
      query: { chat: chatQuery },
      reply: workflowsReply,
      handle: async ({ user, query }) => ({ chat: query.chat ?? null, workflows: (await deps.definitions.workflows(deps.scope(user, query.chat ?? null)))
        .map(({ name, path, level, replaces, when, situations, phases, header }) => ({ name, path, level, replaces, when, situations, phases, header })) }),
    }),
    route({
      method: "GET",
      path: "/api/v1/agents/handed",
      access: "page",
      group: "agents",
      does: "What every definition in force for a chat, or for none, is handed before it does anything, in tokens: its opening block, its fixed list against the most the user allows, their sum, and a lead's kept block and list where its session is open.",
      query: { chat: chatQuery },
      reply: handedAllReply,
      handle: async ({ user, query }) => {
        const chat = query.chat ?? null;
        const at = deps.scope(user, chat);
        let each: Handed[];
        if (deps.definitions.handedAll) {
          each = await deps.definitions.handedAll(at);
        } else {
          const memo = new Map<string, Promise<Handed>>();
          const listed = await deps.definitions.list(at);
          each = await Promise.all(listed.map((d) => {
            let pending = memo.get(d.name);
            if (!pending) memo.set(d.name, pending = deps.definitions.handed(at, d.name));
            return pending;
          }));
        }
        return {
          chat,
          most: each[0]?.tools.most ?? null,
          agents: each.map((h) => ({ agent: h.agent, opening: h.opening.tokens, tools: h.tools.tokens, held: toolMark(h.tools.list, h.tools.tokens).held, total: h.total, ...(h.kept !== undefined ? { kept: h.kept } : {}) })),
        };
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/agents/:agent/handed",
      access: "page",
      group: "agents",
      does: "What an agent is handed before it does anything in a chat (for an optional scenario), part by part: each part of its opening with its characters and tokens (those the briefing is handed for a situation listed with their situations, not counted), the block whole, each tool of its fixed list and the list whole against the most the user allows, their sum, and a lead's kept block and list where its session is open.",
      query: { chat: chatQuery, ...runQuery },
      reply: handed,
      handle: ({ user, params, query }) => deps.definitions.handed(deps.scope(user, query.chat ?? null), params.agent, runAsFrom(query)),
    }),
    route({
      method: "GET",
      path: "/api/v1/agents/carry-report",
      access: "page",
      group: "agents",
      does: "Differences recorded when the install carry compared what each agent ran on before and after carrying per-agent config settings into agent folders.",
      query: { chat: chatQuery },
      reply: carryReportReply,
      handle: async ({ user, query }) => ({ chat: query.chat ?? null, diffs: deps.carryReport ? await deps.carryReport(user, query.chat ?? null) : [] }),
    }),
    route({
      method: "POST",
      path: "/api/v1/agents/carry-report/seen",
      access: "page",
      group: "agents",
      does: "Marks the install carry comparison report as seen for a chat (or global when omitted).",
      body: carryReportSeenBody,
      reply: shape.object({ ok: shape.literal(true) }),
      handle: async ({ user, body }) => {
        if (deps.markCarryReportSeen) await deps.markCarryReportSeen(user, body.chat ?? null);
        return { ok: true as const };
      },
    }),
  ];
}
