// The Assistant's `definitions` family (`4.01-definitions.md` §6, §9; `4.01-tasks.md` §4.64 (e)):
// the agents' definitions as the Agents page shows and edits them (`src/agents/routes.ts`):
// - `agents_list`: every definition in force (with optional scenario `as`/`for`), what it runs on,
//   and whether a whole-file definition from an earlier build stands in its place.
// - `agent_read`: one agent as it resolves (for an optional scenario `as`/`for`, or one `file`/part),
//   each key and part with its file and level, shadowed keys, disagreements, own words, and whole-file
//   split preview where applicable.
// - `agent_save`: writes ONE YAML key in one file of the agent's folder (via `OwnFiles.writeYamlKeys`)
//   or ONE markdown part (`own` -> `<agent>.md`, or `identity`, `system-prompt`, named part), keeping
//   earlier versions, and NEVER writes a whole-file copy.
// - `agent_tools`: scenario-aware declared tools, token count against `tools.fixedTokens`, registered
//   tools, tool/family sources, and tool/right disagreements.
// - `agents_given`: what each agent is given by name across scenarios, with runs that fell to general keys.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { AgentWay, RunAs } from "../../app/host-contracts";
import type { AgentsReads } from "../../agents/routes";
import { AGENT_WAYS, normalizeYamlFile } from "../../agents/inspect";
import { NUMBER, OBJECT, oneOf, TEXT, TEXTS, WHOLE, YES_NO } from "../../iface/kit";
import { givenIn } from "../../turn/given-routes";
import type { YourFiles } from "../../tree/service";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { pointedAnswer } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** The Agents page's own reads and single-key/part writes of definitions, which the agents area gives. */
    agents: AgentsReads;
  }
}

/** Any YAML scalar, list, mapping, or null (`null` removes the key at that level). */
const ANY_VALUE: JsonObject = { anyOf: [TEXT, NUMBER, YES_NO, TEXTS, { type: "array" }, OBJECT, { type: "null" }] };

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Parses optional `as` and `for` scenario arguments into `RunAs`. */
function scenarioOf(args: JsonObject): RunAs | undefined {
  const rawAs = text(args.as);
  const rawFor = text(args.for);
  const way = rawAs !== "" && (AGENT_WAYS as readonly string[]).includes(rawAs) ? (rawAs as AgentWay) : undefined;
  const purpose = rawFor !== "" ? rawFor : undefined;
  if (way === undefined && purpose === undefined) return undefined;
  return {
    ...(way !== undefined ? { ways: [way] } : {}),
    ...(purpose !== undefined ? { purpose } : {}),
  };
}

/** A file of the chat's view read whole, safely returning null if unreadable. */
async function tryReadWhole(files: YourFiles, user: string, chat: string | null, path: string): Promise<{ path: string; level: string; editable: boolean; text: string } | null> {
  try {
    const file = await files.read(user, { chat, path, lines: Number.MAX_SAFE_INTEGER });
    return { path: file.path, level: file.level, editable: file.editable, text: file.text };
  } catch {
    return null;
  }
}

/** The chat whose stack is read: the chat's at its levels, the shipped and global levels at the global one. */
function viewOf(call: AssistantCall): string | null {
  return call.level === "chat" || call.level === "character" ? call.chat : null;
}

export const family: AssistantFamily = {
  name: "definitions",
  tools: [
    {
      name: "agents_list",
      tier: "read",
      replay: "safe",
      at: "level",
      properties: { as: oneOf(AGENT_WAYS), for: TEXT },
      required: [],
      example: {},
      async run(args, call) {
        const agents = call.deps.services.agents;
        const reply = call.reply();
        if (agents === undefined) return reply.line("not_given").fail();
        const chat = viewOf(call);
        const run = scenarioOf(args);
        const listed = await agents.list(call.scope.user, chat, run);
        if (listed.length === 0) return reply.line("agents_none");
        const files = call.deps.services.yourfiles?.();
        const splits = files === undefined ? [] : (await files.wholeFileSplits(call.scope.user, { chat }).catch(() => ({ splits: [] }))).splits;
        const data: JsonObject = {
          chat,
          agents: plain(listed),
          ...(run !== undefined ? { scenario: plain(run) } : {}),
          ...(splits.length > 0 ? { wholeFiles: plain(splits.map((s) => ({ name: s.targetName, path: s.path, level: s.level, summary: s.summary }))) } : {}),
        };
        return reply.line("agents_listed", { n: listed.length, one: listed.length === 1 }).data(data);
      },
    },
    {
      name: "agent_read",
      tier: "read",
      replay: "safe",
      at: "level",
      properties: { agent: TEXT, as: oneOf(AGENT_WAYS), for: TEXT, file: TEXT },
      required: ["agent"],
      example: { agent: "keeper", for: "table" },
      async run(args, call) {
        const agents = call.deps.services.agents;
        const files = call.deps.services.yourfiles?.();
        if (agents === undefined || files === undefined) return call.reply().line("not_given").fail();
        const chat = viewOf(call);
        const name = text(args.agent);
        const run = scenarioOf(args);
        const wantedFile = text(args.file);
        return await refusing(call, async () => {
          const listed = await agents.list(call.scope.user, chat, run);
          if (!listed.some((a) => a.name === name)) return call.reply().line("agent_unknown", { agent: name }).fail();
          const detail = await agents.detail(call.scope.user, chat, name, run);
          const splits = (await files.wholeFileSplits(call.scope.user, { chat }).catch(() => ({ splits: [] }))).splits;
          const wholeFileSplit = splits.find((s) => s.targetName === name || s.name === name || s.path === detail.agent.path) ?? null;

          let fileData: JsonValue = null;
          if (wantedFile !== "") {
            const yamlKind = normalizeYamlFile(wantedFile);
            if (yamlKind !== null) {
              const matching = detail.files.filter((f) => f.kind === "yaml" && f.name.endsWith(`${yamlKind}.yml`));
              const texts = await Promise.all(matching.map(async (f) => ({ ...f, text: (await tryReadWhole(files, call.scope.user, chat, f.path))?.text ?? null })));
              fileData = plain({ kind: "yaml", file: `${yamlKind}.yml`, files: texts });
            } else if (wantedFile === "own") {
              fileData = plain({ kind: "own", ownWords: detail.ownWords });
            } else {
              const stem = wantedFile.replace(/\.md$/i, "");
              const partEntry = detail.shippedParts.find((p) => p.name === stem) ?? detail.agent.parts?.find((p) => p.part.endsWith(`/${stem}`));
              const read = partEntry !== undefined ? await tryReadWhole(files, call.scope.user, chat, partEntry.path) : null;
              fileData = plain({ kind: "part", part: stem, file: read });
            }
          } else {
            fileData = await tryReadWhole(files, call.scope.user, chat, detail.agent.path);
          }

          return call
            .reply()
            .line("agent_read", { agent: name, path: detail.agent.path, level: detail.agent.level })
            .data({
              chat,
              scenario: plain(detail.scenario),
              agent: plain(detail.agent),
              files: plain(detail.files),
              scenarios: plain(detail.scenarios),
              shadowed: plain(detail.shadowed),
              disagreements: plain(detail.disagreements),
              generalRuns: plain(detail.generalRuns),
              ownWords: plain(detail.ownWords),
              shippedParts: plain(detail.shippedParts),
              ...(wholeFileSplit !== null ? { wholeFileSplit: plain(wholeFileSplit) } : {}),
              ...(fileData !== null ? { file: fileData } : {}),
            });
        });
      },
    },
    {
      name: "agent_save",
      tier: "write",
      at: "level",
      properties: { agent: TEXT, file: TEXT, key: TEXT, value: ANY_VALUE, section: TEXT, text: TEXT },
      required: ["agent", "file"],
      example: { agent: "keeper", file: "config", key: "effort", value: "high", level: "chat" },
      async run(args, call) {
        const agents = call.deps.services.agents;
        if (agents === undefined) return call.reply().line("not_given").fail();
        const level = call.level ?? "global";
        const chat = level === "chat" || level === "character" ? call.chat : null;
        const name = text(args.agent);
        const fileArg = text(args.file);

        if (fileArg === "") {
          return call.reply().line("refused", { why: "agent_save requires `file` (agent, config, tools, skills, permissions, context, or a part such as own, identity, system-prompt) and never writes a whole-file copy." }).fail();
        }
        // Explicitly refuse any attempt to save a whole-file copy.
        if (fileArg.includes("/") || fileArg.includes("\\") || fileArg.includes("..") || fileArg === `${name}.md`) {
          return call.reply().line("refused", { why: `agent_save cannot write a whole-file copy (${fileArg}): write one key of a YAML file or one part (such as own).` }).fail();
        }

        const yamlFile = normalizeYamlFile(fileArg);

        return await refusing(call, async () => {
          const isShared = name === "_all" || name.startsWith("_tier.") || name.startsWith("_lane.");
          const listed = await agents.list(call.scope.user, chat);
          const row = listed.find((a) => a.name === name);
          if (!isShared && row === undefined) return call.reply().line("agent_unknown", { agent: name }).fail();

          if (yamlFile !== null) {
            const key = text(args.key);
            if (key === "") {
              return call.reply().line("refused", { why: `Writing to ${yamlFile}.yml requires \`key\` (and \`value\`, or null to remove it).` }).fail();
            }
            if (typeof args.text === "string") {
              return call.reply().line("refused", { why: `agent_save writes one \`key\` into ${yamlFile}.yml, never whole file \`text\`.` }).fail();
            }
            const section = text(args.section);
            const hasValue = Object.hasOwn(args, "value");
            const val = hasValue ? args.value : null;

            // Check whether a tool being enabled is registered in the chat.
            const unregistered: string[] = [];
            if (yamlFile === "tools" && key.startsWith("tools.") && (val === "held" || val === "reach") && call.chat !== null && !isShared) {
              const toolName = key.slice("tools.".length).replace(/^["']|["']$/g, "");
              if (toolName !== "*") {
                const reg = new Set((await agents.tools(call.scope.user, call.chat, name)).registered.map((t) => t.name));
                if (!reg.has(toolName)) unregistered.push(toolName);
              }
            }

            const written = await agents.writeKey(call.scope.user, {
              chat,
              agent: name,
              level,
              file: yamlFile,
              key,
              ...(section !== "" ? { section } : {}),
              ...(val === null ? { remove: true } : { value: val }),
            });
            const reply = call.reply().line("agent_saved", { agent: name, path: written.path, level: written.level });
            if (unregistered.length > 0) reply.line("agent_unregistered", { tools: unregistered.join(", ") });
            reply.data({
              agent: name,
              file: written.file,
              key: written.key,
              section: written.section,
              value: val ?? null,
              path: written.path,
              level: written.level,
              changed: written.changed,
              unregistered,
              shadowedBy: written.shadowedBy,
              ...(written.shadowedBy.length > 0 ? { doesNotReach: `Does not reach: ${written.shadowedBy.join(", ")}.` } : {}),
            });
            return receipt(reply, { changed: [written.path], changes: [] });
          }

          // Otherwise: a markdown part (`own`, `identity`, `system-prompt`, or a named part).
          if (typeof args.text !== "string") {
            return call.reply().line("refused", { why: `Writing part "${fileArg}" requires \`text\` (or "" to remove your part at that level).` }).fail();
          }
          const written = await agents.writePart(call.scope.user, {
            chat,
            agent: name,
            level,
            part: fileArg,
            text: args.text,
          });
          const reply = call.reply().line("agent_saved", { agent: name, path: written.path, level: written.level });
          reply.data({
            agent: name,
            file: fileArg,
            part: written.part,
            path: written.path,
            level: written.level,
            removed: written.removed,
          });
          return receipt(reply, { changed: [written.path], changes: [] });
        });
      },
    },
    {
      name: "agent_tools",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { agent: TEXT, as: oneOf(AGENT_WAYS), for: TEXT },
      required: ["agent"],
      example: { agent: "keeper" },
      async run(args, call) {
        const agents = call.deps.services.agents;
        if (agents === undefined) return call.reply().line("not_given").fail();
        const name = text(args.agent);
        const run = scenarioOf(args);
        if (!(await agents.list(call.scope.user, call.chat, run)).some((a) => a.name === name)) {
          return call.reply().line("agent_unknown", { agent: name }).fail();
        }
        const [found, detail] = await Promise.all([
          agents.tools(call.scope.user, call.chat, name, run),
          agents.detail(call.scope.user, call.chat, name, run),
        ]);
        const registered = found.registered.map((t) => ({ name: t.name, family: t.family, from: t.from }));
        const toolSources = (detail.agent.sources ?? []).filter((s) => s.key.startsWith("tools.") || s.key.startsWith("families."));
        return call
          .reply()
          .line("agent_tools", { agent: name, n: found.declared.length, one: found.declared.length === 1, tokens: found.tokens, most: found.most, registered: registered.length })
          .data({
            chat: call.chat,
            agent: found.agent,
            ...(run !== undefined ? { scenario: plain(run) } : {}),
            declared: found.declared,
            tokens: found.tokens,
            most: found.most,
            registered,
            outOfReach: detail.agent.outOfReach,
            toolSources: plain(toolSources),
            disagreements: plain(detail.disagreements),
          });
      },
    },
    {
      name: "agents_given",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { at: TEXT, offset: WHOLE, as: oneOf(AGENT_WAYS), for: TEXT },
      required: [],
      example: {},
      async run(args, call) {
        const chat = call.chat;
        if (chat === null) throw new Error("agents_given was run without a chat.");
        const run = scenarioOf(args);
        const agents = call.deps.services.agents;
        const [baseGiven, generalRuns, listedScenario] = await Promise.all([
          givenIn(call.deps.turns(), call.scope.user, chat),
          agents !== undefined ? agents.generalRuns(call.scope.user, chat) : Promise.resolve([]),
          run !== undefined && agents !== undefined ? agents.list(call.scope.user, chat, run) : Promise.resolve(null),
        ]);
        const enriched: JsonValue = plain({
          ...baseGiven,
          ...(run !== undefined ? { scenario: run } : {}),
          ...(listedScenario !== null
            ? {
                scenarioGiven: listedScenario.map((a) => ({
                  name: a.name,
                  given: a.given,
                  sources: (a.sources ?? []).filter((s: { key: string }) => s.key.startsWith("given.") || s.key.startsWith("opening.") || s.key.startsWith("pins.")),
                })),
              }
            : {}),
          ...(generalRuns.length > 0 ? { generalRuns } : {}),
        });
        const lines = { whole: "given_read", outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
        const base = { chat };
        return pointedAnswer(call.reply(), enriched, { at: text(args.at), offset: typeof args.offset === "number" && Number.isInteger(args.offset) ? args.offset : undefined, chars: call.settings.worldChars }, lines, base, base);
      },
    },
  ],
};
