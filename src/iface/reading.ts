// What a call reads: the state at its turn (with what the turn has staged so far) or, with no turn,
// at the chat's head; the world as the chat plays it; and names, read as today's tools read them
// (`backend/agents/tools/resolve.ts`): an id, then a whole name, then a name with a mark after it,
// then words that are all words of one name. A name that is not there is answered with the near
// matches, as data; a name that fits several, with each of them.

import type { EntityId } from "../shared/ids";
import type { WorldDoc } from "../shared/world";
import { placeAliases, placeKey } from "../engine/place-names";
import { own } from "../engine/pack-kit";
import type { ReadContext } from "../engine/registry";
import { orgTypeOf } from "../engine/org";
import { isParty } from "../packs/economy/core/pay";
import type { Registry } from "../engine/registry-impl";
import { isGone, kindDef, kindIs } from "../engine/scope";
import { resolveThing as resolveThingWords } from "../engine/thing-resolve";
import { holdsOf, isThing } from "../engine/things";
import { findStage } from "../quests/read";
import { openQuests, questSliceOf, questViews } from "../quests/record";
import type { TreeView } from "../store/view";
import { applyChecked, type FoldEnv, type Item } from "../store/fold";
import { JoinedTurnError, type ChangeInput, type RealityId, type StoreState, type TurnRow } from "../store/types";
import { projected } from "../store/projections";
import { sceneOf } from "../store/realities";
import { reachable, realityState, realityText } from "./reality";
import type { Call, EngineDeps, IfaceSettings, Reply } from "./kit";
import { type Lines, textOf } from "./texts";
import { say } from "../shared/lines";

/** What a name is wanted as. */
export type Want = "entity" | "person" | "thing" | "holder" | "place" | "point" | "track" | "quest" | "party" | "organization";

/** A name that was found. `ref` is its place in the tree (`entity:<id>`, `place:<id>`, `world`); a track's is `track:<id>`. */
export interface Found {
  id: string;
  ref: string;
  name: string;
}

/** One of several names an answer lists: its id, its name, what it is. */
export interface Near {
  id: string;
  name: string;
  what: string;
}

/**
 * A name that was not found as wanted: the near matches (never none while anything of that kind exists), each of the several
 * it fits, and what goes by that very name but is not what was wanted. `empty`: nothing of that kind exists to be near.
 */
export interface Missed {
  name: string;
  near: Near[];
  several: Near[];
  other: Near[];
  empty?: true;
}

/**
 * Why a call's scope has no state to read: the chat or the turn it names is not there (with what does exist), the turn's
 * staged changes were dropped, the turn was joined to another (`into`), which holds its changes now, or the reality the call
 * names is not open on its line (with those the call may reach).
 */
export type Unreadable = { missing: "chat" | "turn" | "reality" | "trial"; id: string; exist: string[] } | { missing: "gone"; id: string; what: "turn" | "job" } | { missing: "joined"; id: string; into: string };

/** A scope found unreadable after a reading was made (a turn joined to another in between): thrown to the tool wrapper, which tells it as the fact. */
export class ScopeError extends Error {
  constructor(readonly why: Unreadable) {
    super(say("eng_scope_unreadable_missing_id", { missing: why.missing, id: why.id }));
    this.name = "ScopeError";
  }
}

/** Says why a scope has no state to read, in lines of the answers' file: the id that does not exist with what does, the turn or job that is gone, the turn that was joined to another. */
export function saysUnreadable(reply: Reply, why: Unreadable): Reply {
  if (why.missing === "gone") return reply.line("scope_gone", { what: why.what, id: why.id }).fail();
  if (why.missing === "joined") return reply.line("turn_joined", { id: why.id, into: why.into }).fail();
  if (why.missing === "trial") return reply.line("trial_none", { name: why.id, trials: textOf(why.exist) }).fail();
  return reply.line(`no_${why.missing}`, { id: why.id, exist: textOf(why.exist) }).fail();
}

interface Candidate {
  id: string;
  ref: string;
  names: string[];
  what: string;
  place: boolean;
}

const spaced = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();
/** A name's words, a possessive's 's aside ("Okafor's" is Okafor). */
const wordsOf = (s: string): string[] =>
  spaced(s)
    .replace(/['’]s\b/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== "");

/** The tree's own points besides places and entities. */
const POINTS: Readonly<Record<string, string>> = { world: "world", groups: "groups", elsewhere: "elsewhere" };

/** What a reading needs of a call: its scope and agent, the answers' lines, the reality it names (none: the scene's), the store and what it folds with, and how near a near match is. A call of an engine tool fits it, and so does what another area makes to read the world by the same names. */
export type ReadingCall = Pick<Call, "scope" | "lines" | "reality" | "trial" | "wakingWindow"> & { tool?: string; agent: Call["agent"] & { job?: string; plays?: string }; deps: Pick<EngineDeps, "store" | "env" | "person">; settings: Pick<IfaceSettings, "nearMatches" | "nearDistance"> };

/** Folds an ordered list of `ChangeInput`s onto a cloned `StoreState` without touching SQLite. */
export function foldInputsOnto(env: FoldEnv, base: StoreState, changes: readonly ChangeInput[], turnId: string): StoreState {
  const cloned = structuredClone(base);
  if (changes.length === 0) return cloned;
  const items: Item[] = changes.map((c, i) => ({
    op: c.op,
    value: structuredClone(c.value),
    turn: turnId,
    n: 0,
    by: c.by ?? null,
    cite: c.cite ?? null,
    change: -(i + 1),
    precision: c.precision ?? null,
    standing: c.standing ?? null,
    source: c.source ?? null,
    reality: c.reality ?? null,
  }));
  applyChecked(env, cloned, items, new Set());
  return cloned;
}

/** A quest as a reading lists them (`Reading.quests`). */
export interface QuestListed {
  id: string;
  ref: string;
  name: string;
  kind: string;
  /** The people, places and things it names, as it names them. */
  names: string[];
  open: boolean;
  /** The stage a world's quest stands on, by its label; null for a quest the story opened. */
  stage: string | null;
}

export class Reading {
  private tree: TreeView | null = null;

  private constructor(
    private readonly call: ReadingCall,
    /** The state as the store folded it, the scene's reality at its top: every reality open on the line is in it. */
    readonly whole: StoreState,
    /** The state of the reality the call reads (`realityState`): `whole` itself for the scene's. */
    readonly state: StoreState,
    readonly doc: WorldDoc,
    readonly ctx: ReadContext,
    readonly turn: TurnRow | null,
    /** True when this reading stands over a named trial's state rather than the turn's staged state. */
    readonly fromTrial: boolean = false,
  ) {}
  /** Cached result of `reviewHead(call, turn)` populated by async callers before running `merge`. */
  reviewHeadValue: string | null | undefined = undefined;

  /**
   * The state the store folds for the call's scope, the scene's reality at its top, and its turn: at its turn, with what the turn has
   * staged, and for a job's agent with what the job has recorded so far (plan §10.9: nobody else sees that until the job ends), or at
   * the chat's head when the call belongs to no turn (a job he started reads it with its own changes so far on top). When `call.trial`
   * names an open trial of the turn (or `call.wakingWindow` names an open table trial when `call.trial` is absent), reads that trial's
   * state instead.
   */
  static async folded(call: ReadingCall): Promise<{ state: StoreState; turn: TurnRow | null; fromTrial?: boolean } | Unreadable> {
    const { store, env } = call.deps;
    const near = call.settings.nearMatches;
    if ((await store.chat(call.scope.chat)) === null) return { missing: "chat", id: call.scope.chat, exist: (await store.chats()).slice(-near).map((c) => c.id) };
    let turn: TurnRow | null = null;
    if (call.scope.turn !== undefined) {
      turn = await store.turn(call.scope.turn);
      if (turn === null || turn.chat !== call.scope.chat) return { missing: "turn", id: call.scope.turn, exist: (await store.line(call.scope.chat)).slice(-near).map((t) => t.turn) };
      if (turn.joined !== null) return { missing: "joined", id: turn.id, into: turn.joined };
      if (turn.status === "dropped") return { missing: "gone", id: turn.id, what: "turn" };
    }
    const explicitTrial = typeof call.trial === "string" && call.trial.trim() !== "" ? call.trial.trim() : undefined;
    if (explicitTrial !== undefined) {
      if (turn === null) return { missing: "trial", id: explicitTrial, exist: [] };
      const open = await store.trials.openByName(turn.id, explicitTrial);
      if (open === null) return { missing: "trial", id: explicitTrial, exist: (await store.trials.openOfTurn(turn.id)).map((t) => t.name) };
      await store.ensureWorlds([open.baseState.world.revision, ...Object.values(open.baseState.others ?? {}).map((o) => o.world.revision)]);
      return { state: foldInputsOnto(env, open.baseState, open.changes, turn.id), turn, fromTrial: true };
    }
    if (call.trial === undefined && call.wakingWindow !== undefined && turn !== null) {
      const tableTrial = await store.trials.openByName(turn.id, call.wakingWindow);
      if (tableTrial !== null) {
        await store.ensureWorlds([tableTrial.baseState.world.revision, ...Object.values(tableTrial.baseState.others ?? {}).map((o) => o.world.revision)]);
        return { state: foldInputsOnto(env, tableTrial.baseState, tableTrial.changes, turn.id), turn, fromTrial: true };
      }
    }
    try {
      if (!call.agent.job && (!turn || ((call.tool === "world_query" || call.tool === "world_search") && (await store.projections.native(call.scope.chat, turn.id))))) {
        return { state: (await store.projectedHead(call.scope.chat)).state, turn };
      }
      return { state: (turn ? await store.stateFor(turn.id, call.agent.job ?? null) : await store.headFor(call.scope.chat, call.agent.job ?? null)).state, turn };
    } catch (error) {
      if (error instanceof JoinedTurnError) return { missing: "joined", id: error.turn, into: error.joined };
      throw error;
    }
  }

  /**
   * The reading the call makes: the state the store folds for its scope (`folded`), in the reality the call names (none: the scene's),
   * with that reality's world. A reality not open on the line is told with those the call may reach (`reachable`). A world revision
   * that is kept is loaded; one that cannot be is a fault, and throws.
   */
  static async of(call: ReadingCall): Promise<Reading | Unreadable> {
    const { env, store } = call.deps;
    const folded = await Reading.folded(call);
    if ("missing" in folded) return folded;
    const whole = folded.state;
    await store.ensureWorlds([whole.world.revision, ...Object.values(whole.others ?? {}).map((o) => o.world.revision)]);
    await store.ensureTookForState(whole);
    const state = call.reality === undefined ? whole : realityState(whole, call.reality);
    if (state === undefined) return { missing: "reality", id: call.reality ?? "", exist: reachable(whole, call).map(realityText) };
    const doc = env.worlds(state.world.revision) ?? (await store.loadWorld(state.world.revision));
    if (doc === undefined) throw new Error(`the world revision ${state.world.revision} of chat ${call.scope.chat} cannot be loaded`);
    return new Reading(call, whole, state, doc, env.registry.context(doc, state.world), folded.turn, folded.fromTrial === true);
  }

  /** Builds a `Reading` over an already-folded `StoreState` (used inside trial execution and re-runs). */
  static overState(call: ReadingCall, whole: StoreState, turn: TurnRow | null, fromTrial = true): Reading | Unreadable {
    const { env } = call.deps;
    const state = call.reality === undefined ? whole : realityState(whole, call.reality);
    if (state === undefined) return { missing: "reality", id: call.reality ?? "", exist: reachable(whole, call).map(realityText) };
    const doc = env.worlds(state.world.revision);
    if (doc === undefined) throw new Error(`the world revision ${state.world.revision} of chat ${call.scope.chat} cannot be loaded`);
    return new Reading(call, whole, state, doc, env.registry.context(doc, state.world), turn, fromTrial);
  }

  /** This call's reading over another state of the same world: a draft's, as it stands, so a later operation finds what an earlier one made. */
  over(state: StoreState, ctx: ReadContext): Reading {
    const next = new Reading(this.call, this.whole, state, this.doc, ctx, this.turn, this.fromTrial);
    next.reviewHeadValue = this.reviewHeadValue;
    return next;
  }

  /** This call's reading of another reality of the same state, with that reality's world, as a call that names it reads it; undefined for one not open. */
  in(reality: RealityId): Reading | undefined {
    const state = realityState(this.whole, reality);
    if (state === undefined) return undefined;
    const { env } = this.call.deps;
    const doc = env.worlds(state.world.revision);
    if (doc === undefined) throw new Error(`the world revision ${state.world.revision} of chat ${this.call.scope.chat} cannot be loaded`);
    const next = new Reading({ ...this.call, reality }, this.whole, state, doc, env.registry.context(doc, state.world), this.turn, this.fromTrial);
    next.reviewHeadValue = this.reviewHeadValue;
    return next;
  }

  /** The reality this reading reads: the one at the top of its state. */
  get reality(): RealityId {
    return sceneOf(this.state);
  }

  get registry(): Registry {
    return this.call.deps.env.registry;
  }

  /** The answers' lines the call is worded in. */
  get lines(): Lines {
    return this.call.lines;
  }

  /** The world as the chat plays it: its own places and those play made or changed. */
  get world(): WorldDoc {
    return this.ctx.world;
  }

  /**
   * The tree over this state, as the store holds it: the scene's at the call's turn, or the tree over the reality the call names. A turn
   * joined to another since this reading was made is told as the fact (`ScopeError`), never thrown as the store's.
   */
  view(): TreeView {
    const { store } = this.call.deps;
    this.tree ??= store.viewIn(this.state);
    return this.tree;
  }

  /** What an entity is, by its kind's label. */
  whatOf(id: EntityId): string {
    const e = own(this.state.world.entities, id);
    return e ? (kindDef(this.registry, this.doc, e.kind)?.label ?? e.kind) : "place";
  }

  isPerson(id: EntityId): boolean {
    const e = own(this.state.world.entities, id);
    return e !== undefined && kindIs(this.registry, this.doc, e.kind, "person");
  }

  /** The name an id is shown by: an entity's, a place's, or the id itself. */
  nameOf(id: string): string {
    return own(this.state.world.entities, id)?.name ?? own(this.world.places, id)?.name ?? id;
  }

  /**
   * The chat's quests at this reading, the world's then the story's (as a name finds them): each with its ref, name and kind, the people,
   * places and things it names, whether it is open (`openQuests`), and the stage a world's quest stands on, by its label (null for a quest
   * the story opened). What the World page's Browse lists.
   */
  quests(): QuestListed[] {
    const tracks = this.doc.tracks;
    const slice = questSliceOf(this.state);
    const standing = Object.fromEntries(Object.entries(this.state.world.tracks).map(([id, t]) => [id, t.stage]));
    const open = new Set(openQuests(tracks, slice, standing).map((q) => q.id));
    return questViews(tracks, slice).map((q) => {
      const at = q.world ? standing[q.id] : undefined;
      return { id: q.id, ref: `quest:${q.id}`, name: q.name, kind: q.kind, names: [...q.who, ...q.where, ...q.things], open: open.has(q.id), stage: at === undefined ? null : (own(tracks, q.id)?.stages[at]?.label ?? at) };
    });
  }

  private candidates(want: Want, gone: boolean): Candidate[] {
    const out: Candidate[] = [];
    const entities = want !== "place" && want !== "track" && want !== "quest";
    if (entities) {
      for (const [id, e] of Object.entries(this.state.world.entities)) {
        if (!gone && isGone(this.state.world, id)) continue;
        if (want === "person" && !this.isPerson(id)) continue;
        if (want === "thing" && this.isPerson(id)) continue;
        if (want === "party" && !isParty(this.ctx, id)) continue;
        if (want === "organization" && orgTypeOf(this.ctx, id) === null) continue;
        if (want === "holder" && !this.isPerson(id) && !(isThing(this.ctx, id) && holdsOf(this.ctx, id) !== null)) continue;
        const aliases = Array.isArray(e.fields.aliases) ? e.fields.aliases.filter((a): a is string => typeof a === "string") : [];
        out.push({ id, ref: `entity:${id}`, names: [e.name, ...aliases], what: this.whatOf(id), place: false });
      }
    }
    if (want === "place" || want === "point") {
      for (const [id, p] of Object.entries(this.world.places)) out.push({ id, ref: `place:${id}`, names: [p.name, ...placeAliases(p)], what: "place", place: true });
    }
    if (want === "point") for (const [id, ref] of Object.entries(POINTS)) out.push({ id, ref, names: [id], what: id, place: false });
    // (S17Story, quests) A quest: the world's own track or one the story opened, by its id or name; its ref is `quest:<id>`.
    if (want === "quest") for (const q of questViews(this.doc.tracks, questSliceOf(this.state))) out.push({ id: q.id, ref: `quest:${q.id}`, names: [q.name], what: q.kind, place: false });
    if (want === "track") for (const [id, t] of Object.entries(this.doc.tracks)) out.push({ id, ref: `track:${id}`, names: [t.label], what: t.kind, place: false });
    return out;
  }

  /**
   * What `said` names, as wanted: an id, a ref (`entity:<id>`, `place:<id>`), a whole name, a name
   * with a note after it ("Bram (the innkeeper)", "Wren: soaked through"), or words that are all
   * words of one name; a thing also as today's things model reads words ("the fridge", "Danny's
   * keys"). `gone` counts what was taken out of the world. `fits`: where the caller knows the kind it
   * takes (an action's reference to a vehicle, an organization), the name is looked up among that kind
   * alone, so a place and a company of one name are not both found; what goes by that name otherwise
   * is said as `other`.
   */
  find(said: string, want: Want, gone = false, fits?: (id: string) => boolean): Found | Missed {
    const trimmed = said.trim();
    const bare = trimmed.replace(/^(?:entity|place|track|quest):/, "");
    // A typed reference, or an exact world id excluded by the requested kind, cannot
    // turn into another record's name or alias after filtering the candidates.
    const qualified = bare !== trimmed;
    if (want === "point" && projected.has(this.whole) && (!fits || fits(bare))) {
      const exact: Found[] = [];
      const add = (ref: string, name: string) => {
        if (!qualified || ref === trimmed) exact.push({ id: bare, ref, name });
      };
      const entity = own(this.state.world.entities, bare);
      if (entity && (gone || !isGone(this.state.world, bare))) add("entity:" + bare, entity.name);
      const place = own(this.world.places, bare);
      if (place) add("place:" + bare, place.name);
      if (Object.hasOwn(POINTS, bare)) add(POINTS[bare]!, bare);
      if (exact.length === 1) return exact[0]!;
    }
    const all = this.candidates(want, gone).filter((c) => fits === undefined || fits(c.id));
    const identity = (c: Candidate): boolean => qualified ? c.ref === trimmed : c.id === bare;
    const exact = all.filter(identity);
    if (exact.length === 1 && exact[0]) return this.found(exact[0]);
    if (exact.length > 1) return { name: said, near: [], several: exact.map((c) => this.near(c)), other: [] };
    if (qualified || (want !== "track" && want !== "quest" && (own(this.state.world.entities, bare) !== undefined || own(this.world.places, bare) !== undefined))) {
      const other = this.candidates("point", gone).filter(identity);
      return { name: said, near: this.nearest(bare, all), several: [], other: other.map((c) => this.near(c)), ...(all.length === 0 ? { empty: true as const } : {}) };
    }
    const lower = bare.toLowerCase();
    const rules: ((c: Candidate) => boolean)[] = [
      (c) => c.id.toLowerCase() === lower,
      (c) => c.names.some((n) => spaced(n) === spaced(bare) || (c.place && placeKey(n) !== "" && placeKey(n) === placeKey(bare))),
      // Only a mark that opens a note: words after a space or a comma may name someone else ("Odile and Tam", "Odile, Tam"), and are never dropped as one name.
      (c) => c.names.some((n) => spaced(n) !== "" && spaced(bare).startsWith(spaced(n)) && /^ ?[[({:;·—-]/.test(spaced(bare).slice(spaced(n).length))),
    ];
    for (const rule of rules) {
      const hits = all.filter(rule);
      if (hits.length === 1 && hits[0]) return this.found(hits[0]);
      if (hits.length > 1) return { name: said, near: [], several: hits.map((c) => this.near(c)), other: [] };
    }
    if (want === "thing" || want === "holder") {
      const pov = this.doc.pov;
      const words = resolveThingWords(this.ctx, bare, { actor: pov, viewer: pov, ...(want === "holder" ? { need: "holder" as const } : {}) });
      if ("id" in words) {
        const hit = all.find((c) => c.id === words.id);
        if (hit) return this.found(hit);
      }
      if ("ambiguous" in words) {
        const several = all.filter((c) => words.ambiguous.includes(c.id));
        if (several.length > 1) return { name: said, near: [], several: several.map((c) => this.near(c)), other: [] };
      }
    }
    const saidWords = wordsOf(bare);
    const byWords = saidWords.length === 0 ? [] : all.filter((c) => c.names.some((n) => saidWords.every((w) => wordsOf(n).includes(w))));
    if (byWords.length === 1 && byWords[0]) return this.found(byWords[0]);
    if (byWords.length > 1) return { name: said, near: [], several: byWords.map((c) => this.near(c)), other: [] };
    // What goes by that very name but is not what was wanted (a weather region named as a place), so the answer can say what it is.
    const wanted = new Set(all.map((c) => c.ref));
    const other = this.candidates("point", gone).filter((c) => !wanted.has(c.ref) && rules.slice(0, 2).some((rule) => rule(c)));
    return { name: said, near: this.nearest(bare, all), several: [], other: other.map((c) => this.near(c)), ...(all.length === 0 ? { empty: true as const } : {}) };
  }

  /**
   * A stage of a quest this reading found (`want: "quest"`), by its id or its ref (`quest:<id>/<stage>`) within the quest, or by its
   * label; a stage the quest does not hold is answered with the quest's stages as near matches, never refused without them.
   */
  stage(quest: Found, said: string): Found | { stages: Near[] } {
    const view = questViews(this.doc.tracks, questSliceOf(this.state)).find((q) => q.id === quest.id);
    const found = view === undefined ? undefined : findStage(view, said);
    if (found !== undefined && "stage" in found) return { id: found.stage.id, ref: `quest:${quest.id}/${found.stage.id}`, name: found.stage.label };
    return { stages: (view?.stages ?? []).map((s) => ({ id: s.id, name: s.label, what: "stage" })) };
  }

  private found(c: Candidate): Found {
    return { id: c.id, ref: c.ref, name: c.names[0] ?? c.id };
  }

  private near(c: Candidate): Near {
    return { id: c.id, name: c.names[0] ?? c.id, what: c.what };
  }

  /**
   * The candidates nearest to words that named none, nearest first: one holding the other, then shared words, then a spelling
   * distance within `engine.nearDistance` of the name's length, then the rest by their distance: never none while any exists.
   */
  private nearest(said: string, all: readonly Candidate[]): Near[] {
    const measured = all.map((c) => ({ c, ...measure(said, [c.id, ...c.names], this.call.settings.nearDistance) }));
    measured.sort((a, b) => b.score - a.score || a.apart - b.apart || (a.c.names[0] ?? "").localeCompare(b.c.names[0] ?? "") || a.c.id.localeCompare(b.c.id));
    return measured.slice(0, this.call.settings.nearMatches).map((x) => this.near(x.c));
  }
}

/** How near a candidate's names are to what was said: its score (one holding the other 3, shared words 2, a spelling distance within `fraction` of the said length 1) and its closest spelling distance. */
function measure(said: string, names: readonly string[], fraction: number): { score: number; apart: number } {
  const s = spaced(said);
  const saidWords = new Set(wordsOf(said));
  const allowed = Math.max(1, Math.floor(s.length * fraction));
  let score = 0;
  let apart = Number.POSITIVE_INFINITY;
  for (const n of names) {
    const t = spaced(n);
    if (t === "") continue;
    const d = distance(t, s);
    apart = Math.min(apart, d);
    if (s === "") continue;
    if (t.includes(s) || s.includes(t)) score = Math.max(score, 3);
    else if (wordsOf(n).some((w) => saidWords.has(w))) score = Math.max(score, 2);
    else if (d <= allowed) score = Math.max(score, 1);
  }
  return { score, apart };
}

/** A list of choices ranked nearest first to what was said, by the reading's own measure: the list a refusal of a value outside a fixed list gives, cut as the near matches are. */
export function nearestOf(said: string, choices: readonly string[], settings: { nearDistance: number }): string[] {
  return choices
    .map((c) => ({ c, ...measure(said, [c], settings.nearDistance) }))
    .sort((a, b) => b.score - a.score || a.apart - b.apart || a.c.localeCompare(b.c))
    .map((x) => x.c);
}

/** Whether a resolution found what it looked for. */
export function isFound(r: Found | Missed): r is Found {
  return "ref" in r;
}

/** Levenshtein distance between two short texts. */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length] ?? Number.POSITIVE_INFINITY;
}
