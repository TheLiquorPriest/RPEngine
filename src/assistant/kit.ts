// The kit of the Assistant's tools (DESIGN-agents item 3): what the user's own agent, outside the story, does on his word that a page
// would do. Each tool is the very service the page's route calls, never a second implementation, run as the user's own act. The tools
// come in families, one file a family in `src/assistant/tools/`, and are offered to a talk alone (a thread of the Assistant: a chat's,
// or one of no chat kept at the user's level), where `tool_search` finds them; no run of a turn or a job is offered them.
//
// How to write a family (`tools/chats.ts` is the model):
//   - The file exports `family: AssistantFamily` ({ name, tools }), and nothing else is needed: `bun scripts/assistant/families.ts` (and
//     the build) lists every such file in `tools/list.ts`, so no two families share a file. The family's name is the tools' `family`,
//     what `tool_search` groups them by and what a definition's `out_of_reach:` names.
//   - Each tool is an `AssistantSpec`: its name, tier (`read` or `write`), its arguments' schemas with no description (`TEXT`, `WHOLE`,
//     `oneOf` from `src/iface/kit.ts`), the required ones, a worked example, and `run(args, call)`. With `at: "chat"` it takes `chat`
//     and is never run without one; with `at: "level"` it takes `level` and `chat`, and needs a chat at the character or chat level.
//     The kit adds those two arguments and resolves them (`call.chat`, `call.level`): the thread's chat is the default, and in a
//     thread of no chat a tool that needs one is answered by the kit, in words that say to name the chat. Code never refuses more.
//   - `run` calls the service the page's route calls: from the turn lane (`call.deps.turns()`), the app (`call.deps.app`), or a service
//     another area gives (`call.deps.services`, an entry the family adds to `AssistantServices` in `src/app/hooks.ts` by `declare
//     module`, and the area fills through its `fills.assistant`). Where the page's route holds the logic inline, move it into a
//     function both call.
//   - No word a model reads is in code. A tool's description and its arguments' words are in `guidance/.tools/<tool>.md`; the family's
//     guide is `guidance/.tools/<family>.md`; every line its answers say is in `guidance/.prompts/<family>-answers.md` (`call.reply()`
//     answers in those lines; data goes as `reply.data`). The kit's own lines (a chat to name, a fault, the `chat` and `level`
//     arguments' words) are in `guidance/.prompts/assistant-answers.md`.
//   - A tool that changes something ends its answer with `receipt(reply, { changed, changes })`: what it changed (refs, paths, keys)
//     and the ids of the store's changes an Undo takes, where the page has an Undo (`changes: []` where it has none). The Assistant
//     page shows the receipt and undoes those ids.
//   - Test it in `test/assistant/<family>.test.ts` on the turn bed (`test/turn/bed.ts`): `talkOffer` (`test/assistant/talk.ts`) gives what
//     the lane offers a talk of a chat and a talk of no chat, and calls a tool there by its name as RPH would; read its answer, its
//     receipt (`details.receipt`) and what it changed (`test/assistant/chats.test.ts`).

import type { AgentRef, HostTool, JsonObject, JsonSchema, JsonValue, LayerLevel, RunScope, ToolCtx, ToolResult, ToolTier } from "rp-harness/contract";
import type { App, AssistantServices } from "../app";
import { described, OBJECT, oneOf, Reply, TEXT } from "../iface/kit";
import { type GuidanceFiles, Lines, toolText, type ToolText } from "../iface/texts";
import type { Turns } from "../turn/lane";
import type { AssistantSettings } from "./settings";

/** How RPE names a talk's session (`talk-<uuid>`): a talk, and a job he started himself (`OwnJobs`), are offered the Assistant's families. */
export const TALK_SESSION = "talk-";

/** Whether a run's scope is a talk's: a thread of the Assistant. */
export function isTalk(scope: RunScope): boolean {
  return scope.session.startsWith(TALK_SESSION);
}

/**
 * The lane of the tools that destroy or stop (`AssistantSpec.asks`): Auto in a thread, where the agent asks him in words before it calls
 * one, and Confirm in a job he started himself, where nobody is at the page, so the call waits for his word on the job's page.
 */
export const ASSISTANT_LANE = "assistant";

/** The kit's own answers part: the words every family shares. */
export const KIT_PART = "assistant-answers";

/** The levels a tool acts at, farthest first, as the agents' files have them. */
export const LEVELS = ["shipped", "global", "character", "chat"] as const satisfies readonly LayerLevel[];

/** What every family's tools reach: the app, the turn lane as it is built, what other areas give, and a chat's name in Lumiverse. */
export interface AssistantDeps {
  app: App;
  /** The turn lane's parts (the store, the harness, the files, the runs, the lore…), read when a tool is called. */
  turns(): Turns;
  /** What the other areas give the families (`AssistantServices`); an entry no area fills is absent. */
  services: Readonly<Partial<AssistantServices>>;
  /** A chat's name in Lumiverse; null when it cannot be read. */
  chatName(chat: string): Promise<string | null>;
}

/** One call of an Assistant tool. */
export interface AssistantCall {
  desk?: import("../turn/desk-effects").DeskWrite;
  /** The thread's scope: a chat's, or the user's own (no `chat`). */
  scope: RunScope;
  /** The chat it works on: its `chat` argument, else the thread's; null where neither names one. */
  chat: string | null;
  /** For a tool `at` a level: its `level` argument, else the chat's level where a chat is known and the global one where none is; null for any other tool. */
  level: LayerLevel | null;
  agent: AgentRef;
  callId: string;
  signal: AbortSignal;
  tool: string;
  /** For a tool that declares `right`: the caller's resolved state of that right in `permissions.yml` (`ToolCtx.right`). */
  right?: string;
  /** True when called by a company agent (a turn or company job) rather than the user's Assistant desk. */
  company: boolean;
  /** The family's answers' lines. */
  lines: Lines;
  /** An answer in the family's lines. */
  reply(): Reply;
  deps: AssistantDeps;
  settings: AssistantSettings;
}

/** An Assistant tool as code holds it: everything but its words. */
export interface AssistantSpec {
  name: string;
  /** Tool-search family override where the tool sits in a different family than its file's answers part (e.g. `turn-reads`). */
  family?: string;
  tier: ToolTier;
  /** Where it acts: `chat` (it takes and needs a chat), `level` (it takes a level and a chat; a character's or a chat's level needs the chat); absent, neither. */
  at?: "chat" | "level";
  /** A tool that destroys or stops: on the Assistant's lane (`ASSISTANT_LANE`), so in a job of his its call waits for his word. */
  asks?: true;
  /** The right in `permissions.yml` that gates this tool (`HostTool.right`). */
  right?: string;
  /** Its answer is something it read (`HostTool.reading`). Defaults to true for read-tier tools. */
  reading?: boolean;
  /** The schema of the structured `data` every non-error answer carries (`HostTool.dataSchema`); defaults to `{ type: "object" }`. */
  dataSchema?: JsonSchema;
  /** Set explicitly on tools that only read, so a call interrupted by a restart replays automatically (`HostTool.replay`). */
  replay?: "safe";
  /** Its own arguments' schemas, with no description: each argument's words are in the tool's file. `chat` and `level` are the kit's. */
  properties: Record<string, JsonObject>;
  required: readonly string[];
  /** A worked call, for the operation reference and the tests. */
  example: JsonObject;
  /** Its own arguments, without `chat` and `level`. */
  run(args: JsonObject, call: AssistantCall, origin?: Pick<ToolCtx, "run" | "admission">): Promise<Reply>;
}

/** A family: what one file of `tools/` exports as `family`. */
export interface AssistantFamily {
  /** Its name: the tools' family, its guide `.tools/<name>.md` and its answers part `.prompts/<name>-answers.md`. */
  name: string;
  tools: readonly AssistantSpec[];
}

/** What a change a tool made names: what it changed, and the ids of the store's changes an Undo takes (none where the page has no Undo). */
export interface Receipt {
  changed: string[];
  changes: number[];
}

/** The answer of a tool that changed something, with its receipt: as data the model reads, and in the call's details for the page. */
export function receipt(reply: Reply, made: Receipt): Reply {
  const kept = { changed: [...made.changed], changes: [...made.changes] };
  reply.details = { ...reply.details, receipt: kept };
  return reply.data({ receipt: kept });
}

/** A family's answers part, by the family's name. */
export function answersPart(family: string): string {
  return `${family}-answers`;
}

/** A part's lines, or none where it is not in force. */
function linesOf(text: string | undefined, part: string): Lines {
  return text === undefined ? Lines.none() : Lines.parse(text, `.prompts/${part}.md`);
}

/** What one tool is made with besides its spec and file: the kit's lines, its family's, and what its calls reach. */
interface Making {
  family: string;
  kit: Lines;
  lines: Lines;
  deps: AssistantDeps;
  settings: AssistantSettings;
  company: boolean;
}

function isObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One tool as RPH holds it: its spec with its file's words, the kit's `chat` and `level` added where it acts at one, run in the call's thread. */
function assistantTool(spec: AssistantSpec, text: ToolText, made: Making): HostTool {
  const desk = (spec.family ?? made.family) === "gm_desk" && spec.tier === "write";
  const properties: Record<string, JsonObject> = { ...spec.properties, ...(spec.at !== undefined ? { chat: TEXT } : {}), ...(spec.at === "level" ? { level: oneOf(LEVELS) } : {}) };
  const kitWords = Object.fromEntries((["chat", "level"] as const).flatMap((arg) => (Object.hasOwn(properties, arg) ? [[arg, made.kit.line(`arg_${arg}`) ?? ""]] : [])));
  return {
    name: spec.name,
    family: spec.family ?? made.family,
    tier: spec.tier,
    ...(desk ? { admission: { actions: [spec.name], recovery: "receipt" as const } } : {}),
    ...(spec.reading ?? spec.tier === "read" ? { reading: true as const } : {}),
    ...(spec.asks === true ? { lane: ASSISTANT_LANE } : {}),
    ...(spec.right !== undefined ? { right: spec.right } : {}),
    description: text.description,
    parameters: described(properties, spec.required, { ...text, arguments: { ...kitWords, ...text.arguments } }),
    dataSchema: spec.dataSchema ?? OBJECT,
    ...(spec.replay !== undefined ? { replay: spec.replay } : {}),
    async run(args: JsonValue, ctx): Promise<ToolResult> {
      const given = isObject(args) ? desk ? structuredClone(args) : args : {};
      const { chat: named, level: asked, ...own } = given;
      const chat = spec.at !== undefined && typeof named === "string" && named.trim() !== "" ? named.trim() : (ctx.scope.chat ?? null);
      const level: LayerLevel | null = spec.at !== "level" ? null : (LEVELS as readonly JsonValue[]).includes(asked ?? null) ? (asked as LayerLevel) : chat !== null ? "chat" : "global";
      // A tool that needs a chat, in a thread of no chat that named none: said in the kit's words, nothing read or written.
      if (chat === null && (spec.at === "chat" || level === "character" || level === "chat")) return new Reply(made.kit).line("needs_chat", { tool: spec.name }).fail().result();
      const call: AssistantCall = { scope: ctx.scope, chat, level, agent: ctx.agent, callId: ctx.callId, signal: ctx.signal, tool: spec.name, ...(ctx.right !== undefined ? { right: ctx.right } : {}), company: made.company, lines: made.lines, reply: () => new Reply(made.lines), deps: made.deps, settings: made.settings };
      try {
        if (desk) {
          if (!chat || (named !== undefined && named !== chat)) return call.reply().line("unavailable").fail().result();
          const turns = made.deps.turns();
          if (turns.authority) {
            if (!turns.authority.desk) return call.reply().line("unavailable").fail().result();
            return await turns.authority.desk(ctx, spec.name, given, async execution => {
              call.desk = turns.talks.desk.call(ctx, spec.name, chat, given, execution);
              const result = (await spec.run(own, call, { run: ctx.run, admission: ctx.admission })).result();
              return execution.receipt ? { ...result, receipts: [execution.receipt] } : result;
            });
          }
          call.desk = turns.talks.desk.call(ctx, spec.name, chat, given);
        }
        return (await spec.run(spec.at === undefined ? given : own, call, { run: ctx.run, admission: ctx.admission })).result();
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        if (desk) return call.reply().line("unavailable").fail().result();
        made.deps.app.log.error("An Assistant tool failed in RPE's own code.", { tool: spec.name, error: error instanceof Error ? error.message : String(error) });
        const reply = new Reply(made.kit).line("fault", { tool: spec.name }).fail();
        reply.details = { fault: { tool: spec.name, error: error instanceof Error ? error.message : String(error) } };
        return reply.result();
      }
    },
  };
}

/** Every family's tools, each with its words from its file in force at the thread's levels; one whose file is switched off is not offered. */
export async function familyTools(
  families: readonly AssistantFamily[],
  deps: AssistantDeps,
  files: GuidanceFiles,
  settings: AssistantSettings,
  options?: { company?: boolean; onlyFamily?: string },
): Promise<HostTool[]> {
  const company = options?.company === true;
  const onlyFamily = options?.onlyFamily;
  const picked = families
    .map((family) => ({
      family,
      tools: onlyFamily === undefined ? family.tools : family.tools.filter((spec) => (spec.family ?? family.name) === onlyFamily),
    }))
    .filter((entry) => entry.tools.length > 0);
  if (picked.length === 0) return [];
  const kit = linesOf(await files.read("prompts", KIT_PART), KIT_PART);
  const out: HostTool[] = [];
  for (const { family, tools } of picked) {
    const lines = linesOf(await files.read("prompts", answersPart(family.name)), answersPart(family.name));
    for (const spec of tools) {
      const file = await files.read("tools", spec.name);
      if (file !== undefined) out.push(assistantTool(spec, toolText(file, `.tools/${spec.name}.md`), { family: family.name, kit, lines, deps, settings, company }));
    }
  }
  return out;
}
