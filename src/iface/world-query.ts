// world_query (§6.8) uses the same tool and rendering on a read-only store. The host resolves
// ledger aliases and live book revisions outside SQLite. A second pass must see the same sources.
import type { JsonObject } from "rp-harness/contracts";
import { admitted, checked, checkBytes, pack, type ReadBrief, ReadRefused, type ToolReads } from "../app/workers/reads";
import type { EntryNow, PlaceSourcesReader } from "../places/sources";
import { hashJson } from "../shared/hash";
import { timeDue } from "../store/due";
import type { Store } from "../store/store";
import { attachItemAdvice, itemAdvice } from "./apply";
import { isItemReviewer, reviewHead } from "./ops-things";
import { Reading, type ReadingCall } from "./reading";
import { reachable, realityNamed } from "./reality";
import { spotsOf, WORLD_QUERY } from "./fixed";
import { ANSWERS_PART, type Call, type EngineDeps, Reply } from "./kit";
import { MAP_LAYOUT } from "./map/layout";
import { gridMoves, MAP_ANSWERS, mapView, mapWording } from "./map";
import { stateScan } from "./search";
import { answerWords, TREE_PART, withReality, workerRead } from "./tools";

type Context = Pick<Call, "scope" | "agent" | "settings" | "wakingWindow" | "trial" | "callId" | "tool"> & Pick<ReadingCall, "agent">;
type Options = Pick<EngineDeps, "mapSettings" | "worldState" | "dueAhead" | "places" | "quests">;

export interface WorldQueryInput {
  brief: ReadBrief;
  familyTool?: string;
  context: Context;
  options: Options;
  args: JsonObject;
  bindings: boolean;
  holders: boolean;
  person: string | null;
  tokens: boolean;
  spots: Map<string, string | null>;
  texts: Map<string, string | undefined>;
  sources?: Map<string, EntryNow | null>;
  /** Host-only. A post-commit projection gets just the exact stored ids, never a fresh turn listing. */
  review?: { kind: "turn" } | { kind: "write"; ids: number[]; reality: string };
}

export type WorldQueryOutput = { entries: string[] } | {
  fields: Map<string, Record<string, unknown>>;
  advice?: NonNullable<Awaited<ReturnType<typeof itemAdvice>>>;
  reply: Pick<Reply, "parts" | "kinds" | "values" | "trees" | "details" | "failed">;
};

export async function queryAway(reads: ToolReads, args: JsonObject, call: Call, after?: { ids: number[]; reality: string; reply: Reply }, familyTool?: string): Promise<Reply> {
  const { scope, settings, wakingWindow, trial, callId, tool, deps } = call;
  const agent: ReadingCall["agent"] = call.agent;
  const name = typeof trial === "string" ? trial : trial === undefined ? wakingWindow : undefined;
  const version = { ...(name && { trial: name }), ...(agent.job && { job: agent.job }) };
  const result = await admitted(reads, scope, call.signal, async (brief, signal) => {
    if (deps.store.id !== scope.user) throw new ReadRefused("stale");
    if (scope.turn === undefined && !agent.job && !name) await deps.store.projections.ensureReady(scope.chat);
    const person = () => agent.plays && args.reality ? deps.person?.(scope, agent.plays) ?? null : null;
    const bound = person();
    checkBytes(args, brief.limits);
    const keys = familyTool ? [] : spotsOf(args, brief.limits.perCall);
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
    let review: WorldQueryInput["review"];
    if (reads.scope && scope.turn && !name && !call.forReader && isItemReviewer(call) && settings.itemAdviceChanges > 0) {
      if (after) review = { kind: "write", ids: after.ids, reality: after.reality };
      else if (args.at === "world" && !keys.length) {
        try {
          if (await deps.files.read("tools", "world_apply") !== undefined && await deps.files.read("tools", "item_merge") !== undefined) review = { kind: "turn" };
        } catch {
          signal.throwIfAborted();
        }
      }
    }
    if (after && !review) return after.reply;
    const { mapSettings, worldState, dueAhead, places, quests } = deps;
    const input: WorldQueryInput = {
      brief, args, spots, texts, ...(familyTool && { familyTool }), ...(review && { review }), person: bound, bindings: !!deps.placeSources, holders: !!deps.questHolders, tokens: !!deps.tokens,
      context: { scope, agent, settings, callId, tool, ...(wakingWindow !== undefined && { wakingWindow }), ...(trial !== undefined && { trial }) },
      options: { ...(mapSettings && { mapSettings }), ...(worldState && { worldState }), ...(dueAhead !== undefined && { dueAhead }), ...(places && { places }), ...(quests && { quests }) },
    };
    const run = async () => {
      signal.throwIfAborted();
      return checked(brief, await reads.workers.run("worldQuery", pack(brief, input), [], { signal }), signal);
    };
    let answer = await run();
    if ("entries" in answer) {
      if (!deps.placeSources) throw new ReadRefused("unavailable");
      if (deps.sourceEntries) {
        const entries = await deps.sourceEntries(scope, answer.entries, agent, brief, signal);
        input.sources = new Map(answer.entries.map((id) => [id, null]));
        for (const entry of entries) {
          const prior = input.sources.get(entry.id);
          const revision = entry.revision ?? hashJson([entry.title, entry.keys, entry.text]);
          if (prior === undefined || (prior && (prior.title !== entry.title || prior.revision !== revision))) throw new ReadRefused("stale");
          input.sources.set(entry.id, { title: entry.title, revision });
        }
      } else {
        input.sources = new Map();
        let left = brief.remaining;
        for (const id of answer.entries) {
          signal.throwIfAborted();
          const source = await deps.placeSources.entry({ user: scope.user, chat: scope.chat }, id);
          left -= checkBytes(source, { readBytes: left });
          input.sources.set(id, source);
        }
      }
      answer = await run();
      if ("entries" in answer) throw new ReadRefused("stale");
    }
    signal.throwIfAborted();
    if (bound !== person()) throw new ReadRefused("stale");
    return answer;
  }, version);
  call.signal.throwIfAborted();
  if (result instanceof Reply) return result;
  for (const [name, fields] of result.fields) call.lines.line(name, fields);
  const reply = after?.reply ?? Object.assign(call.reply(), result.reply);
  if (result.advice) attachItemAdvice(reply, result.advice);
  return reply;
}

/** On the reader thread. The only asynchronous dependencies are already in the request. */
export async function projectWorld(input: WorldQueryInput, store: Store,
  cast: Pick<EngineDeps, "person" | "questHolders">, bindings: NonNullable<PlaceSourcesReader["recordBindings"]>): Promise<WorldQueryOutput> {
  const { context, options, texts, args, spots, brief: { limits } } = input;
  if (context.agent.plays && args.reality && input.person !== (cast.person?.(context.scope, context.agent.plays) ?? null)) throw new ReadRefused("stale");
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
  const call: Call = {
    ...context, deps, tree: words.tree, signal: new AbortController().signal, lines, reply: () => new Reply(lines),
  };
  const spec = input.familyTool === undefined ? WORLD_QUERY : workerRead(input.familyTool);
  if (!spec || (input.familyTool && input.familyTool !== context.tool)) throw new ReadRefused("unavailable");
  const reply = input.review?.kind === "write" ? call.reply() : await withReality(spec).run(args, call);
  if (entries.size > limits.readSources) throw new ReadRefused("oversized");
  if (!input.sources && entries.size) return { entries: [...entries] };
  if (input.sources && (input.sources.size !== entries.size || [...entries].some((id) => !input.sources!.has(id)))) throw new ReadRefused("stale");
  const { parts, kinds, values, trees, details, failed } = reply;
  const output: WorldQueryOutput = { reply: { parts, kinds, values, trees, details, failed }, fields };
  if (input.review && !failed && isItemReviewer(call)) {
    const advice = await reviewItems(store, call, args, input.review);
    if (advice) output.advice = advice;
  }
  return output;
}

/** Read the tail by the existing (user, turn, ord) index inside this same guarded SQLite snapshot. */
async function reviewItems(store: Store, call: Call, args: JsonObject, review: NonNullable<WorldQueryInput["review"]>) {
  const reading = await Reading.of(call);
  if ("missing" in reading || !reading.turn || reading.fromTrial || (await reviewHead(call, reading.turn)) === undefined) return;
  const { turn } = reading;
  const named = review.kind === "write" ? review.reality : args.reality;
  let selected = reading;
  if (typeof named === "string" && named !== "") {
    const reality = realityNamed(reachable(reading.whole, call), named);
    if (Array.isArray(reality)) return;
    const other = reading.in(reality.id);
    if (!other) return;
    selected = other;
  }
  const limit = call.settings.itemAdviceChanges;
  const ids = review.kind === "write" ? review.ids : (await store.db.all<{ id: number }>(
    'SELECT id FROM change WHERE "user" = $1 AND turn = $2 ORDER BY ord DESC LIMIT $3',
    [call.scope.user, turn.id, limit],
  )).map(({ id }) => id).reverse();
  if (!ids.length || ids.length > limit) return;
  const rows = [];
  for (const id of ids) {
    const row = await call.deps.store.change(id);
    if (!row || row.turn !== turn.id) return;
    rows.push(row);
  }
  return await itemAdvice(call, selected, rows);
}
