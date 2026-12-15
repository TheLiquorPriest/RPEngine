// world_query (§6.8) uses the same tool and rendering on a read-only store. The host resolves
// ledger aliases and live book revisions outside SQLite. A second pass must see the same sources.
import type { JsonObject } from "rp-harness/contract";
import { admitted, checked, checkBytes, type ReadBrief, ReadRefused, type ToolReads } from "../app/workers/reads";
import type { EntryNow, PlaceSourcesReader } from "../places/sources";
import { timeDue } from "../store/due";
import type { Store } from "../store/store";
import { spotsOf, WORLD_QUERY } from "./fixed";
import { ANSWERS_PART, type Call, type EngineDeps, Reply } from "./kit";
import { MAP_LAYOUT } from "./map/layout";
import { gridMoves, MAP_ANSWERS, mapView, mapWording } from "./map";
import { stateScan } from "./search";
import { answerWords, TREE_PART, withReality } from "./tools";

type Context = Pick<Call, "scope" | "agent" | "settings" | "wakingWindow" | "trial" | "callId" | "tool">;
type Options = Pick<EngineDeps, "mapSettings" | "worldState" | "dueAhead" | "places" | "quests">;

export interface WorldQueryInput {
  brief: ReadBrief;
  context: Context;
  options: Options;
  args: JsonObject;
  bindings: boolean;
  holders: boolean;
  tokens: boolean;
  spots: Map<string, string | null>;
  texts: Map<string, string | undefined>;
  sources?: Map<string, EntryNow | null>;
}

export type WorldQueryOutput = { entries: string[] } | {
  fields: Map<string, Record<string, unknown>>;
  reply: Pick<Reply, "parts" | "kinds" | "values" | "trees" | "details" | "failed">;
};

export async function queryAway(reads: ToolReads, args: JsonObject, call: Call): Promise<Reply> {
  const { scope, agent, settings, wakingWindow, trial, callId, tool, deps } = call;
  const result = await admitted(reads, scope, call.signal, async (brief, signal) => {
    if (deps.store.id !== scope.user) throw new ReadRefused("stale");
    checkBytes(args, brief.limits);
    const keys = spotsOf(args, brief.limits.perCall);
    if (keys === null) return call.reply().line("needs_one_field", { fields: ["at", "spot"] }).fail();
    const spots = new Map<string, string | null>();
    if (scope.turn !== undefined && deps.spotOf) {
      for (const key of new Set(keys)) {
        signal.throwIfAborted();
        spots.set(key, await deps.spotOf(scope.user, scope.turn, key));
      }
    }
    const texts = new Map<string, string | undefined>();
    for (const name of [ANSWERS_PART, TREE_PART, MAP_ANSWERS, MAP_LAYOUT]) {
      signal.throwIfAborted();
      texts.set(name, await deps.files.read("prompts", name));
    }
    const { mapSettings, worldState, dueAhead, places, quests } = deps;
    const input: WorldQueryInput = {
      brief, args, spots, texts, bindings: !!deps.placeSources, holders: !!deps.questHolders, tokens: !!deps.tokens,
      context: { scope, agent, settings, callId, tool, ...(wakingWindow !== undefined && { wakingWindow }), ...(trial !== undefined && { trial }) },
      options: { ...(mapSettings && { mapSettings }), ...(worldState && { worldState }), ...(dueAhead !== undefined && { dueAhead }), ...(places && { places }), ...(quests && { quests }) },
    };
    checkBytes([[...spots], [...texts], input.context, input.options], brief.limits);
    const run = async () => checked(await reads.workers.run("worldQuery", input, [], { signal }));
    let answer = await run();
    if ("entries" in answer) {
      if (!deps.placeSources) throw new ReadRefused("unavailable");
      input.sources = new Map();
      for (const id of answer.entries) {
        signal.throwIfAborted();
        input.sources.set(id, await deps.placeSources.entry({ user: scope.user, chat: scope.chat }, id));
      }
      checkBytes([...input.sources], brief.limits);
      answer = await run();
      if ("entries" in answer) throw new ReadRefused("stale");
    }
    return answer;
  });
  if (result instanceof Reply) return result;
  for (const [name, fields] of result.fields) call.lines.line(name, fields);
  return Object.assign(call.reply(), result.reply);
}

/** On the reader thread. The only asynchronous dependencies are already in the request. */
export async function projectWorld(input: WorldQueryInput, store: Store,
  cast: Pick<EngineDeps, "person" | "questHolders">, bindings: NonNullable<PlaceSourcesReader["recordBindings"]>): Promise<WorldQueryOutput> {
  const { context, options, texts, args, spots, brief: { limits } } = input;
  const files = { read: async (_kind: string, name: string) => texts.get(name) };
  const words = await answerWords({ files });
  const fields = new Map<string, Record<string, unknown>>();
  const lines = words.lines.watching((key, values) => fields.set(key, values));
  const map = await mapWording(files);
  const entries = new Set<string>();
  const deps: EngineDeps = {
    ...options, ...cast, files, store: store.user(context.scope.user), env: store.envOf(context.scope.user),
    due: timeDue(store), search: stateScan, map: mapView(map, options.mapSettings), grid: gridMoves(map.lines, options.mapSettings),
    writes: { run: async () => { throw new ReadRefused("unavailable"); } },
    ...(input.tokens && { tokens: (text: string) => Math.ceil(text.length / limits.charsPerToken) }),
    readLimits: limits,
    spotOf: (_user, _turn, key) => spots.get(key) ?? null,
    ...(input.bindings && { placeSources: {
      bindings: (user, id) => bindings(user, `place:${id}`),
      recordBindings: bindings,
      entry: async (_scope, id) => {
        entries.add(id);
        return input.sources?.get(id) ?? null;
      },
    } }),
  };
  const reply = await withReality(WORLD_QUERY).run(args, {
    ...context, deps, tree: words.tree, signal: new AbortController().signal, lines, reply: () => new Reply(lines),
  });
  if (entries.size > limits.perCall) throw new ReadRefused("oversized");
  if (!input.sources && entries.size) return { entries: [...entries] };
  if (input.sources && (input.sources.size !== entries.size || [...entries].some((id) => !input.sources!.has(id)))) throw new ReadRefused("stale");
  checkBytes([...fields], limits);
  const { parts, kinds, values, trees, details, failed } = reply;
  return { reply: { parts, kinds, values, trees, details, failed }, fields };
}
