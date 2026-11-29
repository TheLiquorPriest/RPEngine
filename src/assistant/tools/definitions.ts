// The Assistant's `definitions` family: the agents' definitions as the Agents page shows and saves them (`src/agents/routes.ts`,
// and the Files routes' own write): every definition in force for a chat, one with its file, the tools its requests carry, and a
// definition saved as the user's own file at a level, its header made again from what is set exactly as the page's change form makes it
// (`src/shared/definition-file.ts`). An agent's effort and limits are settings, which `settings_set` writes.

import type { JsonValue } from "rp-harness/contract";
import type { AgentsReads } from "../../agents/routes";
import { TEXT, TEXTS, WHOLE } from "../../iface/kit";
import { listLine, rewrite } from "../../shared/definition-file";
import { givenIn } from "../../turn/given-routes";
import type { YourFiles } from "../../tree/service";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { pointedAnswer } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** The Agents page's own reads of the definitions, which the agents area gives. */
    agents: AgentsReads;
  }
}

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/** A file of the chat's view read whole, with the hash of what was read: the one a write of it is held to, so a file that changed since is refused in words. */
function readWhole(files: YourFiles, user: string, chat: string | null, path: string) {
  return files.read(user, { chat, path, lines: Number.MAX_SAFE_INTEGER });
}

/** A list of names an argument gives, each trimmed and none blank; null where it gives none. */
function names(value: JsonValue | undefined): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((n) => (typeof n === "string" && n.trim() !== "" ? [n.trim()] : []));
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
      at: "level",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const agents = call.deps.services.agents;
        const reply = call.reply();
        if (agents === undefined) return reply.line("not_given").fail();
        const chat = viewOf(call);
        const listed = await agents.list(call.scope.user, chat);
        if (listed.length === 0) return reply.line("agents_none");
        return reply.line("agents_listed", { n: listed.length, one: listed.length === 1 }).data({ chat, agents: plain(listed) });
      },
    },
    {
      name: "agent_read",
      tier: "read",
      at: "level",
      properties: { agent: TEXT },
      required: ["agent"],
      example: { agent: "keeper" },
      async run(args, call) {
        const agents = call.deps.services.agents;
        const files = call.deps.services.yourfiles?.();
        if (agents === undefined || files === undefined) return call.reply().line("not_given").fail();
        const chat = viewOf(call);
        const name = text(args.agent);
        const row = (await agents.list(call.scope.user, chat)).find((a) => a.name === name);
        if (row === undefined) return call.reply().line("agent_unknown", { agent: name }).fail();
        return await refusing(call, async () => {
          const file = await readWhole(files, call.scope.user, chat, row.path);
          return call.reply().line("agent_read", { agent: name, path: file.path, level: file.level }).data({ chat, agent: plain(row), file: { path: file.path, level: file.level, editable: file.editable, text: file.text } });
        });
      },
    },
    {
      name: "agent_save",
      tier: "write",
      at: "level",
      properties: { agent: TEXT, model: TEXT, tools: TEXTS, reads: TEXTS, given: TEXTS, body: TEXT },
      required: ["agent"],
      example: { agent: "keeper", model: "default", tools: ["world_query", "story_record"], level: "global" },
      async run(args, call) {
        const agents = call.deps.services.agents;
        const files = call.deps.services.yourfiles?.();
        if (agents === undefined || files === undefined) return call.reply().line("not_given").fail();
        const chat = viewOf(call);
        const name = text(args.agent);
        const tools = names(args.tools);
        const reads = names(args.reads);
        const given = names(args.given);
        // What the page's form sets of the header: only what was given, the rest of the file as it stands.
        const set: Record<string, string | null> = {
          ...(typeof args.model === "string" ? { model: text(args.model) === "" ? null : text(args.model) } : {}),
          ...(tools === null ? {} : { tools: listLine(tools) }),
          ...(reads === null ? {} : { reads: listLine(reads) }),
          ...(given === null ? {} : { given: listLine(given) }),
        };
        const body = typeof args.body === "string" ? args.body : undefined;
        if (Object.keys(set).length === 0 && body === undefined) return call.reply().line("agent_nothing", { agent: name }).fail();
        return await refusing(call, async () => {
          const row = (await agents.list(call.scope.user, chat)).find((a) => a.name === name);
          if (row === undefined) return call.reply().line("agent_unknown", { agent: name }).fail();
          const file = await readWhole(files, call.scope.user, chat, row.path);
          const { text: made, kept } = rewrite(file.text, set, body);
          // A tool a definition lists that nobody registers is not offered, as the page marks it: the registry is a chat's, so it is looked at where a chat is known, and before anything is written.
          const registry = tools === null || call.chat === null ? null : new Set((await agents.tools(call.scope.user, call.chat, name)).registered.map((t) => t.name));
          const unregistered = tools === null || registry === null ? [] : tools.filter((t) => !registry.has(t));
          const written = await files.write(call.scope.user, { chat, path: row.path, level: call.level ?? "global", text: made, expect: file.hash });
          const reply = call.reply().line("agent_saved", { agent: name, path: written.path, level: written.level });
          if (kept.length > 0) reply.line("agent_kept", { kept: kept.join(", ") });
          if (unregistered.length > 0) reply.line("agent_unregistered", { tools: unregistered.join(", ") });
          reply.data({ agent: name, path: written.path, level: written.level, kept, unregistered, before: { model: row.model ?? null, tools: [...row.tools], reads: [...row.reads], given: [...row.given] } });
          // The page has no Undo of a save: the file's old text is read first (agent_read), and removing the user's own file brings the shipped one back.
          return receipt(reply, { changed: [written.path], changes: [] });
        });
      },
    },
    {
      name: "agent_tools",
      tier: "read",
      at: "chat",
      properties: { agent: TEXT },
      required: ["agent"],
      example: { agent: "keeper" },
      async run(args, call) {
        const agents = call.deps.services.agents;
        if (agents === undefined) return call.reply().line("not_given").fail();
        const name = text(args.agent);
        if (!(await agents.list(call.scope.user, call.chat)).some((a) => a.name === name)) return call.reply().line("agent_unknown", { agent: name }).fail();
        const found = await agents.tools(call.scope.user, call.chat, name);
        const registered = found.registered.map((t) => ({ name: t.name, family: t.family, from: t.from }));
        return call.reply().line("agent_tools", { agent: name, n: found.declared.length, one: found.declared.length === 1, tokens: found.tokens, most: found.most, registered: registered.length }).data({ chat: call.chat, agent: found.agent, declared: found.declared, tokens: found.tokens, most: found.most, registered });
      },
    },
    {
      name: "agents_given",
      tier: "read",
      at: "chat",
      properties: { at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        const chat = call.chat;
        if (chat === null) throw new Error("agents_given was run without a chat.");
        const given = plain(await givenIn(call.deps.turns(), call.scope.user, chat));
        const lines = { whole: "given_read", outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
        const base = { chat };
        return pointedAnswer(call.reply(), given, { at: text(args.at), offset: typeof args.offset === "number" && Number.isInteger(args.offset) ? args.offset : undefined, chars: call.settings.worldChars }, lines, base, base);
      },
    },
  ],
};
