// PLAN §§1–3. Host read tools for chat history, lore entries, cross-store gap checks,
// and the kept Lumiverse prompt, backed by RPE's ChatPort, LorePort, TurnPrompts, and Searchers.
import type { JsonObject, JsonSchema, JsonValue, Scope } from "rp-harness/contracts";
import { loadGuidance } from "../../app/guidance";
import type { ChatPort, HostTool, LorePort, Searcher, ToolCtx, ToolResult } from "../../shared/host-contracts";
import { isRecord } from "../../shared/json";
import type { Store } from "../../store";
import type { TreeFiles } from "../../tree";
import type { TurnPrompts } from "../prompt";

export const CONTEXT_TOOL_NAMES = ["chat_read", "chat_search", "lore_read", "lore_search", "gap_check", "prompt"] as const;

export interface ContextToolsDeps {
  chat: ChatPort;
  lore: LorePort;
  prompts: TurnPrompts;
  store: Store;
  files: TreeFiles;
  worldSearcher: Searcher;
  storySearcher: Searcher;
}

function sliceText(text: string, how: unknown, start: unknown, end: unknown): string {
  if (how === "gist") {
    return text.split(/\r?\n/).find(line => line.trim() !== "")?.trim() ?? "";
  }
  if (how === "part") {
    const lines = text.split(/\r?\n/);
    const from = typeof start === "number" && Number.isInteger(start) && start >= 1 ? start - 1 : 0;
    const to = typeof end === "number" && Number.isInteger(end) && end >= from + 1 ? end : from + 80;
    return lines.slice(from, to).join("\n");
  }
  return text;
}

function okResult(data: JsonValue): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], data };
}

function errorResult(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], error: true };
}

function promptPartText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map(part => (isRecord(part) && typeof part.text === "string" ? part.text : "")).filter(Boolean).join("\n");
  }
  return "";
}

async function schemaFromGuidance(
  files: TreeFiles,
  scope: Scope,
  name: string,
  properties: Record<string, JsonSchema>,
  required: readonly string[] = [],
): Promise<{ description: string; parameters: JsonSchema } | null> {
  const part = await loadGuidance(files, scope).tool(name);
  if (part?.format !== "template") return null;
  const rawArgs = isRecord(part.header.arguments) ? part.header.arguments : {};
  const described: Record<string, JsonSchema> = {};
  for (const [key, base] of Object.entries(properties)) {
    const desc = typeof rawArgs[key] === "string" ? rawArgs[key] : undefined;
    described[key] = desc ? { ...base, description: desc } : base;
  }
  return {
    description: part.render().text.trim(),
    parameters: {
      type: "object",
      properties: described,
      ...(required.length ? { required: [...required] } : {}),
      additionalProperties: false,
    },
  };
}

export async function contextReadTools(deps: ContextToolsDeps, scope: Scope): Promise<HostTool[]> {
  const out: HostTool[] = [];

  const add = async (
    spec: {
      name: (typeof CONTEXT_TOOL_NAMES)[number];
      family: string;
      properties: Record<string, JsonSchema>;
      required?: readonly string[];
      run: (args: JsonObject, ctx: ToolCtx) => Promise<ToolResult>;
    },
  ) => {
    const meta = await schemaFromGuidance(deps.files, scope, spec.name, spec.properties, spec.required);
    if (!meta) return;
    out.push({
      name: spec.name,
      family: spec.family,
      tier: "read",
      reading: true,
      parallel: true,
      replay: "safe",
      description: meta.description,
      parameters: meta.parameters,
      dataSchema: { type: "object" },
      run: (raw, ctx) => spec.run(isRecord(raw) ? raw : {}, ctx),
    });
  };

  await add({
    name: "chat_read",
    family: "chat",
    properties: {
      from: { type: "integer", minimum: 0 },
      to: { type: "integer", minimum: 0 },
      from_id: { type: "string" },
      to_id: { type: "string" },
      last: { type: "integer", minimum: 1 },
      story: { type: "boolean" },
      how: { type: "string", enum: ["whole", "part", "gist"] },
      start: { type: "integer", minimum: 1 },
      end: { type: "integer", minimum: 1 },
    },
    async run(args, ctx) {
      const at = ctx.scope as Scope;
      if (!at.chat) return errorResult("missing_chat");
      const info = await deps.chat.info(at);
      const total = info.length;
      if (total === 0) return okResult({ total: 0, from: 0, to: 0, messages: [] });
      let from: number;
      let to: number;
      if (typeof args.last === "number" && Number.isInteger(args.last) && args.last > 0) {
        to = total - 1;
        from = Math.max(0, total - args.last);
      } else {
        const fromId = typeof args.from_id === "string" ? await deps.chat.position(at, args.from_id) : undefined;
        const toId = typeof args.to_id === "string" ? await deps.chat.position(at, args.to_id) : undefined;
        const explicitFrom = typeof args.from === "number" && Number.isInteger(args.from) ? args.from : fromId;
        const explicitTo = typeof args.to === "number" && Number.isInteger(args.to) ? args.to : toId;
        if (explicitFrom === undefined && explicitTo === undefined) {
          to = total - 1;
          from = Math.max(0, total - 20);
        } else {
          from = Math.max(0, Math.min(total - 1, explicitFrom ?? 0));
          to = Math.max(from, Math.min(total - 1, explicitTo ?? total - 1));
        }
      }
      const raw = await deps.chat.read(at, { from, to });
      const filtered = args.story === true ? raw.filter(m => m.story !== false) : raw;
      const messages = filtered.map(m => ({
        index: m.index,
        id: m.id,
        role: m.role,
        name: m.name,
        ...(m.hidden ? { hidden: true } : {}),
        ...(m.summarized ? { summarized: true } : {}),
        ...(m.story === false ? { story: false } : {}),
        text: m.text !== undefined ? sliceText(m.text, args.how, args.start, args.end) : "",
      }));
      return okResult({ total, from, to, messages });
    },
  });

  await add({
    name: "chat_search",
    family: "chat",
    properties: {
      query: { type: "string", minLength: 1 },
      limit: { type: "integer", minimum: 1 },
      story: { type: "boolean" },
    },
    required: ["query"],
    async run(args, ctx) {
      const at = ctx.scope as Scope;
      if (!at.chat) return errorResult("missing_chat");
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query) return errorResult("missing_query");
      const limit = typeof args.limit === "number" && Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 10;
      const raw = await deps.chat.search(at, { text: query, limit });
      const hits = args.story === true ? raw.filter(h => h.story !== false) : raw;
      return okResult({ query, hits });
    },
  });

  await add({
    name: "lore_read",
    family: "lore",
    properties: {
      ids: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
      how: { type: "string", enum: ["whole", "part", "gist"] },
      start: { type: "integer", minimum: 1 },
      end: { type: "integer", minimum: 1 },
    },
    required: ["ids"],
    async run(args, ctx) {
      const at = ctx.scope as Scope;
      if (!at.chat) return errorResult("missing_chat");
      const ids = typeof args.ids === "string"
        ? [args.ids]
        : Array.isArray(args.ids)
          ? args.ids.filter((id): id is string => typeof id === "string" && id.trim() !== "")
          : [];
      if (!ids.length) return errorResult("missing_ids");
      const entries = (await deps.lore.read(at, ids, ctx.agent, ctx.signal, "tool")).map(e => ({
        id: e.id,
        source: e.source,
        title: e.title,
        keys: e.keys,
        ...(e.knowing ? { knowing: e.knowing } : {}),
        text: sliceText(e.text, args.how, args.start, args.end),
      }));
      return okResult({ entries });
    },
  });

  await add({
    name: "lore_search",
    family: "lore",
    properties: {
      query: { type: "string", minLength: 1 },
      sources: { type: "array", items: { type: "string" } },
      limit: { type: "integer", minimum: 1 },
    },
    required: ["query"],
    async run(args, ctx) {
      const at = ctx.scope as Scope;
      if (!at.chat) return errorResult("missing_chat");
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query) return errorResult("missing_query");
      const limit = typeof args.limit === "number" && Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 10;
      const sources = Array.isArray(args.sources) ? args.sources.filter((s): s is string => typeof s === "string" && s.trim() !== "") : undefined;
      const hits = await deps.lore.search(at, { text: query, ...(sources?.length ? { sources } : {}), limit }, ctx.agent, ctx.signal);
      return okResult({ query, hits });
    },
  });

  await add({
    name: "gap_check",
    family: "lore",
    properties: {
      topic: { type: "string", minLength: 1 },
      terms: { type: "array", items: { type: "string" } },
      limit: { type: "integer", minimum: 1 },
    },
    required: ["topic"],
    async run(args, ctx) {
      const at = ctx.scope as Scope;
      if (!at.chat) return errorResult("missing_chat");
      const topic = typeof args.topic === "string" ? args.topic.trim() : "";
      if (!topic) return errorResult("missing_topic");
      const terms = Array.isArray(args.terms) ? args.terms.filter((t): t is string => typeof t === "string" && t.trim() !== "") : [];
      const limit = typeof args.limit === "number" && Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 5;
      const queries = [topic, ...terms];
      const [chatLists, loreLists, world, story] = await Promise.all([
        Promise.all(queries.map(q => deps.chat.search(at, { text: q, limit }).catch(() => []))),
        Promise.all(queries.map(q => deps.lore.search(at, { text: q, limit }, ctx.agent, ctx.signal).catch(() => []))),
        deps.worldSearcher.search(at, { topic, terms, limit, reader: ctx.agent }).catch(() => []),
        deps.storySearcher.search(at, { topic, terms, limit, reader: ctx.agent }).catch(() => []),
      ]);
      const seenChat = new Set<string>();
      const chat = chatLists.flat().filter(h => !seenChat.has(h.id) && (seenChat.add(h.id), true)).slice(0, limit);
      const seenLore = new Set<string>();
      const lore = loreLists.flat().filter(h => !seenLore.has(h.id) && (seenLore.add(h.id), true)).slice(0, limit);
      return okResult({ topic, terms, chat, lore, world, story } as unknown as JsonObject);
    },
  });

  await add({
    name: "prompt",
    family: "prompt",
    properties: {
      names: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
    },
    async run(args, ctx) {
      const at = ctx.scope as Scope;
      if (!at.chat) return errorResult("missing_chat");
      const turn = at.turn ?? (await deps.store.user(at.user).path(at.chat)).at(-1)?.turn;
      const carried = turn ? await deps.prompts.carried(at.user, turn) : null;
      const list = carried?.prompt ?? [];
      const entries = list.map((m, index) => {
        const text = promptPartText(m.content);
        return { name: `${m.role}:${index}`, role: m.role, index, chars: text.length, text };
      });
      const rawNames = typeof args.names === "string"
        ? [args.names]
        : Array.isArray(args.names)
          ? args.names.filter((n): n is string => typeof n === "string" && n.trim() !== "")
          : [];
      if (!rawNames.length) {
        return okResult({
          turn: turn ?? null,
          parts: entries.map(({ name, role, index, chars }) => ({ name, role, index, chars })),
        });
      }
      const matched: Array<{ name: string; role: string; text: string }> = [];
      for (const wanted of rawNames) {
        const hist = /^history\[-(\d+):\]$/.exec(wanted.trim());
        if (hist) {
          const take = Math.max(1, Number(hist[1]));
          for (const item of entries.slice(-take)) matched.push({ name: item.name, role: item.role, text: item.text });
          continue;
        }
        for (const item of entries) {
          if (item.name === wanted || item.role === wanted) matched.push({ name: item.name, role: item.role, text: item.text });
        }
      }
      return okResult({ turn: turn ?? null, parts: matched });
    },
  });

  return out;
}
