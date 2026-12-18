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
import type { AgentRef, LoreEntry, LoreHit, LorePort, LoreQuery } from "../shared/host-contracts";
import type { Scope } from "rp-harness/contracts";
import { renderTemplate } from "rp-harness/helpers";
import type { LinesPart } from "../app/guidance";
import { admitted, beforeDisclosure, checked, checkBytes, checkRead, guardRead, pack, verifyRead, type BookFile, type ReadBrief, type ReadLimits, readLimits, ReadRefused, type ToolReads } from "../app/workers/reads";
import type { Store } from "../store/store";
import { leavesOutSecrets } from "../engine/feed";
import type { NarratorView } from "../shared/narrator-view";
import { EntryNumbers } from "./ids";
import { LoreIndex } from "./indexing";
import { Lore, type DocumentRow, type Ranked, type LoreSources, type SearchRead } from "./lore";
import { storePath, storeWorlds, type LoreBooks, type LoreWorlds } from "./sources";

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
  file?: BookFile;
}

export interface LoreSearchInput extends LoreReadInput {
  query: LoreQuery;
  mode: "words" | "documents" | "meaning";
  near?: readonly string[];
}
export type SearchOutput = { words: (Ranked[] | null)[] } | { documents: DocumentRow[] } | { meaning: LoreHit[][] };

type BooksFor = (user: string, brief: ReadBrief, signal: AbortSignal) =>
  ({ file: BookFile } | { books: LoreBooks; verify(): Promise<void> }) & { current(): boolean } | null;

interface CancellableLore extends LorePort {
  read(scope: Scope, ids: readonly string[], who: AgentRef, signal?: AbortSignal, purpose?: "tool" | "activation"): Promise<LoreEntry[]>;
  inRead(scope: Scope, ids: readonly string[], who: AgentRef, brief: ReadBrief, active: AbortSignal, purpose: "tool" | "activation" | "sources"): Promise<LoreEntry[]>;
}

export function lorePort(
  lore: Lore,
  index?: Reader,
  members?: GroupMembers,
  narratorView?: NarratorViewFor,
  reads?: ToolReads,
  booksFor?: BooksFor,
): CancellableLore {
  async function prepare(req: Request, brief: ReadBrief, active: AbortSignal, search: boolean): Promise<LoreReadInput> {
    const { scope, who, group, view, ids } = req;
    if (reads) await checkRead(brief, reads.store, scope);
    if (reads && scope.chat && scope.turn === undefined && !reads.store.projections.isCurrent(scope.user, scope.chat)) {
      await reads.store.projections.ensureReady(scope.user, scope.chat);
      active.throwIfAborted();
      await checkRead(brief, reads.store, scope);
    }
    const restricted = group !== null || who.plays !== undefined || (view !== null && leavesOutSecrets(view));
    const sources = await lore.readSources(scope, search ? null : ids, restricted, brief.limits, active, !!booksFor);
    active.throwIfAborted();
    const input: LoreReadInput = { ...req, brief, sources, indexed: !!index };
    if (sources.plan) {
      const source = booksFor?.(scope.user, brief, active);
      if (!source) throw new ReadRefused("unavailable");
      guardRead(brief, source.current);
      if ("file" in source) {
        if (source.file.user !== scope.user) throw new ReadRefused("stale");
        input.file = source.file;
      } else {
        const { only, named, restricted } = sources.plan;
        await lore.loadBooks(scope, sources, only, named, restricted, brief.limits, active, source.books);
        active.throwIfAborted();
        beforeDisclosure(brief, async () => {
          await source.verify();
          active.throwIfAborted();
          const now = await request(scope, ids, who, brief.limits, active);
          if (!isDeepStrictEqual(now, req)) throw new ReadRefused("stale");
          await lore.validateSources(scope, sources, active);
        });
      }
    }
    return input;
  }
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
    return structuredClone(req);
  }
  // A world's bound entries share its admission, deadline, snapshot mark and byte balance.
  const inRead: CancellableLore["inRead"] = async (scope, ids, who, brief, active, purpose) => {
    if (!reads) throw new ReadRefused("unavailable");
    if (purpose === "tool" && ids.length > brief.limits.perCall) throw new ReadRefused("oversized");
    const req = await request(scope, ids, who, brief.limits, active);
    if (!ids.length || req.group?.length === 0) return [];
    const input = await prepare(req, brief, active, false);
    if (purpose === "sources") input.indexed = false;
    const entries = checked(brief, await reads.workers.run("loreRead", pack(brief, input), [], { signal: active }), active);
    active.throwIfAborted();
    const current = await request(scope, ids, who, brief.limits, active);
    if (!isDeepStrictEqual(current, req)) throw new ReadRefused("stale");
    await lore.validateSources(scope, input.sources, active);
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
      return admitted(reads, scope, signal, async (brief, active) => {
        const { limits } = brief;
        if (query.sources && query.sources.length > limits.readSources) throw new ReadRefused("oversized");
        checkBytes(query, limits);
        const req = await request(scope, [], who, limits, active);
        if (req.group?.length === 0 || query.sources?.length === 0 || query.limit === 0) return [];
        const input = await prepare(req, brief, active, true);
        const limit = Math.min(limits.perCall, Math.max(0, Math.floor(query.limit ?? input.sources.settings.searchLimit)));
        if (!limit) return [];
        const project = async (mode: LoreSearchInput["mode"], near?: readonly string[]) => {
          active.throwIfAborted();
          const task: LoreSearchInput = { ...input, query, mode, ...(near && { near }) };
          return checked(brief, await reads.workers.run("loreSearch", pack(brief, task), [], { signal: active }), active);
        };
        const validate = async () => {
          const now = await request(scope, [], who, limits, active);
          if (!isDeepStrictEqual(now, req)) throw new ReadRefused("stale");
          await lore.validateSources(scope, input.sources, active);
          await checkRead(brief, reads.store, scope);
        };
        const ranked = await project("words");
        if (!("words" in ranked)) throw new ReadRefused("unavailable");
        await validate();
        const ids = await lore.number(scope, ranked.words.flatMap((rows) => rows ?? []), active);
        let n = 0;
        const hits = ranked.words.map((rows) => (rows ?? []).map(({ source, title, snippet }): LoreHit =>
          ({ id: ids[n++]!, source, title, snippet, how: "words" })));
        await checkRead(brief, reads.store, scope);
        if (ranked.words.some((rows) => rows && rows.length < limit)) {
          const near = await lore.nearest(scope, query.text, limit, async () => {
            await validate();
            const docs = await project("documents");
            await validate();
            if (!("documents" in docs)) throw new ReadRefused("unavailable");
            // Validate the remote catalogue before the configured meaning index sees it.
            await verifyRead(brief, active);
            await checkRead(brief, reads.store, scope);
            return docs.documents;
          }, active);
          active.throwIfAborted();
          if (near?.length) {
            if (near.length > limit) throw new ReadRefused("oversized");
            const more = await project("meaning", near);
            if (!("meaning" in more)) throw new ReadRefused("unavailable");
            for (const [i, list] of hits.entries()) {
              if (!ranked.words[i]) continue;
              const taken = new Set(list.map((hit) => hit.id));
              for (const hit of more.meaning[i] ?? []) if (list.length < limit && !taken.has(hit.id)) list.push(hit);
            }
          }
        }
        await validate();
        return req.group === null ? hits[0]! : foundByAny(hits, Math.min(query.limit ?? limits.perCall, limits.perCall));
      }, who.job === undefined ? {} : { job: who.job });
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
async function snapshotLore(input: LoreReadInput, store: Store, castName: NonNullable<LoreWorlds["castName"]>, host?: LoreBooks) {
  const { plan } = input.sources;
  const writes = { run: async () => { throw new ReadRefused("unavailable"); } };
  const numbers = new EntryNumbers(store.db, writes);
  const worlds = storeWorlds(store, castName);
  if (plan && input.file) {
    if (!host) throw new ReadRefused("unavailable");
    const source = new Lore({ books: host, worlds, numbers, turns: { activated: async () => null, generation: async () => plan.generation } });
    const limits = { ...input.brief.limits, readBytes: input.brief.remaining };
    await source.loadBooks(input.scope, input.sources, plan.only, plan.named, plan.restricted, limits, new AbortController().signal);
  }
  const { books, originals, rows, settings, lines } = input.sources;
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
    settings, readBatch: input.sources, lines: words, numbers, worlds,
    turns: { activated: async () => null },
    books: {
      attached: async () => books.map((book) => book.id),
      book: async (_, id) => books.find((book) => book.id === id) ?? null,
      entries: async (_, book) => rows.filter((row) => row.book === book),
      entry: async (_, id) => byId.get(id) ?? null,
    },
  });
  return { lore, words, writes };
}

export async function projectSearch(input: LoreSearchInput, store: Store, castName: NonNullable<LoreWorlds["castName"]>, host?: LoreBooks): Promise<SearchOutput> {
  const { lore } = await snapshotLore(input, store, castName, host);
  const { scope, group, who, query, brief, view, sources } = input;
  const read: SearchRead = {
    signal: new AbortController().signal, remaining: brief.remaining, most: brief.limits.readSources, perCall: brief.limits.perCall,
    books: sources.books, rows: new Map(), originals: new Map(),
  };
  for (const book of sources.books) read.rows.set(book.id, []);
  for (const row of sources.rows) read.rows.get(row.book)!.push(row);
  if (input.mode === "documents") return { documents: await lore.documents(scope, read) };
  const words: (Ranked[] | null)[] = [];
  const meaning: LoreHit[][] = [];
  let left = brief.remaining;
  for (const plays of group === null ? [who.plays] : group.map((m) => m.id)) {
    if (input.mode === "meaning") {
      const hits = await lore.semanticHits(scope, query, input.near ?? [], plays, view ?? undefined);
      left -= checkBytes(hits, { readBytes: left });
      meaning.push(hits);
    } else {
      const hits = (await lore.rank(scope, query, plays, view ?? undefined, read))?.ranked ?? null;
      left -= checkBytes(hits, { readBytes: left });
      words.push(hits);
    }
  }
  return input.mode === "meaning" ? { meaning } : { words };
}

export async function projectLore(input: LoreReadInput, store: Store, castName: NonNullable<LoreWorlds["castName"]>, host?: LoreBooks): Promise<LoreEntry[]> {
  const { lore, words, writes } = await snapshotLore(input, store, castName, host);
  const notes = input.indexed ? await storePath(store).overlays(input.scope.user, input.scope.chat, input.scope.turn) : [];
  const reader = input.indexed ? new LoreIndex({ lore, db: store.db, writes, path: { overlays: async () => notes }, file: { folder: () => null, lines: words } }) : lore;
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
