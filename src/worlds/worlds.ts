// World storage and revisions (DESIGN §4.1, ARCHITECTURE §3.1; PlanChatUI-B1).
//
// A world is four kinds of file, as today's world store has always named them:
//
//   index.json      WorldIndex
//   rev/<rev>.json  one immutable document per revision (rev = hashJson)
//   draft.json      the editors' working copy: { base, doc, version }
//   history.json    how each revision became head: { v: 1, notes }
//
// Where they are kept is the backing's (`backing.ts`): his worlds are kept once, in the store's own table, each draft write made on
// the version it was read at; a folder of files by path is how today's side kept them, and the migration still reads that way.
// Revisions read are cached in a bounded LRU; an open chat also pins the revisions its ledger references, so the ledger's
// synchronous `worlds(revision)` lookup never misses. Requests are handled concurrently, so every write of one world (its draft,
// a commit, an install, its index, its deletion) waits for the one before it (DESIGN §23): two writers that read the same draft
// would otherwise each write it back without the other's change.

import { hashJson } from "../shared/hash";
import type { RevisionId, UserId, WorldId } from "../shared/ids";
import { pathSafe } from "../shared/ids";
import type { ChatRun } from "../shared/ledger";
import type { JsonValue } from "../shared/json";
import { hasOwn, isRecord, safeKey, shareAlike } from "../shared/json";
import { applyPatch, isPrototypeKey, jsonEqual, measure, parsePointer, PatchError, readOp } from "../shared/json-patch";
import type { EditorAnswer, EditorRequest, WorldCollection, WorldPart } from "../shared/world";
import type { JsonPatchOp } from "../shared/json-patch";
import type { LintIssue } from "../shared/lint";
import type { RevisionNote, RulesetDef, WorldDoc, WorldIndex } from "../shared/world";
import { DEFAULT_PLACE_CAPS, DEFAULT_SPAWN_CAP, EXPORT_FORMAT, WORLD_FORMAT } from "../shared/world";
import { WORLD_MINDS_KEYS, type WorldMindsConfig } from "../shared/minds";
import { narratorViewOf } from "../shared/narrator-view";
import { loreBooksOf, lorePinsOf, loreSourceOf } from "../shared/lore";
import { DEFAULT_ROUTINE_SETTINGS, routineSettingsOf, routineSettingsProblems, routineShapeProblems } from "../shared/routines";
import { needsSettingsOf, needsSettingsProblems, storedNeedsSettings } from "../shared/needs";
import { sectionTemplatesProblem } from "../shared/sections";
import { currencyOf, isWorldDoc, lintWorld, macrosIn, migrateWorld, newBlankWorld, shapeIssues, stamped } from "../engine/authoring";
import { timeZoneExists } from "../shared/clock-zones";
import { compileMaps } from "../shared/maps";
import { storedMapSettings } from "../shared/map-settings";
import type { Registry } from "../engine/registry-impl";
import { shippedVersion } from "../engine/table-updates";
import type { StarterTable } from "../shared/tables";
import type { HostPort } from "../shared/host";
import { hostBacking, type WorldBacking } from "./backing";
import { WORLD_LIMIT_DEFAULTS, type WorldLimits } from "./limits";
import { applyProfile, profileChoices, profileOf } from "../shared/profiles/index";
import { say } from "../shared/lines";

interface Draft {
  base: RevisionId | null;
  doc: WorldDoc;
  /** The working copy's version (DESIGN §23): the stored draft's, or the world's count while none is stored. */
  version: number;
}

/** A world's working copy as the editors and `lre.draft.changed` name it. */
export interface DraftState {
  version: number;
  stored: boolean;
  base: RevisionId | null;
}

/** Told when a request changes a world's working copy, as soon as the change is durable (a later step may still fail). */
export type DraftNotice = (worldId: WorldId, state: DraftState) => void;

/** An editor operation's answer: the draft as it stands after it. */
export type EditorResult = EditorAnswer;

/** What made a revision the head, as the world's history keeps it. */
export type HeadSource = RevisionNote["source"];

const HEAD_SOURCES: Record<HeadSource, true> = { create: true, build: true, agent: true, import: true };

/**
 * What a patch may not change: the world's identity and format, the engine version that wrote it,
 * the pins (the store keeps the table pins itself) and the suppressed sources.
 */
const PATCH_PROTECTED = ["id", "format", "engineVersion", "pins", "suppressed"] as const;

/** Every part `set` writes: any other name is refused, so a set never reaches the rest of the document. */
const WORLD_PARTS: Record<WorldPart, true> = { calendar: true, realism: true, time: true, meta: true, tiers: true, ruleset: true, loreIndex: true, minds: true, lorePins: true, routineSettings: true, needs: true };

export class WorldError extends Error {
  constructor(
    readonly code: "not_found" | "conflict" | "validation" | "bad_request",
    message: string,
    readonly lint: LintIssue[] = [],
  ) {
    super(message);
    this.name = "WorldError";
  }
}

/**
 * A write made on a draft version that is not the draft's now (DESIGN §23): nothing was written, and the draft as it now stands
 * is the answer, so the writer can read what moved and write again.
 */
export class DraftMoved extends WorldError {
  constructor(
    message: string,
    readonly current: EditorResult,
  ) {
    super("conflict", message);
    this.name = "DraftMoved";
  }
}

/**
 * Each lore entry of `doc` that is a copy of a World Info entry (`source.kind: "book"`, which only an
 * earlier build wrote), by id: the entry it copies, as `bookId/entryId`. LRE reads World Info live, so
 * an edit may keep or remove such a copy but never make one (`apply`).
 */
function bookCopies(doc: WorldDoc): Map<string, string> {
  return new Map(
    Object.entries(doc.lore).flatMap(([id, entry]) => {
      const source = loreSourceOf(entry.source);
      return source.kind === "book" ? [[id, `${source.bookId}/${source.entryId}`] as const] : [];
    }),
  );
}

/** Every world collection the editors write (a stored or requested name is checked against it). */
export const WORLD_COLLECTIONS: Record<WorldCollection, true> = {
  kinds: true,
  relations: true,
  entities: true,
  places: true,
  routes: true,
  grids: true,
  maps: true,
  rules: true,
  actions: true,
  checks: true,
  schedules: true,
  tracks: true,
  tables: true,
  sections: true,
  steps: true,
  packs: true,
  lore: true,
  classifications: true,
  routines: true,
};

/** A world id that names a world and could reach no other (a folder, a row): else the request is refused. */
function checkWorld(world: WorldId): WorldId {
  if (!pathSafe(world)) throw new WorldError("bad_request", "invalid world id");
  return world;
}

function checkRevision(revision: RevisionId): RevisionId {
  if (!pathSafe(revision)) throw new WorldError("bad_request", "invalid revision");
  return revision;
}

/**
 * Loaded revisions are kept across chats, least recently used first (`worlds.revisionsHeld` of them, 8 by default). A revision is
 * several MB once parsed (a 1.7 MB world is ~7 MB), so few are kept; an open chat pins the ones its ledger references, so
 * eviction never breaks a fold, and a revision evicted while a chat still pins it is found again (`alive`) rather than read a
 * second time. Each revision read holds the parts it has alike with the world's revision read before it as that one's own
 * (`shareAlike`), so a chat Upgraded through many revisions pins about one world's worth, not one for each.
 */
export class WorldStore {
  /**
   * Loaded revisions by `user \0 world \0 revision` (a bare revision key would let one
   * user's request read another's cached world). Least recently used first; an entry is never replaced.
   */
  private readonly revisions = new Map<string, WorldDoc>();
  /** Each world's writes in turn, by `user \0 world`: the settling of the last one queued. */
  private readonly writes = new Map<string, Promise<void>>();
  /** The revision of each world read last, by `user \0 world`, whose parts the next one read shares. */
  private readonly lastRead = new Map<string, WeakRef<WorldDoc>>();

  private readonly backing: WorldBacking;
  /** How many revisions are held loaded, as the limits last read said. */
  private cap = WORLD_LIMIT_DEFAULTS.revisionsHeld;

  /**
   * `host` is where the worlds are kept: a backing (the store's table, `storeBacking`), or the host's storage as today's side keeps
   * them, which the migration reads. `limits` is read at each write: the settings `worlds.*`, today's values by default.
   */
  constructor(
    host: HostPort | WorldBacking,
    private readonly registry: Registry,
    /** The starter worlds' own tables, whose newer versions Data updates offers a world made from one. */
    private readonly starters: readonly StarterTable[] = [],
    private readonly limits: () => WorldLimits | Promise<WorldLimits> = () => WORLD_LIMIT_DEFAULTS,
  ) {
    this.backing = "storage" in host ? hostBacking(host) : host;
  }

  /** The limits in force now; the revisions held follow them. */
  private async lim(): Promise<WorldLimits> {
    const now = await this.limits();
    this.cap = now.revisionsHeld;
    return now;
  }

  /** Runs `work` once the world's earlier writes have settled, whatever became of them. */
  private async serial<T>(userId: UserId, worldId: WorldId, work: () => Promise<T>): Promise<T> {
    const key = `${userId}\u0000${worldId}`;
    const run = (this.writes.get(key) ?? Promise.resolve()).then(work);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.writes.set(key, settled);
    try {
      return await run;
    } finally {
      if (this.writes.get(key) === settled) this.writes.delete(key);
    }
  }

  private static key(userId: UserId, worldId: WorldId, revision: RevisionId): string {
    return `${userId}\u0000${worldId}\u0000${revision}`;
  }

  /** Revisions evicted from `revisions` that something (an open chat's pins) still holds: one object per revision, never two. */
  private readonly alive = new Map<string, WeakRef<WorldDoc>>();
  private readonly gone = new FinalizationRegistry<string>((key) => {
    if (this.alive.get(key)?.deref() === undefined) this.alive.delete(key);
  });

  private remember(key: string, doc: WorldDoc): void {
    if (this.revisions.has(key)) return;
    this.revisions.set(key, doc);
    while (this.revisions.size > this.cap) {
      const oldest = this.revisions.entries().next();
      if (oldest.done) break;
      const [evicted, held] = oldest.value;
      this.revisions.delete(evicted);
      this.alive.set(evicted, new WeakRef(held));
      this.gone.register(held, evicted);
    }
  }

  /** The user's cached revision of the world, if loaded (and still held, when evicted). */
  cached(userId: UserId, worldId: WorldId, revision: RevisionId): WorldDoc | undefined {
    const key = WorldStore.key(userId, worldId, revision);
    const doc = this.revisions.get(key) ?? this.alive.get(key)?.deref();
    if (doc) {
      this.revisions.delete(key);
      this.alive.delete(key);
      this.remember(key, doc);
    }
    return doc;
  }

  /** How many revisions are kept loaded, and how many evicted ones something still holds (diagnostics, tests). */
  loaded(): { kept: number; held: number } {
    return { kept: this.revisions.size, held: [...this.alive.values()].filter((ref) => ref.deref() !== undefined).length };
  }

  async index(worldId: WorldId, userId: UserId): Promise<WorldIndex | null> {
    return WorldStore.indexOf(worldId, await this.backing.read(userId, checkWorld(worldId), "index.json"));
  }
  static indexOf(worldId: WorldId, text: string | null): WorldIndex | null {
    const raw: unknown = text && JSON.parse(text);
    if (!isRecord(raw) || typeof raw.head !== "string") return null;
    const draftVersion = typeof raw.draftVersion === "number" && Number.isSafeInteger(raw.draftVersion) && raw.draftVersion > 0 ? raw.draftVersion : 0;
    return {
      id: worldId,
      name: typeof raw.name === "string" ? raw.name : worldId,
      head: raw.head,
      loreBookId: typeof raw.loreBookId === "string" ? raw.loreBookId : null,
      revisions: Array.isArray(raw.revisions) ? raw.revisions.filter((r): r is string => typeof r === "string") : [raw.head],
      ...(draftVersion > 0 ? { draftVersion } : {}),
    };
  }
  async list(userId: UserId): Promise<WorldIndex[]> {
    const out: WorldIndex[] = [];
    for (const id of await this.backing.worlds(userId)) {
      const index = await this.index(id, userId);
      if (index) out.push(index);
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** How each of the world's revisions became head, oldest first (DESIGN §23); kept beside the index, so reading the index never reads it. */
  async history(worldId: WorldId, userId: UserId): Promise<RevisionNote[]> {
    const text = await this.backing.read(userId, checkWorld(worldId), "history.json");
    if (text === null) return [];
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      await this.backing.setAside(userId, worldId, "history.json", `world ${worldId} history`, "unreadable");
      return [];
    }
    if (!isRecord(raw) || !Array.isArray(raw.notes)) {
      await this.backing.setAside(userId, worldId, "history.json", `world ${worldId} history`, "malformed");
      return [];
    }
    return raw.notes.filter(isRevisionNote);
  }

  private async revision(worldId: WorldId, revision: RevisionId, userId: UserId): Promise<WorldDoc> {
    const known = this.cached(userId, worldId, revision);
    if (known) return known;
    await this.lim();
    const text = await this.backing.read(userId, checkWorld(worldId), `rev/${checkRevision(revision)}.json`);
    const raw = text === null ? null : (JSON.parse(text) as unknown);
    if (!isWorldDoc(raw)) throw new WorldError("not_found", `revision ${revision} of ${worldId} not found`);
    const at = `${userId}\u0000${worldId}`;
    const before = this.lastRead.get(at)?.deref();
    const doc = before ? shareAlike(migrateWorld(raw), before) : migrateWorld(raw);
    this.lastRead.set(at, new WeakRef(doc));
    this.remember(WorldStore.key(userId, worldId, revision), doc);
    return doc;
  }

  /** A revision the world's index lists (its head by default); any other is not found. */
  async get(worldId: WorldId, userId: UserId, revision?: RevisionId): Promise<{ world: WorldDoc; revision: RevisionId }> {
    const index = await this.index(worldId, userId);
    if (!index) throw new WorldError("not_found", `world ${worldId} not found`);
    const rev = revision ?? index.head;
    if (!index.revisions.includes(rev)) throw new WorldError("not_found", `revision ${rev} of ${worldId} not found`);
    return { world: await this.revision(worldId, rev, userId), revision: rev };
  }

  /** Each of `revisions` the world's index lists and that reads, in order, its index read once (a chat's pins); the rest left out. */
  async getMany(worldId: WorldId, userId: UserId, revisions: Iterable<RevisionId>): Promise<Map<RevisionId, WorldDoc>> {
    const out = new Map<RevisionId, WorldDoc>();
    const index = await this.index(worldId, userId);
    if (!index) return out;
    for (const rev of revisions) {
      if (!index.revisions.includes(rev)) continue;
      try {
        out.set(rev, await this.revision(worldId, rev, userId));
      } catch {
        // Unreadable: left out, as one the index doesn't list is.
      }
    }
    return out;
  }

  /** Whether `revision` is one of this world's revisions (an Upgrade target). */
  async hasRevision(worldId: WorldId, revision: RevisionId, userId: UserId): Promise<boolean> {
    return (await this.index(worldId, userId))?.revisions.includes(revision) ?? false;
  }

  /**
   * Writes a document as a new revision and moves the head to it. A head that changes goes into the
   * world's history with what made it head (DESIGN §23); committing the head as it is adds nothing.
   * The working copy takes the next version when a draft is `dropped` (at that draft's version) or
   * the head moves under no draft, so no version names two states of it.
   */
  private async commitDoc(doc: WorldDoc, userId: UserId, loreBookId: string | null, made: { source: HeadSource; note?: string; dropped?: number; madeOn?: number }): Promise<{ revision: RevisionId; lint: LintIssue[]; count: number; moved: boolean }> {
    await this.lim();
    const issues = lintWorld(doc, this.registry);
    if (issues.some((i) => i.severity === "error")) throw new WorldError("validation", "the world has errors", issues);
    const written = stamped(doc);
    let rev: RevisionId;
    try {
      rev = hashJson(written);
    } catch (error) {
      // A document stored before writes were held to the depth limit can nest past what hashing allows.
      throw new WorldError("validation", `the world can't be committed: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.remember(WorldStore.key(userId, doc.id, rev), written);
    const index = await this.index(doc.id, userId);
    const revisions = index ? [...index.revisions.filter((r) => r !== rev), rev] : [rev];
    const moved = index?.head !== rev;
    const prior = index?.draftVersion ?? 0;
    const count = made.dropped !== undefined ? Math.max(prior, made.dropped) + 1 : index && moved ? prior + 1 : prior;
    const note: RevisionNote | null = moved ? { revision: rev, at: Date.now(), source: made.source, ...(made.note !== undefined ? { note: made.note } : {}) } : null;
    const history = note === null ? null : JSON.stringify({ v: 1, notes: [...(await this.history(doc.id, userId)), note] });
    const body = { id: doc.id, name: doc.name, head: rev, loreBookId: index?.loreBookId ?? loreBookId, revisions, ...(count > 0 ? { draftVersion: count } : {}) };
    const landed = await this.backing.commit(userId, doc.id, { revision: rev, document: JSON.stringify(written), index: JSON.stringify(body), note, history, dropDraft: made.dropped !== undefined, ...(made.madeOn !== undefined ? { madeOn: made.madeOn } : {}) });
    if (!landed) throw await this.moved(doc.id, userId, "review it and commit again");
    return { revision: rev, lint: issues, count, moved };
  }

  /** A new world, from a template or blank; `source` is what its history says made it. */
  async create(name: string, template: WorldDoc | null, userId: UserId, source: "create" | "import" = "create"): Promise<{ world: WorldDoc; revision: RevisionId }> {
    const id = `w_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const doc: WorldDoc = template ? migrateWorld({ ...structuredClone(template), id, name }) : newBlankWorld(id, name, this.registry);
    const made = await this.commitDoc(doc, userId, null, { source });
    return { world: doc, revision: made.revision };
  }

  async setLoreBook(worldId: WorldId, bookId: string, userId: UserId): Promise<void> {
    await this.serial(userId, worldId, async () => {
      const index = await this.index(worldId, userId);
      if (!index) throw new WorldError("not_found", `world ${worldId} not found`);
      await this.backing.write(userId, worldId, "index.json", JSON.stringify({ ...index, loreBookId: bookId }));
    });
  }

  async remove(worldId: WorldId, userId: UserId): Promise<void> {
    await this.serial(userId, worldId, () => this.backing.remove(userId, checkWorld(worldId)));
  }

  /**
   * The stored draft, not yet migrated, unless it was dropped: a draft at or below the world's
   * count is one a discard or commit counted, then failed to remove (DESIGN §23). A draft stored
   * before drafts had versions is a new draft, one write in.
   */
  private async storedDraft(index: WorldIndex, userId: UserId): Promise<Draft | null> {
    const text = await this.backing.read(userId, index.id, "draft.json");
    const raw = text === null ? null : (JSON.parse(text) as unknown);
    if (!isRecord(raw) || !isWorldDoc(raw.doc)) return null;
    const count = index.draftVersion ?? 0;
    const version = typeof raw.version === "number" && Number.isSafeInteger(raw.version) && raw.version > 0 ? raw.version : count + 1;
    return version > count ? { base: typeof raw.base === "string" ? raw.base : null, doc: raw.doc, version } : null;
  }

  private async draft(worldId: WorldId, userId: UserId): Promise<Draft & { stored: boolean; head: RevisionId }> {
    const index = await this.index(worldId, userId);
    if (!index) throw new WorldError("not_found", `world ${worldId} not found`);
    const stored = await this.storedDraft(index, userId);
    if (stored) return { ...stored, doc: migrateWorld(stored.doc), stored: true, head: index.head };
    return { base: index.head, doc: structuredClone(await this.revision(worldId, index.head, userId)), version: index.draftVersion ?? 0, stored: false, head: index.head };
  }

  /** The world as Build sees it: the stored draft, else the head. For previews; nothing is written. */
  async working(worldId: WorldId, userId: UserId): Promise<WorldDoc> {
    return (await this.draft(worldId, userId)).doc;
  }

  /** `working`, with what says which draft it is: its head and, for a stored draft, its version; the same while the draft doesn't change. */
  async workingAt(worldId: WorldId, userId: UserId): Promise<{ doc: WorldDoc; at: string }> {
    const draft = await this.draft(worldId, userId);
    return { doc: draft.doc, at: `${draft.head}\u0000${draft.stored ? draft.version : ""}` };
  }

  /**
   * One editor operation on the draft, in turn with the world's other writes. `base` must match the
   * draft's base, and `version`, when sent, the working copy's (else `conflict`); `get` ignores both,
   * `discard` the base. A place, grid or route a map made (`map`) is edited in its map, so a write
   * to one is refused; after a collection write or a patch the maps compile again, so the draft
   * always carries what its maps make, and each table the write changed is pinned at its revision.
   * A write the engine can't read back is refused before anything is written. `changed` hears of
   * the change once it is durable.
   */
  async edit(request: EditorRequest, userId: UserId, changed?: DraftNotice): Promise<EditorResult> {
    return this.serial(userId, request.worldId, async () => this.apply(request, await this.draft(request.worldId, userId), userId, changed));
  }

  /**
   * An editor write worked out from the draft as it stands once the world's earlier writes have
   * landed, so what it reads there (a lore save's free id) still holds when it writes.
   */
  async editFrom(worldId: WorldId, userId: UserId, write: (draft: WorldDoc) => EditorRequest, changed?: DraftNotice): Promise<EditorResult> {
    return this.serial(userId, worldId, async () => {
      const draft = await this.draft(worldId, userId);
      return this.apply({ ...write(draft.doc), worldId }, draft, userId, changed);
    });
  }

  private async apply(request: EditorRequest, draft: Draft & { stored: boolean; head: RevisionId }, userId: UserId, changed?: DraftNotice): Promise<EditorResult> {
    const worldId = request.worldId;
    const limits = await this.lim();
    const current = (): EditorResult => ({ draft: draft.doc, lint: lintWorld(draft.doc, this.registry), base: draft.base, stored: draft.stored, version: draft.version });
    if (request.op === "get") return current();
    // A writer names the version it read (DESIGN §23); a request without one isn't checked here, though the write itself is made on the version this read found.
    if (request.version !== undefined && request.version !== draft.version) throw new DraftMoved(`the draft changed since you read it (it is at version ${draft.version} now); reload and retry`, current());
    if (request.op === "discard") {
      if (!draft.stored) return current();
      const dropped = await this.backing.dropDraft(userId, worldId, draft.version);
      if (!dropped.done) throw await this.moved(worldId, userId, "reload and retry");
      const count = dropped.version;
      const head = structuredClone(await this.revision(worldId, draft.head, userId));
      changed?.(worldId, { version: count, stored: false, base: draft.head });
      return { draft: head, lint: lintWorld(head, this.registry), base: draft.head, stored: false, version: count };
    }
    if (request.base !== null && request.base !== draft.base) throw new WorldError("conflict", "the world changed; reload and retry");
    // The copies of World Info entries the draft holds before the edit, which an edit may keep as they are (see `bookCopies`).
    const copies = bookCopies(draft.doc);
    let doc = draft.doc;
    let base = draft.base;
    let lint: LintIssue[];
    if (request.op === "patch") {
      const patched = this.patched(draft.doc, request.ops, limits);
      // A patch that changes nothing (only tests, say) writes nothing.
      if (jsonEqual(patched.doc, draft.doc)) return { draft: draft.doc, lint: patched.lint, base: draft.base, stored: draft.stored, version: draft.version };
      doc = patched.doc;
      lint = patched.lint;
    } else {
      let what: string;
      if (request.op === "set") {
        if (!hasOwn(WORLD_PARTS, request.part)) throw new WorldError("bad_request", `unknown part ${String(request.part)}`);
        if (typeof measure(request.value, { size: Number.MAX_SAFE_INTEGER, depth: limits.depth - 1 }) === "string") throw new WorldError("bad_request", `the ${request.part} part nests deeper than ${limits.depth - 1} levels (worlds.maxDepth)`);
        what = `the ${request.part} part`;
        setPart(doc, request.part, request.value);
      } else if (request.op === "profile") {
        // A ruleset profile (DESIGN §11) in one write, read against the packs' kinds as Build previewed it; the tables it brings are pinned, as any table write's are.
        const profile = profileOf(request.profile);
        if (!profile) throw new WorldError("bad_request", `unknown profile ${String(request.profile)}`);
        what = `the ${request.profile} profile`;
        const tables = { ...doc.tables };
        doc = applyProfile(doc, profile, Object.fromEntries(this.registry.kinds), profileChoices(request.choices));
        repinTables(tables, doc);
      } else if (request.op === "restore") {
        // A copy of the revision whose base stays the head: committing it makes that content head again.
        if (typeof request.revision !== "string") throw new WorldError("bad_request", "restore names one of the world's revisions");
        what = `revision ${request.revision}`;
        doc = structuredClone((await this.get(worldId, userId, request.revision)).world);
        base = draft.head;
      } else if (request.op === "shipped") {
        // Data updates (DESIGN §9.2): the version this build ships of each named table, in place of the draft's copy or beside the rest, pinned as any table write is: the starter's own where the copy came from it (`shippedVersion`), else the packs'.
        const ids: unknown = request.tables;
        if (!Array.isArray(ids) || ids.length === 0) throw new WorldError("bad_request", "shipped names the data tables to take");
        const taken = ids.map((id) => {
          const table = typeof id === "string" ? shippedVersion(doc, this.registry.tables, this.starters, id) : null;
          if (!table) throw new WorldError("bad_request", `${String(id)} is no data table this build ships`);
          return table;
        });
        const collection = collectionOf(doc, "tables");
        // Taking what the draft holds already writes nothing, as a patch that changes nothing doesn't.
        if (taken.every((table) => jsonEqual(collection[table.id], table))) return { draft: draft.doc, lint: lintWorld(draft.doc, this.registry), base: draft.base, stored: draft.stored, version: draft.version };
        what = taken.length === 1 ? `the shipped table ${taken[0]?.id ?? ""}` : "the shipped tables";
        const tables = { ...doc.tables };
        for (const table of taken) collection[table.id] = structuredClone(table) as unknown as JsonValue;
        repinTables(tables, doc);
      } else if (request.op === "put" || request.op === "remove") {
        if (!hasOwn(WORLD_COLLECTIONS, request.collection)) throw new WorldError("bad_request", `unknown collection ${request.collection}`);
        if (!safeKey(request.id)) throw new WorldError("bad_request", "not a valid id");
        const collection = collectionOf(doc, request.collection);
        const current = hasOwn(collection, request.id) ? collection[request.id] : undefined;
        const owner = isRecord(current) && typeof current.map === "string" ? current.map : null;
        if (owner !== null) throw new WorldError("bad_request", `${request.collection} ${request.id} is drawn by the map ${owner}; edit it there`);
        if (request.op === "put" && request.collection !== "maps" && isRecord(request.value) && request.value.map !== undefined) throw new WorldError("bad_request", "only a map marks what it draws (map)");
        if (request.op === "put" && typeof measure(request.value, { size: Number.MAX_SAFE_INTEGER, depth: limits.depth - 2 }) === "string") throw new WorldError("bad_request", `${request.collection} ${request.id} nests deeper than ${limits.depth - 2} levels (worlds.maxDepth)`);
        if (request.op === "put" && request.collection === "routines") {
          const problem = routineProblem(request.id, request.value);
          if (problem !== null) throw new WorldError("bad_request", problem);
        }
        if (request.op === "put" && request.collection === "places" && isRecord(request.value)) {
          const problem = zoneProblem(`places ${request.id}`, request.value.timeZone, isRecord(current) ? current.timeZone : undefined, true);
          if (problem !== null) throw new WorldError("bad_request", problem);
        }
        what = `${request.collection} ${request.id}`;
        const tables = request.collection === "tables" ? { ...doc.tables } : null;
        // A new item written without its id takes its key, so the id isn't typed twice.
        if (request.op === "put") collection[request.id] = current === undefined ? keyed(request.collection, request.id, request.value) : request.value;
        else delete collection[request.id];
        try {
          doc = compileMaps(doc);
        } catch (error) {
          throw unreadable(what, error);
        }
        if (tables) repinTables(tables, doc);
      } else throw new WorldError("bad_request", "unknown editor operation");
      try {
        lint = lintWorld(doc, this.registry);
      } catch (error) {
        throw unreadable(what, error);
      }
    }
    if (request.op !== "restore") {
      const copy = [...bookCopies(doc)].find(([id, entry]) => copies.get(id) !== entry);
      if (copy) throw new WorldError("bad_request", `lore ${copy[0]} would copy the World Info entry ${copy[1]}: LumiRPEngine reads World Info live, so a copy is never read. Pin the book entry instead (lorePins), or write the lore as the world's own, with no book source.`);
    }
    const version = draft.version + 1;
    const written = await this.backing.writeDraft(userId, worldId, JSON.stringify({ base, doc, version }), draft.version);
    if (!written.done) throw await this.moved(worldId, userId, "reload and retry");
    changed?.(worldId, { version, stored: true, base });
    return { draft: doc, lint, base, stored: true, version };
  }

  /** A write found the draft at another version than the one it read: what is there now, as the answer, with nothing of the write kept. */
  private async moved(worldId: WorldId, userId: UserId, then: string): Promise<DraftMoved> {
    const now = await this.draft(worldId, userId);
    return new DraftMoved(`the draft changed since you read it (it is at version ${now.version} now); ${then}`, { draft: now.doc, lint: lintWorld(now.doc, this.registry), base: now.base, stored: now.stored, version: now.version });
  }

  /**
   * The draft with an RFC 6902 patch applied to a copy of it (DESIGN §23), all of it or none. It may
   * carry at most `worlds.maxPatchOps` operations, bring in at most `worlds.maxPatchChars` characters of JSON, nest
   * the document no deeper than `worlds.maxDepth`, name no prototype key, give no collection item an id
   * `safeKey` refuses, change nothing PATCH_PROTECTED names and edit nothing a map draws (as a
   * collection write may not), and it must leave a world the engine can read. Then, as after a
   * collection write, the maps compile and the tables it changed are pinned. A refusal names the
   * operation; a failed `test` is a `conflict`.
   */
  private patched(before: WorldDoc, raw: unknown, limits: WorldLimits): { doc: WorldDoc; lint: LintIssue[] } {
    if (!Array.isArray(raw)) throw new WorldError("bad_request", "a patch is a list of operations");
    if (raw.length > limits.patchOps) throw new WorldError("bad_request", `a patch has at most ${limits.patchOps} operations (worlds.maxPatchOps); this one has ${raw.length}`);
    const ops: JsonPatchOp[] = [];
    let after: JsonValue;
    try {
      raw.forEach((item, index) => {
        const op = readOp(item, index);
        try {
          parsePointer(op.path);
          if (op.op === "move" || op.op === "copy") parsePointer(op.from);
        } catch (error) {
          throw new PatchError(index, error instanceof Error ? error.message : String(error), op);
        }
        const key = prototypeKeyOf(op);
        if (key !== null) throw new PatchError(index, `"${key}" can't be a key`, op);
        ops.push(op);
      });
      // A world document is plain JSON.
      after = applyPatch(before as unknown as JsonValue, ops, { size: limits.patchBytes, depth: limits.depth });
    } catch (error) {
      if (!(error instanceof PatchError)) throw error;
      // Every pointer was read above, so a test that fails found the draft other than the client read it.
      throw new WorldError(ops[error.index]?.op === "test" ? "conflict" : "bad_request", error.message);
    }
    const refusal = (tokens: readonly string[], message: string): WorldError => {
      const index = ops.findIndex((op) => writesAt(op, tokens));
      const op = ops[index];
      return new WorldError("bad_request", op ? new PatchError(index, message, op).message : message);
    };
    if (!isRecord(after)) throw refusal([], say("lint_the_patch_must_leave_a_world_document"));
    const was = before as unknown as Record<string, unknown>;
    for (const part of PATCH_PROTECTED) if (!jsonEqual(was[part], after[part])) throw refusal([part], say("lint_a_patch_cant_change_part", { part: part }));
    const items: string[] = [];
    for (const name of Object.keys(WORLD_COLLECTIONS)) {
      const old = was[name];
      const now = after[name];
      const prior = isRecord(old) ? old : {};
      const next = isRecord(now) ? now : {};
      for (const id of new Set([...Object.keys(prior), ...Object.keys(next)])) {
        const from = hasOwn(prior, id) ? prior[id] : undefined;
        // A new item added without its id takes its key, as a collection write's does.
        if (from === undefined && hasOwn(next, id)) next[id] = keyed(name as WorldCollection, id, next[id]);
        const to = hasOwn(next, id) ? next[id] : undefined;
        if (jsonEqual(from, to)) continue;
        if (isRecord(from) && typeof from.map === "string") throw refusal([name, id], say("lint_name_id_is_drawn_by_the_map", { name: name, id: id, from: from.map }));
        if (name !== "maps" && isRecord(to) && to.map !== undefined) throw refusal([name, id], say("lint_only_a_map_marks_what_it_draws"));
        if (name === "routines" && to !== undefined) {
          const problem = routineProblem(id, to);
          if (problem !== null) throw refusal([name, id], problem);
        }
        if (name === "places" && isRecord(to)) {
          const problem = zoneProblem(`places ${id}`, to.timeZone, isRecord(from) ? from.timeZone : undefined, true);
          if (problem !== null) throw refusal([name, id], problem);
        }
        // Build's editors and the engine's lookups take only these ids, so an item under any other couldn't be edited or found.
        const length = id.length;
        if (to !== undefined && !safeKey(id)) throw refusal([name, id], say("lint_name_ids_are_1_to_200_characters", { name: name, length: length }));
        items.push(`${name} ${id}`);
      }
    }
    if (!jsonEqual(was.routineSettings, after.routineSettings) && after.routineSettings !== undefined) {
      const problem = settingsProblem(after.routineSettings);
      if (problem !== null) throw refusal(["routineSettings"], problem);
    }
    if (!jsonEqual(was.needs, after.needs) && after.needs !== undefined) {
      const problem = needsProblem(after.needs);
      if (problem !== null) throw refusal(["needs"], problem);
    }
    if (!jsonEqual(was.calendar, after.calendar) && isRecord(after.calendar)) {
      const problem = zoneProblem("calendar", after.calendar.timeZone, isRecord(was.calendar) ? was.calendar.timeZone : undefined);
      if (problem !== null) throw refusal(["calendar"], problem);
    }
    if (!jsonEqual(was.sectionTemplates, after.sectionTemplates) && after.sectionTemplates !== undefined) {
      const problem = sectionTemplatesProblem(after.sectionTemplates);
      if (problem !== null) throw refusal(["sectionTemplates"], problem);
    }
    const shape = shapeIssues(after);
    if (shape.length > 0 || !isWorldDoc(after)) throw new WorldError("validation", "the patch leaves the world malformed", shape);
    try {
      const doc = migrateWorld(after);
      repinTables(before.tables, doc);
      return { doc, lint: lintWorld(doc, this.registry) };
    } catch (error) {
      throw unreadable(items.length === 0 ? "the patched world" : items.length > 5 ? `${items.slice(0, 5).join(", ")} and ${items.length - 5} more` : items.join(", "), error);
    }
  }

  /**
   * The draft as the world's next revision. `base` and `version`, when sent, must be the draft's,
   * and a draft begun on an earlier head is refused: committing it would put back what was made
   * head since. The history says who committed (`build`, or `agent` for an outside client) and
   * keeps the note, trimmed and cut to `worlds.noteChars` characters (DESIGN §23).
   */
  async commit(worldId: WorldId, base: RevisionId | null, userId: UserId, by: { source: "build" | "agent"; note?: string; version?: number }, changed?: DraftNotice): Promise<{ revision: RevisionId; lint: LintIssue[] }> {
    if (by.note !== undefined && typeof by.note !== "string") throw new WorldError("bad_request", "a commit note is text");
    const limits = await this.lim();
    // Cut by code point, so the cut never splits a character in two.
    const note = by.note === undefined ? "" : Array.from(by.note.trim()).slice(0, limits.noteChars).join("");
    return this.serial(userId, worldId, async () => {
      const draft = await this.draft(worldId, userId);
      if (by.version !== undefined && by.version !== draft.version) throw new DraftMoved(`the draft changed since you read it (it is at version ${draft.version} now); review it and commit again`, { draft: draft.doc, lint: lintWorld(draft.doc, this.registry), base: draft.base, stored: draft.stored, version: draft.version });
      if (base !== null && base !== draft.base) throw new WorldError("conflict", "the world changed; reload and retry");
      if (draft.stored && draft.base !== draft.head) throw new WorldError("conflict", "the world changed since this draft began; reload it");
      const made = await this.commitDoc(draft.doc, userId, null, { source: by.source, madeOn: draft.version, ...(note !== "" ? { note } : {}), ...(draft.stored ? { dropped: draft.version } : {}) });
      if (draft.stored || made.moved) changed?.(worldId, { version: made.count, stored: false, base: made.revision });
      return { revision: made.revision, lint: made.lint };
    });
  }

  /** Imports a world file as a new world; macros in its lore and templates come back as warnings for review. */
  async importFile(file: JsonValue, userId: UserId): Promise<{ world: WorldDoc; revision: RevisionId; lint: LintIssue[] }> {
    const doc = isRecord(file) && isWorldDoc(file.world) ? file.world : file;
    if (!isWorldDoc(doc)) throw new WorldError("bad_request", `not a ${WORLD_FORMAT} document`);
    const created = await this.create(doc.name, migrateWorld(doc), userId, "import");
    return { ...created, lint: macroReview(created.world) };
  }

  async exportFile(worldId: WorldId, userId: UserId, revision?: RevisionId): Promise<JsonValue> {
    const { world } = await this.get(worldId, userId, revision);
    return JSON.parse(JSON.stringify({ format: EXPORT_FORMAT, world })) as JsonValue;
  }

  lint(world: WorldDoc): LintIssue[] {
    return lintWorld(world, this.registry);
  }
}

/** The macros in a world from outside (an imported file), as warnings to review before playing it. */
export function macroReview(world: WorldDoc): LintIssue[] {
  return macrosIn(world).map((m) => ({ severity: "warning", path: m.path, code: "import_macro", message: say("lint_review_this_macro_before_playing_macro", { macro: m.macro }) }));
}

/**
 * A write whose document the engine can't read (lint or the map compiler fails on an item shaped
 * other than its schema says), refused as `validation` before anything is written, so no stored
 * draft is one every later read fails on.
 */
function unreadable(what: string, error: unknown): WorldError {
  if (error instanceof WorldError) return error;
  return new WorldError("validation", `${what}: the engine can't read it (${error instanceof Error ? error.message : String(error)}); check it against the lre-world-v1 schema`);
}

/**
 * A routine as a write sends it (DESIGN §8), refused before anything is written when its shape is
 * wrong: the planner skips a routine it can't read, so the save would quietly plan nothing. Build's
 * put and the outside tools' patch get the same refusal, naming each field at fault. What it names
 * that the world lacks (a place, an owner) is the lint's, after the write.
 */
function routineProblem(id: string, value: unknown): string | null {
  const problems = routineShapeProblems(value);
  return problems.length === 0 ? null : `routine ${id}: ${problems.join("; ")}`;
}

/** The routine settings as a write sends them, refused when one is no setting or no value of it: a stored bad value would quietly read as the default. */
function settingsProblem(value: unknown): string | null {
  const problems = routineSettingsProblems(value);
  return problems.length === 0 ? null : `routine settings: ${problems.join("; ")}`;
}

/** Needs settings as a write sends them, refused when one names no need, no setting or no value it takes: a stored bad value would quietly read as the default. */
function needsProblem(value: unknown): string | null {
  const problems = needsSettingsProblems(value);
  return problems.length === 0 ? null : `needs settings: ${problems.join("; ")}`;
}

/**
 * A time zone as a write sends it, refused when the runtime has no such zone: a made-up name would read as no zone at all. One the item holds
 * already (`was`) is left to the lint, so an edit of something else in it is not refused. A place may give none (`optional`: it takes its
 * parent's); the calendar's is always one. A value that is no text is the lint's to report.
 */
function zoneProblem(where: string, zone: unknown, was: unknown, optional = false): string | null {
  if (typeof zone !== "string" || zone === was || (optional && zone === "") || timeZoneExists(zone)) return null;
  return `${where}: ${say("lint_the_time_zone_zone_is_not_a_time_zone", { zone })}`;
}

/** The collections whose items carry no `id` of their own: a world's maps and its packs' settings. */
const ID_FREE: Partial<Record<WorldCollection, true>> = { maps: true, packs: true };

/**
 * A new collection item as it is stored: one sent without an `id` takes its key. One that has an id
 * keeps it as sent, so an id other than its key is still `id_mismatch`.
 */
function keyed<T>(collection: WorldCollection, key: string, value: T): T {
  return !hasOwn(ID_FREE, collection) && isRecord(value) && !hasOwn(value, "id") ? ({ id: key, ...value } as T) : value;
}

/** A collection of the document as a mutable JSON record (the editors write raw JSON values). */
function collectionOf(doc: WorldDoc, name: WorldCollection): Record<string, JsonValue> {
  // Routines are optional (absent: none), so the first one written makes the collection.
  if (name === "routines" && doc.routines === undefined) doc.routines = {};
  const value: unknown = doc[name];
  if (!isRecord(value)) throw new WorldError("bad_request", `collection ${name} is not an object`);
  return value as Record<string, JsonValue>;
}

function isRevisionNote(v: unknown): v is RevisionNote {
  return isRecord(v) && typeof v.revision === "string" && typeof v.at === "number" && typeof v.source === "string" && hasOwn(HEAD_SOURCES, v.source) && (v.note === undefined || typeof v.note === "string");
}

/** A prototype key an operation names in a path or carries anywhere in its value, if any. */
function prototypeKeyOf(op: JsonPatchOp): string | null {
  // An escaped token (`~0`, `~1`) never spells one of these keys, so the raw tokens are compared.
  for (const pointer of op.op === "move" || op.op === "copy" ? [op.path, op.from] : [op.path]) for (const token of pointer.split("/")) if (isPrototypeKey(token)) return token;
  const stack: unknown[] = "value" in op ? [op.value] : [];
  while (stack.length > 0) {
    const value = stack.pop();
    if (Array.isArray(value)) for (const item of value) stack.push(item);
    else if (isRecord(value)) {
      for (const [key, item] of Object.entries(value)) {
        if (isPrototypeKey(key)) return key;
        stack.push(item);
      }
    }
  }
  return null;
}

/** Whether an operation writes at the place `tokens` point to, inside it, or over it (a whole part, the whole document). */
function writesAt(op: JsonPatchOp, tokens: readonly string[]): boolean {
  if (op.op === "test") return false;
  const overlaps = (pointer: string): boolean => parsePointer(pointer).every((token, i) => i >= tokens.length || token === tokens[i]);
  return overlaps(op.path) || (op.op === "move" && overlaps(op.from));
}

/**
 * Gives each table an edit changed or added its content's revision and pins the world to it, and
 * drops the pins of the tables it removed (DESIGN §9.2: a revision pins the table revisions it
 * uses). The editors send a table with the revision it was read at, so the revision is worked out
 * here, never taken from them. A table or pin list that isn't an object is left for lint to report.
 */
function repinTables(before: Readonly<Record<string, unknown>>, doc: WorldDoc): void {
  const pins: unknown = isRecord(doc.pins) ? doc.pins.tables : undefined;
  if (!isRecord(pins)) return;
  for (const [id, table] of Object.entries(doc.tables)) {
    if (!isRecord(table) || (hasOwn(before, id) && jsonEqual(before[id], table))) continue;
    const revision = hashJson({ schema: table.schema, columns: table.columns, rows: table.rows });
    doc.tables[id] = { ...table, revision };
    pins[id] = revision;
  }
  for (const id of Object.keys(before)) if (!hasOwn(doc.tables, id)) delete pins[id];
}

function setPart(doc: WorldDoc, part: WorldPart, value: JsonValue): void {
  if (!hasOwn(WORLD_PARTS, part)) throw new WorldError("bad_request", `unknown part ${String(part)}`);
  if (!isRecord(value)) throw new WorldError("bad_request", `part ${part} must be an object`);
  if (part === "meta") {
    // The narrator's knowledge for the world's chats (DESIGN §6.11): a whole view, or null for none,
    // so each chat follows its own choice, else the player's Settings. Checked before anything is set.
    const narrator = value.narrator === undefined || value.narrator === null ? value.narrator : narratorViewOf(value.narrator);
    if (narrator === null && value.narrator !== null) throw new WorldError("bad_request", 'narrator is {"knowledge": "scene" or "pov", "secrets": "marked" or "omit"}, or null for none');
    if (typeof value.name === "string") doc.name = value.name;
    if (typeof value.pov === "string") doc.pov = value.pov;
    if (value.seedMode === "fresh" || value.seedMode === "same_roll") doc.seedMode = value.seedMode;
    if (typeof value.lenientPricing === "boolean") doc.lenientPricing = value.lenientPricing;
    if (isRecord(value.start) && typeof value.start.place === "string" && typeof value.start.at === "string") doc.start = { place: value.start.place, at: value.start.at };
    // The form shows five of the currency's fields: what the world's currency holds besides (a starter's denominations and note) stays, and a save never loses it.
    const currency = currencyOf(value.currency);
    if (currency) doc.currency = { ...doc.currency, ...currency };
    // The spawn cap as the editor sends it (lint checks its range); the default is no cap set, so a world saved untouched stays as it was.
    if (typeof value.spawnCap === "number") {
      if (value.spawnCap === DEFAULT_SPAWN_CAP) delete doc.spawnCap;
      else doc.spawnCap = value.spawnCap;
    }
    // The place caps as the editor sends them (ITEMS-SPEC §6.2, lint checks their range); a default is no cap set.
    if (typeof value.placeCap === "number") {
      if (value.placeCap === DEFAULT_PLACE_CAPS.chat) delete doc.placeCap;
      else doc.placeCap = value.placeCap;
    }
    if (typeof value.placesPerTurn === "number") {
      if (value.placesPerTurn === DEFAULT_PLACE_CAPS.turn) delete doc.placesPerTurn;
      else doc.placesPerTurn = value.placesPerTurn;
    }
    // The world's own life states, as the editor sends them (lint checks each); none is no record, so a world saved untouched stays as it was.
    if (value.lifeStates !== undefined) {
      const states = isRecord(value.lifeStates) ? Object.fromEntries(Object.entries(value.lifeStates).filter(([id, s]) => safeKey(id) && isRecord(s))) : {};
      if (Object.keys(states).length === 0) delete doc.lifeStates;
      else doc.lifeStates = states as unknown as WorldDoc["lifeStates"];
    }
    // Map settings as the engine reads them; the defaults are no settings, so a world saved untouched stays as it was.
    if (value.mapSettings !== undefined) {
      const settings = storedMapSettings(value.mapSettings);
      if (settings === null) delete doc.mapSettings;
      else doc.mapSettings = settings;
    }
    // The World Info books the world reads lore from live (DESIGN §4.2), each once; none listed is no list.
    if (value.loreBooks !== undefined) {
      const books = loreBooksOf({ loreBooks: value.loreBooks });
      if (books.length === 0) delete doc.loreBooks;
      else doc.loreBooks = books;
    }
    if (narrator) doc.narrator = narrator;
    else if (narrator === null) delete doc.narrator;
    return;
  }
  if (part === "tiers") {
    // `{tiers, spawnTier?}`: the tiers whole, as the editor sends them (lint checks each band); no spawn tier is the default.
    if (!isRecord(value.tiers)) throw new WorldError("bad_request", "tiers must be an object");
    doc.tiers = Object.fromEntries(Object.entries(value.tiers).filter(([id]) => safeKey(id))) as unknown as WorldDoc["tiers"];
    if (typeof value.spawnTier === "string") doc.spawnTier = value.spawnTier;
    else delete doc.spawnTier;
    return;
  }
  // The ruleset is optional (DESIGN §11): an empty one is no ruleset, so the document stays as a world without one.
  if (part === "ruleset") {
    if (Object.keys(value).length === 0) delete doc.ruleset;
    else doc.ruleset = value as RulesetDef;
    return;
  }
  // The lookup table whole, as its editor sends it: keys that could reach a prototype are dropped,
  // and lists keep their strings (lint reports the rest).
  if (part === "loreIndex") {
    const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    const terms = isRecord(value.terms) ? Object.fromEntries(Object.entries(value.terms).flatMap(([term, entries]) => (safeKey(term) ? [[term, ids(entries)]] : []))) : {};
    const topics = isRecord(value.topics) ? Object.fromEntries(Object.entries(value.topics).flatMap(([id, t]) => (safeKey(id) && isRecord(t) ? [[id, { label: typeof t.label === "string" ? t.label : id, entries: ids(t.entries) }]] : []))) : {};
    doc.loreIndex = { terms, topics };
    return;
  }
  // `world.minds` as its editor sends it, its known keys only (lint reports bad values); none set is
  // no config, so a world saved untouched stays as it was.
  if (part === "minds") {
    const kept = Object.fromEntries(WORLD_MINDS_KEYS.filter((key) => value[key] !== undefined).map((key) => [key, value[key] ?? null]));
    if (Object.keys(kept).length === 0) delete doc.minds;
    else doc.minds = kept as unknown as WorldMindsConfig;
    return;
  }
  // `world.lorePins` whole (DESIGN §24.5): each target's well-formed pins, once each; a target that
  // pins nothing is dropped, and pins that pin nothing remove the part.
  if (part === "lorePins") {
    const pins = lorePinsOf({ lorePins: value });
    if (Object.keys(pins.characters).length === 0 && Object.keys(pins.places).length === 0 && Object.keys(pins.steps).length === 0) delete doc.lorePins;
    else doc.lorePins = structuredClone(pins);
    return;
  }
  // `world.routineSettings` as the engine reads it (DESIGN §8), each part a value it takes (else the
  // write is refused); the defaults are no settings, so a world saved untouched stays as it was.
  if (part === "routineSettings") {
    const problem = settingsProblem(value);
    if (problem !== null) throw new WorldError("bad_request", problem);
    const settings = routineSettingsOf({ routineSettings: value });
    if (JSON.stringify(settings) === JSON.stringify(DEFAULT_ROUTINE_SETTINGS)) delete doc.routineSettings;
    else doc.routineSettings = settings;
    return;
  }
  // `world.needs` as the engine reads it (DESIGN §8): refused when it holds what the engine doesn't
  // take, and stored as only what differs from the defaults, so a world saved untouched stays as it was.
  if (part === "needs") {
    const problem = needsProblem(value);
    if (problem !== null) throw new WorldError("bad_request", problem);
    const stored = storedNeedsSettings(needsSettingsOf({ needs: value }));
    if (Object.keys(stored).length === 0) delete doc.needs;
    else doc.needs = stored;
    return;
  }
  if (part === "calendar") {
    const problem = zoneProblem("calendar", value.timeZone, doc.calendar.timeZone);
    if (problem !== null) throw new WorldError("bad_request", problem);
  }
  // `calendar`, `realism` and `time` are whole singletons, written as the editors send them.
  Object.assign(doc, { [part]: value });
}

/** Attaching a chat writes its `ChatRun` (DESIGN §4.1): the world, its head revision and a run seed. */
export function newChatRun(worldId: WorldId, revision: RevisionId): ChatRun {
  return { v: 1, worldId, revision, runSeed: crypto.randomUUID(), startedAt: Date.now() };
}
