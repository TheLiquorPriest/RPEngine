// The Agents page's routes (plan §4.4 "agents", §14 Agents): every definition in force for a chat, or for none (the shipped and global levels as a
// new chat takes them), as RPH's own list gives it, with what each runs on among the user's connections (its connection, its model, its effort), its
// tools, what it reads and what it is given; and for one agent the fixed list its requests carry, as declared, beside every tool the registry holds,
// so a tool nobody registers is plain. Its stack is the Files page's `files-stack`; its edits are the tree's own file routes. Every route is a
// page's: it answers only for the user this RPE belongs to.

import type { DeclaredTools, DefinitionRun, DefinitionSkill, LayerLevel, ListedDefinition, RegisteredTool, RunSource, Scope } from "rp-harness/contract";
import { type Exactly, type Holds, type Infer, route, shape } from "../app";
import { effort, layerLevel } from "../app/live";

const T = shape.text();
const N = shape.number();
const opt = shape.optional;
const nullable = shape.nullable;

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

const runSource = shape.named(
  "RunSource",
  "Where one of what an agent runs on comes from: its own setting (`agents.<definition>.connection`, `.model` or `.effort`, at the nearest level that sets it); the profile in force, by the row of its table that named it (`profiles.<profile>.<selector>`, the selector a definition's name, `lane:<lane>`, `tier:<tier>` or `*`); its connection's effort setting (`connections.<connection>.effort`, effort only); its definition's header; the user's default connection (connection only); the connection's own model or effort; or the provider's own (effort only).",
  shape.union(
    shape.object({ by: shape.literal("setting") }),
    shape.object({ by: shape.literal("profile"), profile: T, selector: T }),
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
  "What a definition runs on, resolved among the user's connections for the chat it is listed for, each of the three field by field: the connection (its own setting, else the profile in force's nearest row that names one, else its header's `model:`, else his default), the model on it (its own setting, else the profile's, else the connection's own), and the effort it thinks at (its own setting, else the profile's, else the setting for its connection, else its definition's, else its connection's own); the level its model is really sent for that effort (the nearest it has where it has none so high; null where its provider's own default stands or no connection resolves); the limits it is held to (its header's, each one the settings set standing over it; absent where none holds); where each of the three comes from; and the profile in force for the chat (null where none is named, or the name is no profile).",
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
  "A definition in force for a chat, as RPH lists it: its file and level, the farther files it replaces, whether it is switched off, its profile, effort and limits as its header says them, how its tools are offered, its fixed tools, the instruction files it reads, what it is given at a run's start and what it is given for each purpose a start may name, the definition its reply goes to a writer through, and what it runs on.",
  shape.object({
    name: T,
    description: T,
    path: T,
    level: layerLevel,
    replaces: shape.list(shape.object({ level: layerLevel, path: T })),
    off: shape.yesNo(),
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
    runsOn,
  }),
);
type AgentMirrored = Holds<Exactly<Infer<typeof agentShown>, ListedDefinition>>;

const agentsReply = shape.named("AgentsReply", "Every definition in force for a chat, or for none: the shipped and global levels as a new chat takes them.", shape.object({ chat: nullable(T), agents: shape.list(agentShown) }));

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

const skillMode = shape.named("SkillMode", "How a skill stands before an agent: not shown and not loaded (`off`), in its list of skills (`listed`), its whole text in the agent's opening (`always`), or loaded by name or put before it by a rule (`when`).", shape.oneOf("off", "listed", "always", "when"));

const skillCell = shape.named(
  "DefinitionSkill",
  "How one skill stands before one definition's agents, as a run reads it: its mode; what says so, the first that names it (the setting `agents.<definition>.skills`'s entry for it at a level, the definition's `skills:` entry for it, the setting's `*`, the header's `*`; else the default, `listed`), with the entry (the skill's name or `*`) and the file that decides it; and the rules in force for the definition that put the skill before it when they fire.",
  shape.object({
    definition: T,
    skill: T,
    mode: skillMode,
    from: shape.union(
      shape.object({ by: shape.literal("setting"), entry: T, level: layerLevel, path: T }),
      shape.object({ by: shape.literal("header"), entry: T, level: layerLevel, path: T }),
      shape.object({ by: shape.literal("default") }),
    ),
    rules: shape.list(shape.object({ name: T, path: T, level: layerLevel, trigger: shape.oneOf("always", "pattern", "question", "moment", "command", "interval") })),
  }),
);
type SkillMirrored = Holds<Exactly<Infer<typeof skillCell>, DefinitionSkill>>;

const skillsReply = shape.named(
  "AgentSkillsReply",
  "How each skill in force stands before each definition's agents in a chat (or for none: the shipped and global levels a new chat takes), for the Agents page's grid: each skill with its description, the level of its file, and its whole text's size in tokens at the chat's characters to a token (what `always` adds to every call of an agent); each definition with whether it can load skills (it holds `skill_load` or `tool_use`); and a cell for each definition and skill, as RPH reads it.",
  shape.object({
    chat: nullable(T),
    skills: shape.list(shape.object({ name: T, description: T, level: layerLevel, tokens: N })),
    definitions: shape.list(shape.object({ name: T, loads: shape.yesNo() })),
    cells: shape.list(skillCell),
  }),
);

export type Mirrors = [SourceMirrored, RunMirrored, AgentMirrored, RegisteredMirrored, SkillMirrored];

/** A skill's file as it stands at a scope: its description, the level that holds it, and its whole text's size in tokens. */
export interface SkillSize {
  description: string;
  level: LayerLevel;
  tokens: number;
}

/** What the routes take from the harness and the application: RPH's definitions, and the scope it asks a chat's in (a chat of none being the user's shipped and global levels). */
export interface AgentsRoutesDeps {
  definitions: { list(scope: Scope): Promise<ListedDefinition[]>; declared(scope: Scope, agent: string): Promise<DeclaredTools>; tools(scope: Scope): Promise<RegisteredTool[]>; skills(scope: Scope): Promise<DefinitionSkill[]> };
  scope(user: string, chat: string | null): Scope;
  /** Each named skill's file as it stands for a chat (or for none), by name; one that no level holds is left out. */
  skillSizes(user: string, chat: string | null, names: readonly string[]): Promise<ReadonlyMap<string, SkillSize>>;
}

/** The tools a definition loads skills with: `skill_load`, or `tool_use`, which reaches every family. */
const LOADS = ["skill_load", "tool_use"];

const chatQuery = opt(shape.text({ blank: false }), "The chat whose stack of definitions is read; left out, the shipped level and the user's own.");

/** What an agent's requests carry as its fixed list for a chat, and every tool the registry holds there. */
export type AgentTools = Infer<typeof toolsReply>;

/** What the routes read, as functions: for the parts of RPE that read the definitions as the Agents page does (the Assistant's tools). A chat of none is the shipped and global levels a new chat takes. */
export interface AgentsReads {
  /** Every definition in force for a chat, as RPH lists it, with what each runs on. */
  list(user: string, chat: string | null): Promise<ListedDefinition[]>;
  /** The fixed list of tools an agent's requests carry in a chat, as declared and counted in tokens, and every tool the registry holds there. */
  tools(user: string, chat: string | null, agent: string): Promise<AgentTools>;
}

export function agentsReads(deps: AgentsRoutesDeps): AgentsReads {
  return {
    list: (user, chat) => deps.definitions.list(deps.scope(user, chat)),
    async tools(user, chat, agent) {
      const at = deps.scope(user, chat);
      const [declared, registered] = await Promise.all([deps.definitions.declared(at, agent), deps.definitions.tools(at)]);
      return { agent, declared: declared.tools.map((t) => ({ name: t.name, description: t.description })), tokens: declared.tokens, most: declared.most, registered };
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
      does: "Every definition in force for a chat, or for none: its file, level, what it replaces, whether it is off, its effort and limits as its header says them, its tools, what it reads and is given, and what it runs on (its connection, its model, its effort and its limits, the settings for it standing over its header) as RPH resolves them.",
      query: { chat: chatQuery },
      reply: agentsReply,
      handle: async ({ user, query }) => ({ chat: query.chat ?? null, agents: await reads.list(user, query.chat ?? null) }),
    }),
    route({
      method: "GET",
      path: "/api/v1/agents/:agent/tools",
      access: "page",
      group: "agents",
      does: "The fixed list of tools an agent's requests carry in a chat, as declared and counted in tokens, and every tool the registry holds there, so one a definition lists and nobody registers can be told.",
      query: { chat: chatQuery },
      reply: toolsReply,
      handle: ({ user, params, query }) => reads.tools(user, query.chat ?? null, params.agent),
    }),
    route({
      method: "GET",
      path: "/api/v1/agents/skills",
      access: "page",
      group: "agents",
      does: "How each skill in force stands before each definition's agents in a chat, for the Agents page's grid: the mode in force and what says so (a setting at a level, the definition's header, or the default), the rules that put it before an agent, each skill's description, level and size in tokens, and whether each definition can load skills.",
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
  ];
}
