// RPH's lore port (`rp-harness/contract` `LorePort`) over RPE's lore: what RPH's `lore_read` and
// `lore_search` read, and what activated for a turn. A reader that plays no character (the lead, the
// GM) reads every entry, each marked with who may know it. A reader that plays a character reads as
// that character: only what that character may know, so that giving a character's agent the lore
// tools in its definition file shows it no more than its character would have. An ensemble's reader
// plays a group, never a character (plan 3.2.2 §2.1.6): it reads as all its members together, finding
// what at least one of them may know, each entry read marked with the members who may.
//
// With the index, every entry read carries the notes the story has written on it (its overlays on the
// path the read is at, each with the turn it was written on), as the lore map and a character's known lore do.

import { isDeepStrictEqual } from "node:util";
import type { AgentRef, LoreEntry, LoreHit, LorePort, LoreQuery, Scope } from "rp-harness/contract";
import { renderTemplate } from "rp-harness/helpers";
import type { LinesPart } from "../app/guidance";
import { admitted, checked, checkBytes, pack, type ReadBrief, type ReadLimits, readLimits, ReadRefused, type ToolReads } from "../app/workers/reads";
import type { Store } from "../store/store";
import { leavesOutSecrets } from "../engine/feed";
import type { NarratorView } from "../shared/narrator-view";
import { EntryNumbers } from "./ids";
import { LoreIndex } from "./indexing";
import { Lore, type LoreSources, type SearchRead } from "./lore";
import { storePath, storeWorlds, type LoreWorlds } from "./sources";

/** The members of the group a reader plays, by the cast's id and name, in the cast's order (none where no casting names it); null for a reader that plays no group. */
export type GroupMembers = (scope: Scope, reader: AgentRef, signal?: AbortSignal) => readonly { id: string; name: string }[] | null | Promise<readonly { id: string; name: string }[] | null>;

/** The chat's narrator secret view (`secrets.narrator.knowledge`, `secrets.narrator.secrets`) when `reader` is writing the telling; null otherwise. */
export type NarratorViewFor = (scope: Scope, reader: AgentRef, signal?: AbortSignal) => Promise<NarratorView | null>;

type Group = Awaited<ReturnType<GroupMembers>>;
type Reader = Pick<LoreIndex, "read" | "readAs"> & Partial<Pick<LoreIndex, "readAsNarrator">>;
interface Request {
  scope: Scope;
  ids: readonly string[];
  who: AgentRef;
  group: Group;
  view: NarratorView | null;
}

export interface LoreReadInput extends Request {
  brief: ReadBrief;
  sources: LoreSources;
  indexed: boolean;
}

interface CancellableLore extends LorePort {
  read(scope: Scope, ids: readonly string[], who: AgentRef, signal?: AbortSignal, purpose?: "tool" | "activation"): Promise<LoreEntry[]>;
  search(scope: Scope, query: LoreQuery, who: AgentRef, signal?: AbortSignal): Promise<LoreHit[]>;
  inRead(scope: Scope, ids: readonly string[], who: AgentRef, brief: ReadBrief, active: AbortSignal, purpose: "tool" | "activation" | "sources"): Promise<LoreEntry[]>;
}

export function lorePort(
  lore: Lore,
  index?: Reader,
  members?: GroupMembers,
  narratorView?: NarratorViewFor,
  reads?: ToolReads,
): CancellableLore {
  async function request(scope: Scope, ids: readonly string[], who: AgentRef, limits: ReadLimits, active?: AbortSignal): Promise<Request> {
    active?.throwIfAborted();
    checkBytes(ids, limits);
    const view = await narratorView?.(scope, who, active) ?? null;
    active?.throwIfAborted();
    const group = await members?.(scope, who, active) ?? null;
    active?.throwIfAborted();
    if (group && group.length > limits.readSources) throw new ReadRefused("oversized");
    const req = { scope, ids, who, view, group };
    checkBytes(req, limits);
    return { ...req, view: structuredClone(view), group: structuredClone(group) };
  }
  // A world's bound entries share its admission, deadline, snapshot mark and byte balance.
  const inRead: CancellableLore["inRead"] = async (scope, ids, who, brief, active, purpose) => {
    if (!reads) throw new ReadRefused("unavailable");
    if (purpose === "tool" && ids.length > brief.limits.perCall) throw new ReadRefused("oversized");
    const req = await request(scope, ids, who, brief.limits, active);
    if (!ids.length || req.group?.length === 0) return [];
    const restricted = req.group !== null || who.plays !== undefined || (req.view !== null && leavesOutSecrets(req.view));
    const sources = await lore.readSources(scope, ids, restricted, brief.limits, active);
    active.throwIfAborted();
    const input = { ...req, brief, sources, indexed: index !== undefined && purpose !== "sources" };
    const entries = checked(brief, await reads.workers.run("loreRead", pack(brief, input), [], { signal: active }), active);
    active.throwIfAborted();
    const current = await request(scope, ids, who, brief.limits, active);
    if (!isDeepStrictEqual(current.view, req.view) || !isDeepStrictEqual(current.group, req.group)) throw new ReadRefused("stale");
    return entries;
  };
  return {
    inRead,
    async read(scope, ids, who, signal, purpose = "tool") {
      if (!reads) {
        const limits = readLimits();
        if (purpose === "tool" && ids.length > limits.perCall) throw new ReadRefused("oversized");
        return readFor(lore, index ?? lore, await request(scope, ids, who, limits, signal), limits, signal);
      }
      return admitted(reads, scope, signal, (brief, active) => inRead(scope, ids, who, brief, active, purpose),
        who.job === undefined ? {} : { job: who.job });
    },
    async search(scope, query, who, signal) {
      const run = async (limits: ReadLimits, active: AbortSignal) => {
        active.throwIfAborted();
        if (query.sources && query.sources.length > limits.readSources) throw new ReadRefused("oversized");
        const remaining = limits.readBytes - checkBytes(query, limits);
        const budget: SearchRead = { signal: active, most: limits.readSources, perCall: limits.perCall, remaining, rows: new Map(), originals: new Map() };
        const { view, group } = await request(scope, [], who, limits, active);
        const search = (plays?: string) => view !== null && leavesOutSecrets(view)
          ? lore.searchAsNarrator(scope, query, view, plays, budget)
          : plays === undefined ? lore.search(scope, query, budget) : lore.searchAs(scope, plays, query, budget);
        const hits: LoreHit[][] = [];
        for (const plays of group === null ? [who.plays] : group.map((m) => m.id)) {
          active.throwIfAborted();
          const found = await search(plays);
          active.throwIfAborted();
          budget.remaining -= checkBytes(found, { readBytes: budget.remaining });
          hits.push(found);
          if (group && hits.length < group.length) await new Promise<void>((resolve) => setImmediate(resolve));
        }
        const current = await request(scope, [], who, limits, active);
        if (!isDeepStrictEqual(current.view, view) || !isDeepStrictEqual(current.group, group)) throw new ReadRefused("stale");
        return group === null ? hits[0]! : foundByAny(hits, Math.min(query.limit ?? limits.perCall, limits.perCall));
      };
      if (!reads) return run(readLimits(), signal ?? new AbortController().signal);
      return admitted(reads, scope, signal, (brief, active) => run(brief.limits, active),
        who.job === undefined ? {} : { job: who.job });
    },
    activated: (scope) => lore.activated(scope),
  };
}

/** Project one member at a time. Accumulate only distinct readings, keeping both the
 * source and revision of each, and preserve the caller's order and the cast's order. */
async function readFor(lore: Lore, reader: Reader, { scope, ids, who, view, group }: Request, limits: ReadLimits, signal?: AbortSignal): Promise<LoreEntry[]> {
  const read = (plays?: string) => {
    signal?.throwIfAborted();
    if (view !== null && leavesOutSecrets(view)) {
      return reader.readAsNarrator ? reader.readAsNarrator(scope, ids, view, plays) : lore.readAsNarrator(scope, ids, view, plays);
    }
    return plays === undefined ? reader.read(scope, ids) : reader.readAs(scope, plays, ids);
  };
  if (group === null) {
    const entries = await read(who.plays);
    signal?.throwIfAborted();
    checkBytes(entries, limits);
    return entries;
  }
  const byId = new Map<string, Map<string, { entry: LoreEntry; names: string[] }>>();
  let left = limits.readBytes;
  for (const member of group) {
    const entries = await read(member.id);
    signal?.throwIfAborted();
    const seen = new Set<string>();
    for (const entry of entries) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      const variants = byId.get(entry.id) ?? new Map<string, { entry: LoreEntry; names: string[] }>();
      byId.set(entry.id, variants);
      checkBytes(entry, limits);
      const key = JSON.stringify(entry);
      const same = variants.get(key);
      left -= Buffer.byteLength(member.name) + (same ? 0 : Buffer.byteLength(key));
      if (left < 0) throw new ReadRefused("oversized");
      if (same) same.names.push(member.name);
      else variants.set(key, { entry, names: [member.name] });
    }
  }
  const out: LoreEntry[] = [];
  for (const id of ids) {
    for (const { entry, names } of byId.get(id)?.values() ?? []) out.push({ ...entry, knowing: { by: "characters", names } });
  }
  checkBytes(out, limits);
  return out;
}

/** Run on the snapshot connection, with no access to host APIs or write queue. */
export async function projectLore(input: LoreReadInput, store: Store, castName: NonNullable<LoreWorlds["castName"]>): Promise<LoreEntry[]> {
  const { books, originals, rows, settings, lines } = input.sources;
  const writes = { run: async () => { throw new ReadRefused("unavailable"); } };
  const part: LinesPart | undefined = lines && {
    ...lines,
    line(name, fields) {
      const template = lines.lines.get(name);
      const given = Object.fromEntries(Object.entries(fields ?? {}).filter(([, value]) => value !== undefined));
      return template === undefined ? undefined : renderTemplate(template, { ...lines.header, ...given }, { path: lines.source.path }).text;
    },
  };
  const words = async () => part;
  const byId = new Map([...rows, ...originals].map((row) => [row.id, row]));
  const lore = new Lore({
    settings, readBatch: input.sources, lines: words, numbers: new EntryNumbers(store.db, writes), worlds: storeWorlds(store, castName),
    turns: { activated: async () => null },
    books: {
      attached: async () => books.map((book) => book.id),
      book: async (_, id) => books.find((book) => book.id === id) ?? null,
      entries: async (_, book) => rows.filter((row) => row.book === book),
      entry: async (_, id) => byId.get(id) ?? null,
    },
  });
  const notes = input.indexed ? storePath(store).overlays(input.scope.user, input.scope.chat, input.scope.turn) : [];
  const reader = input.indexed ? new LoreIndex({ lore, db: store.db, writes, path: { overlays: () => notes }, file: { folder: () => null, lines: words } }) : lore;
  return readFor(lore, reader, input, input.brief.limits);
}

/** What the members' searches found together, best first: each one's first hit, then each one's second, an entry once, at most `limit` where one is set. */
function foundByAny(found: readonly LoreHit[][], limit: number | undefined): LoreHit[] {
  const out: LoreHit[] = [];
  const seen = new Set<string>();
  const longest = Math.max(0, ...found.map((hits) => hits.length));
  for (let rank = 0; rank < longest; rank++) {
    for (const hits of found) {
      const hit = hits[rank];
      if (hit === undefined || seen.has(hit.id)) continue;
      seen.add(hit.id);
      out.push(hit);
    }
  }
  return limit === undefined ? out : out.slice(0, limit);
}
