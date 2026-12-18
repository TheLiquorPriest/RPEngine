// The neutral counts (plan §7.3, §7.4, §5.4 "Facts"), given to the turn lane's facts registry the way its own are (`src/turn/facts.ts`,
// `FactSource`). For a turn, who was on stage and has no perception of it recorded: `stage.unperceived`, this turn; `path.unperceived`,
// the earlier turns on the path. And what waits for a character's own agent (`waiting.ts`): who on stage this turn holds perceptions its
// own agent has not taken in (`stage.untaken`); who holds such perceptions of earlier turns (`path.untaken`), and for how many turns
// (`path.untaken.turns`); who still holds any of a scene that has closed (`scene.untaken`); and for whom story time has passed a sleep, or
// the setting's hours, since it last dreamt (`dream.due`). All count only turns RPE played: a turn a migration carried owes none of this
// (§15.2). A perception waits from the turn it was written in, and none waits that a job of the character's own agent has in hand
// (`waiting.ts`; the jobs are the host's to say). The facts of what waits to be taken in count only the characters a session plays
// (`sessionOf`: a principal or a supporting character, its own session or its group's) and that are not parked, each held row with the address of that session (`session`), since
// nobody takes in what one no session plays perceived. Each counts everyone so, grouped by casting, with the names it counts (`names`,
// and per casting `namesBy`), so a rule's header picks the castings it cares about; each field carries its source rows' groups for that
// pick. Who was on stage, and in which scene each turn was played, is the caller's to say. Code decides nothing about whose perceptions
// or memories matter, and holds nothing back for any of it: it counts.
// And, for a turn, who on stage cast as principal or supporting has a base that lacks one or more of its six parts (`cast.base.lacking`):
// an extra has a name and a line and no base, and a character not cast yet has none, so neither is counted; and who was in a scene the
// turn closed and holds no history entry for it (`scene.history.owed`).

import type { AgentRef, FactDef, FactValue } from "../shared/host-contracts";
import type { JsonValue, Scope } from "rp-harness/contracts";
import type { Store, UserStore } from "../store";
import { type CastSettings, castClock, castClockOffThread } from "./kit";
import { castAt, type CastAt } from "./path";
import { perceivedTurn } from "./perceive";
import type { JsonObject } from "../shared/json";
import { groupKey } from "../shared/cast-group";
import { groupsOn, type JobMembers, obsoletePersonal, playsGroup, sessionOf } from "./ensemble";
import { BASE_PARTS, baseOf, bindingsOf, type Character, castingInForce, CASTINGS, CastRecord, charactersOf, chatLine, findCharacter, nameKey } from "./record";
import { personOfCharacter, worldAt } from "./secrets";
import { type SourceReader, sourcesNow } from "./sources";
import { perceptionTokens } from "./take-in";
import { inHandOf, type JobsOf, playedByIn, turnsSince, type Untaken, type Waiting, waitingOf } from "./waiting";
import { carriedToward, type OwnReading } from "./zoom";

/** The groups a count breaks down into: each casting, and those on stage the cast has not cast on this path (or does not hold). */
export const UNPERCEIVED_GROUPS = [...CASTINGS, "uncast"] as const;
type Group = (typeof UNPERCEIVED_GROUPS)[number];

/** The fields of a count of who is missing a perception: `missing` and what each of its items carries, each turn among them. */
const MISSING_FIELDS = ["missing", "missing.name", "missing.casting", "missing.turns", "missing.turns.message", "missing.turns.time", "missing.turns.place"];
/** The fields of a count of who holds perceptions not taken in: `held` and what each of its items carries. */
const HELD_FIELDS = ["held", "held.name", "held.casting", "held.session", "held.perceptions", "held.tokens", "held.since", "held.turns"];

/** How a stage was read: the open scene the Author recorded, where the owner's character stands (no scene recorded), or not recorded at all. */
export type StageHow = "scene" | "owner" | "none";

/** Who was on stage in one turn, by name or cast id, how that was read, and the moment: the place in words and the story's date and time there. */
export interface StageRead {
  /** Ordered participants for settlement, separate from final presence in who. */
  participants?: readonly string[];
  who: readonly string[];
  how: StageHow;
  place: string | null;
  /** As the world's calendar writes it; null where nobody set the clock. */
  time: string | null;
}

/**
 * Who was on stage in each of `turns`, and how that was read: the host's to say (the turn lane, from the scene the turn was played in
 * and the state it left, R-56). A turn it holds no stage for is left out of the map.
 */
export type OnStage = (scope: { user: string; chat: string }, turns: readonly string[]) => Promise<ReadonlyMap<string, StageRead>>;

/** A scene by its id, with its title as the Author wrote it. */
export interface SceneNamed {
  id: string;
  title: string | null;
}

/**
 * The scene each of `turns` was played in (null: none), and the scenes the story record holds closed at the reading `at` (a turn, with
 * what it has recorded; the chat's head for null): the host's to say, from the story record.
 */
export type ScenesOf = (scope: { user: string; chat: string }, turns: readonly string[], at: string | null) => Promise<{ of: ReadonlyMap<string, SceneNamed | null>; closed: ReadonlyMap<string, SceneNamed> }>;

/** The engine's word for a person's activity while asleep (the Cast life pack's `sleep`). */
const ASLEEP = "sleep";

/** The cast's facts as the Rules page lists them. */
export const CAST_FACT_DEFS: readonly FactDef[] = [
  {
    name: "stage.unperceived",
    counts: "Characters on stage this turn with no perception of it recorded, by casting; read: how the stage was read (scene: the open scene's own list of who is in it, as the Author recorded it; owner: no scene recorded, who the state places where the owner's character is; none: not recorded); missing: each with its casting and the turn (message: its reply; time: the story's date and time as it left them, null where nobody set the clock; place). A perception of the same moment (the same story time and place) under another turn counts as one of it. A turn a migration carried counts no one: the previous build played it, and what its characters took from it was carried with their minds.",
    by: [...UNPERCEIVED_GROUPS],
    fields: ["read", ...MISSING_FIELDS],
  },
  {
    name: "path.unperceived",
    counts: "Characters on stage in earlier turns RPE played on the chat's path with no perception of that turn recorded, each counted once, by casting, the stage read as stage.unperceived reads it; messages: those turns' replies; read: how many of those turns' stages were read each way (scene, owner, none); missing: each with its casting and the turns it has none of (message: the turn's reply; time: the story's date and time as the turn left them, null where nobody set the clock; place). A perception of the same moment (the same story time and place) under another turn counts as one of it, and one with reach none (nothing reached them) settles the turn. The turns a migration carried are not counted: the previous build played them, and what their characters took from them was carried with their minds.",
    by: [...UNPERCEIVED_GROUPS],
    fields: ["messages", "read", "read.scene", "read.owner", "read.none", ...MISSING_FIELDS],
  },
  {
    name: "stage.untaken",
    counts: "Characters a session plays (a principal or a supporting character, none who is parked) on stage this turn (read as stage.unperceived reads it) who hold perceptions that session has not taken in, of this turn or any earlier one RPE played, each counted once, by casting. A perception is taken in once a memory of the character's own names it as where it came from, or the character says it was taken in with nothing to remember. A perception waits from the turn it was written in, whatever turn it is of, and none waits that a job of the character's own agent has in hand: one going on or waiting to, or ended after this turn began, started after the perception was written. held: each with its casting, the address of the session that plays it (session: @character:<id>, or @ensemble:<group key> for a member of a group), how many it holds (perceptions), how large they are as the chat counts tokens (tokens: what its own agent would be handed of them), the reply of the turn the oldest was written in (since; null while that turn's reply is not on the path) and how many turns RPE played since that turn, this one included (turns).",
    by: [...UNPERCEIVED_GROUPS],
    fields: HELD_FIELDS,
  },
  {
    name: "path.untaken",
    counts: "Characters a session plays (a principal or a supporting character, none who is parked) who hold perceptions written in earlier turns RPE played on the chat's path that it has not taken in (as stage.untaken says it, a job's in hand left out), each counted once, by casting, whether or not they are on stage now. held: each with its casting, the address of the session that plays it (session: @character:<id>, or @ensemble:<group key> for a member of a group), how many of those it holds (perceptions), how large they are (tokens), the reply of the turn the oldest was written in (since) and how many turns RPE played since that turn, the one read included (turns).",
    by: [...UNPERCEIVED_GROUPS],
    fields: HELD_FIELDS,
  },
  {
    name: "path.untaken.turns",
    counts: "In turns, not characters: the most turns RPE has played since the turn a perception was written in, of those written in earlier turns that a character a session plays and who is not parked still holds without that session having taken it in and no job of its agent has in hand, the turn read included (one written in the turn just before reads 1). Each group is the most of the characters of that casting; picking several adds them, so pick one. Perceptions of a scene that has closed are left out: scene.untaken counts those. names: the characters it measures, those of each casting under namesBy.",
    by: [...UNPERCEIVED_GROUPS],
  },
  {
    name: "scene.untaken",
    counts: "Characters a session plays (a principal or a supporting character, none who is parked) who hold perceptions it has not taken in from turns RPE played in a scene the story record now holds closed, each counted once, by casting. held: each with its casting, the address of the session that plays it (session: @character:<id>, or @ensemble:<group key> for a member of a group), how many of those it holds (perceptions), how large they are (tokens), the reply of the turn of the oldest (since) and the scenes they are of (scenes, by title or id).",
    by: [...UNPERCEIVED_GROUPS],
    fields: [...HELD_FIELDS, "held.scenes"],
  },
  {
    name: "dream.due",
    counts: "Characters for whom, since they last dreamt (or since their first perception on a turn RPE played, if they never have), a sleep has begun (a turn RPE played whose world state has their person's activity at sleep, after one that did not) or story time has passed the hours the setting cast.dreamAfterHours gives, each counted once, by casting. A chat that keeps no story time counts the sleeps alone. One whose own agent has a job in hand (going on or waiting to, or ended after this turn began) is not counted until that job's writes count: one run of its agent at a time. due: each with its casting, the story hours since then (hours; null with no story time), whether a sleep began since (slept), and the reply of the turn it last dreamt in (dreamt; null for none, or a turn whose reply is not on the path).",
    by: [...UNPERCEIVED_GROUPS],
    fields: ["due", "due.name", "due.casting", "due.hours", "due.slept", "due.dreamt"],
  },
  {
    name: "cast.base.older",
    counts: "Characters whose base is older than a source bound to them (a card, a persona, a lore entry or a memory entity that changed or went since the base was drawn); sources: each with the character, the source and the aspect of the character it defines.",
    fields: ["sources", "sources.who", "sources.kind", "sources.id", "sources.defines", "sources.title", "sources.gone"],
  },
  {
    name: "cast.base.lacking",
    counts: "Characters on stage at the turn, cast as principal or supporting, whose base lacks one or more of its six parts (seed, soul, inner_voice, background, appearance, lines): no version of the part, or a latest version with no words; by casting. An extra and one not yet cast have no base and are not counted. lacking: each with the character, its casting and the parts it lacks.",
    by: [...UNPERCEIVED_GROUPS],
    fields: ["lacking", "lacking.who", "lacking.casting", "lacking.parts"],
  },
  {
    name: "scene.history.owed",
    counts: "Characters named in who of a scene the turn's own writes closed who hold no history entry whose beats name a beat lying in that scene, each counted once, by casting. A scene closed in an earlier turn owes nothing. held: the principals and supporting characters among them, each with its name, its casting and the scenes it is owed for (scenes, by title or id); an extra and one not cast keep no history.",
    by: [...UNPERCEIVED_GROUPS],
    fields: ["held", "held.name", "held.casting", "held.scenes"],
  },
  { name: "cast.growth.proposed", counts: "Characters with growth a reflection proposed that the Author has not accepted." },
  {
    name: "cast.growth.waiting",
    counts: "In turns, not characters: the most turns RPE has played since a growth a reflection proposed, and the Author has neither accepted nor struck, was written, the turn read included (one written in the turn just before reads 1); one written in the turn read is not counted. Each group is the most of the characters of that casting; picking several adds them, so pick one. names: the characters whose proposals wait so, those of each casting under namesBy. proposed: each such proposal, with who, its casting, its id, its words (text), what caused it (cause), the reply of the turn it was written in (since) and the turns since (turns).",
    by: [...UNPERCEIVED_GROUPS],
    fields: ["proposed", "proposed.who", "proposed.casting", "proposed.id", "proposed.text", "proposed.cause", "proposed.since", "proposed.turns"],
  },
  { name: "cast.playerMind", counts: "1 when the user's character's understudy keeps their mind (cast.understudy at mind, spirit or free, carrying an explicit cast.playerMind); 0 when cast.understudy is off." },
  { name: "scene.opened.carried", counts: "1 for a played person's session (character or ensemble) at the first piece of a scene in which someone present is one they carry something toward (wants, plans, or regard bearing on them); 0 otherwise. names: the present people carried toward." },
];

/** The names of the facts of what waits for a character's own agent. */
const WAITING_FACTS = ["stage.untaken", "path.untaken", "path.untaken.turns", "scene.untaken", "dream.due"] as const;

/** Each character whose base is older than a source bound to it, with the source and the aspect it defines, as the sources stand now in Lumiverse. */
async function baseOlder(deps: { store: Store; sources: SourceReader }, scope: Scope, chats: readonly string[]): Promise<FactValue> {
  const { db } = deps.store;
  const who: string[] = [];
  const sources: JsonObject[] = [];
  for (const character of await charactersOf(db, scope.user, chats)) {
    const bindings = await bindingsOf(db, scope.user, character.id);
    if (bindings.length === 0) continue;
    const states = await sourcesNow(deps.sources, { user: scope.user, chat: scope.chat }, bindings, (await baseOf(db, scope.user, character.id, scope.chat)).values());
    const older = states.filter((s) => s.newer);
    if (older.length === 0) continue;
    who.push(character.name);
    for (const s of older) sources.push({ who: character.name, kind: s.kind, id: s.ref, ...(s.defines !== null ? { defines: s.defines } : {}), ...(s.title !== null ? { title: s.title } : { gone: true }) });
  }
  // This fact declares no groups. Even its ungrouped source rows retain their individual positions.
  return { count: who.length, names: who, fields: { sources }, rowGroups: { sources: sources.map(() => []) } };
}

/**
 * Each of `onStage` cast as principal or supporting whose base lacks a part: one with no version of it, or whose latest version holds no
 * words. The parts are named as `cast_update`'s `base` takes them, in their order, joined by a comma. An extra has no base by design and one
 * not cast has none, so neither is counted; the owner's character is, only where `playerMind` gives it a mind of its own.
 */
async function baseLacking(store: Store, scope: Scope, turn: string | null, onStage: readonly Character[], groupOf: (c: Character) => Group, playerMind: boolean): Promise<FactValue> {
  const ctx = playerMind ? null : await worldAt(store, scope.user, turn, null, scope.chat);
  const persona = (character: Character): boolean => {
    const found = ctx === null ? null : personOfCharacter(ctx, character);
    return ctx !== null && found !== null && "id" in found && found.id === ctx.world.pov;
  };
  const rows: { name: string; group: Group; parts: string }[] = [];
  for (const character of onStage) {
    const group = groupOf(character);
    if ((group !== "principal" && group !== "supporting") || persona(character)) continue;
    const base = await baseOf(store.db, scope.user, character.id, scope.chat);
    const parts = BASE_PARTS.filter((part) => (base.get(part)?.text ?? "").trim() === "");
    if (parts.length > 0) rows.push({ name: character.name, group, parts: parts.join(", ") });
  }
  return valueOf(rows, { lacking: rows.map((r) => ({ who: r.name, casting: r.group, parts: r.parts })) });
}

/** A scene a turn's writes closed, as the story record holds it at that turn: its id, title, who was in it (by name), and the ids of the beats that lie in it. */
export interface ClosedScene {
  id: string;
  title: string | null;
  who: string[];
  beats: string[];
}

/**
 * `scene.history.owed`: of `closed`, the scenes the turn read closed, each character its `who` names (as the cast finds the name) who
 * holds no history entry whose `beats` name a beat lying in that scene; by casting, each once. Its rows (`held`) are the principals and
 * supporting characters among them, each with its casting and the titles of the scenes it is owed for (its id where it has none).
 */
function historyOwed(record: CastRecord, closed: readonly ClosedScene[], named: (said: string) => Character | null, groupOf: (c: Character) => Group): FactValue {
  const owed = new Map<string, { name: string; group: Group; scenes: string[] }>();
  for (const scene of closed) {
    for (const said of scene.who) {
      const character = named(said);
      if (character === null) continue;
      const written = record.of(character.id, "history").some((h) => Array.isArray(h.fields.beats) && h.fields.beats.some((beat) => scene.beats.includes(String(beat))));
      if (written) continue;
      const row = owed.get(character.id) ?? { name: character.name, group: groupOf(character), scenes: [] };
      const title = scene.title ?? scene.id;
      if (!row.scenes.includes(title)) row.scenes.push(title);
      owed.set(character.id, row);
    }
  }
  const rows = [...owed.values()];
  // The rows are those who keep a history: principals and supporting characters. An extra and one not cast keep none.
  const keepers = rows.filter((r) => r.group === "principal" || r.group === "supporting");
  return valueOf(rows, { held: keepers.map((r) => ({ name: r.name, casting: r.group, scenes: r.scenes })) }, { held: memberships(keepers) });
}

/** The characters with growth proposed and not accepted on the reading. */
function growthProposed(record: CastRecord, characters: readonly Character[]): FactValue {
  const names = characters.filter((c) => record.of(c.id, "growth").some((g) => g.fields.proposed === true)).map((c) => c.name);
  return { count: names.length, names };
}

/** Growth proposed and not decided, written in an earlier turn of the reading's path: `cast.growth.waiting`. */
function growthWaiting(record: CastRecord, characters: readonly Character[], at: CastAt, played: ReadonlySet<string>, turn: string | null, groupOf: (c: Character) => Group): FactValue {
  const rows = characters.flatMap((c) =>
    record
      .of(c.id, "growth")
      .filter((g) => g.fields.proposed === true && g.opened !== turn && at.order.has(g.opened))
      .map((g) => ({ name: c.name, group: groupOf(c), id: g.id, text: g.fields.text ?? null, cause: g.fields.cause ?? null, since: at.replyOf(g.opened), turns: turnsSince(at, played, at.order.get(g.opened) ?? 0) })),
  );
  const counted = valueOf([...new Map(rows.map((r) => [r.name, r])).values()]);
  for (const group of UNPERCEIVED_GROUPS) (counted.by as Record<string, number>)[group] = Math.max(0, ...rows.filter((r) => r.group === group).map((r) => r.turns));
  return { ...counted, count: Math.max(0, ...rows.map((r) => r.turns)), rowGroups: { proposed: memberships(rows) }, fields: { proposed: rows.map((r) => ({ who: r.name, casting: r.group, id: r.id, text: r.text, cause: r.cause, since: r.since, turns: r.turns })) } };
}

/** The cast's facts, in the shape the turn lane's facts registry takes an area's (`FactSource`). */
export interface CastFacts {
  area: "cast";
  defs: readonly FactDef[];
  read(scope: Scope, names: readonly string[], agent?: AgentRef): Promise<Record<string, FactValue>>;
}

/** Who on a stage has no perception of a turn, each once: the cast's character (null: one the cast does not hold), their name, casting group, and the turns. */
interface Gap {
  character: string | null;
  name: string;
  group: Group;
  turns: string[];
}

/** A moment, as a stage reads it: the story's date and time and the place; none where either is not known. */
function momentOf(stage: StageRead | undefined): string | null {
  return stage?.time == null || stage.place == null ? null : `${stage.time}\n${nameKey(stage.place)}`;
}

function memberships(rows: readonly Pick<Gap, "group">[]): string[][] {
  return rows.map((row) => [row.group]);
}

function valueOf(gaps: readonly Pick<Gap, "name" | "group">[], fields?: FactValue["fields"], rowGroups?: FactValue["rowGroups"]): FactValue {
  const by: Record<string, number> = {};
  const namesBy: Record<string, string[]> = {};
  for (const group of UNPERCEIVED_GROUPS) {
    namesBy[group] = gaps.filter((g) => g.group === group).map((g) => g.name);
    by[group] = namesBy[group].length;
  }
  return { count: gaps.length, names: gaps.map((g) => g.name), by, namesBy, ...(fields === undefined ? {} : {
    fields,
    rowGroups: rowGroups ?? Object.fromEntries(Object.keys(fields).filter((key) => Array.isArray(fields[key])).map((key) => [key, memberships(gaps)])),
  }) };
}

/** How many of the turns counted had their stage read each way. */
function readsOf(hows: readonly StageHow[]): Record<StageHow, number> {
  return { scene: hows.filter((h) => h === "scene").length, owner: hows.filter((h) => h === "owner").length, none: hows.filter((h) => h === "none").length };
}

/**
 * One character's perceptions a count holds, as its `held` field says them: its casting, how many, how large they are by `size` (each
 * as its own agent is handed it; left out where no count is given), the reply of the oldest's turn, and the turns RPE played since it.
 */
function heldOf(at: CastAt, played: ReadonlySet<string>, name: string, group: Group, untaken: readonly Untaken[], size: ((item: Untaken["item"]) => number) | null): JsonObject {
  const oldest = untaken[0] as Untaken;
  const sized: JsonObject = size === null ? {} : { tokens: untaken.reduce((n, u) => n + size(u.item), 0) };
  return { name, casting: group, perceptions: untaken.length, ...sized, since: at.order.has(oldest.turn) ? at.replyOf(oldest.turn) : null, turns: turnsSince(at, played, oldest.index) };
}

/** A count of characters who hold what it counts: each with its group and what its field says of it. */
function heldValue(rows: readonly { name: string; group: Group; held: JsonObject }[], field: string): FactValue {
  return valueOf(rows, { [field]: rows.map((r) => r.held) });
}

/** `stage.unperceived`, `path.unperceived` and what waits for the characters' own agents, counted from the cast, from who `onStage` says was there, and from the chat's jobs `jobs` gives. */
export function castFacts(deps: {
  store: Store;
  onStage: OnStage;
  scenes: ScenesOf;
  jobs: JobsOf;
  jobMembers?: JobMembers;
  sources: SourceReader;
  playerMind(scope: Scope): Promise<boolean>;
  settings(scope: Scope): Promise<Pick<CastSettings, "dreamAfterHours">>;
  /** A text's tokens as the chat counts them, for how large what waits is (`held.tokens`); without it the counts say no size. */
  tokens?(scope: Scope): Promise<(text: string) => number>;
  /** The scenes a turn's own writes closed (`ClosedScene`), from the story record, which the host reads; without it none is read as closed by a turn. */
  closedIn?(scope: { user: string; chat: string }, turn: string): Promise<readonly ClosedScene[]>;
  /** Whether `agent` already ran a prior piece in any of `turns` (the turns of the current scene); without it, `scene.opened.carried` checks whether any earlier turn on the path was already in that scene. */
  priorPieceInScene?(input: { user: string; chat: string; turns: readonly string[]; agent: AgentRef }): Promise<boolean> | boolean;
}): CastFacts {
  return {
    area: "cast",
    defs: CAST_FACT_DEFS,
    async read(scope, names, agent) {
      const user = deps.store.user(scope.user);
      const wanted = { stage: names.includes("stage.unperceived"), path: names.includes("path.unperceived"), older: names.includes("cast.base.older"), lacking: names.includes("cast.base.lacking"), history: names.includes("scene.history.owed"), proposed: names.includes("cast.growth.proposed"), growthWaits: names.includes("cast.growth.waiting"), mind: names.includes("cast.playerMind"), carried: names.includes("scene.opened.carried") };
      const waits = new Set(WAITING_FACTS.filter((n) => names.includes(n)));
      // His own setting for the chat, whether or not RPE has met it: 1 when his character has a mind.
      const mind: Record<string, FactValue> = wanted.mind ? { "cast.playerMind": await deps.playerMind(scope).then((on): FactValue => ({ count: on ? 1 : 0, names: [on ? "on" : "off"] })) } : {};
      // A chat RPE has not met yet has no one on stage and no character: every count is 0.
      if (user.chat(scope.chat) === null) {
        return {
          ...(wanted.stage ? { "stage.unperceived": valueOf([], { read: "none", missing: [] }) } : {}),
          ...(wanted.path ? { "path.unperceived": valueOf([], { messages: [], read: readsOf([]), missing: [] }) } : {}),
          ...Object.fromEntries([...waits].map((n) => [n, n === "path.untaken.turns" ? valueOf([]) : valueOf([], { [n === "dream.due" ? "due" : "held"]: [] })])),
          ...(wanted.older ? { "cast.base.older": { count: 0, names: [], fields: { sources: [] }, rowGroups: { sources: [] } } } : {}),
          ...(wanted.proposed ? { "cast.growth.proposed": { count: 0, names: [] } } : {}),
          ...(wanted.lacking ? { "cast.base.lacking": valueOf([], { lacking: [] }) } : {}),
          ...(wanted.history ? { "scene.history.owed": valueOf([], { held: [] }) } : {}),
          ...(wanted.growthWaits ? { "cast.growth.waiting": valueOf([], { proposed: [] }) } : {}),
          ...(wanted.carried ? { "scene.opened.carried": { count: 0, names: [] } } : {}),
          ...mind,
        };
      }
      const at = await castAt(user, scope.chat, scope.turn ?? null);
      const record = await CastRecord.read(deps.store, scope.user, at);
      // Only the turns RPE played are counted (`playedOf`, plan §7.3): a turn a migration carried was the previous build's to play, owes
      // no perception of RPE's, and its stage is not asked; what its characters took from it is in the mind files carried with them (§15.2).
      const played = await user.playedOf([...at.turns, ...(scope.turn === undefined ? [] : [scope.turn])]);
      const turn = scope.turn !== undefined && played.has(scope.turn) ? scope.turn : null;
      const earlier = at.turns.filter((t) => t !== scope.turn && played.has(t));
      const chats = await chatLine(user, scope.chat);
      const characters = await charactersOf(deps.store.db, scope.user, chats);
      // The jobs of a character's own agent that have its perceptions in hand at the reading (`inHandOf`): going on or waiting to, or ended
      // once the turn read began (what a job writes counts from the turn after it ended); one a turn after the reading started is none of them.
      const began = scope.turn === undefined ? Number.POSITIVE_INFINITY : ((await user.turn(scope.turn))?.created ?? Number.POSITIVE_INFINITY);
      const jobs = waits.size === 0 ? [] : await deps.jobs({ user: scope.user, chat: scope.chat }, began);
      const inHand = inHandOf(jobs, at, began, await playedByIn(deps.store.db, scope.user, chats));
      const waiting = waits.size === 0 ? [] : waitingOf(record, characters, played, inHand).filter((w) => w.untaken.length > 0 || waits.has("dream.due"));
      const groupOf = (character: Character): Group => castingInForce(record, character)?.as ?? "uncast";
      const asked = [...(turn !== null && (wanted.stage || wanted.lacking || wanted.carried || waits.has("stage.untaken")) ? [turn] : []), ...(wanted.path ? earlier : [])];
      const stage = asked.length === 0 ? new Map<string, StageRead>() : await deps.onStage({ user: scope.user, chat: scope.chat }, asked);

      // The turns each character holds a perception of: a turn is theirs, and so is any turn of the same moment (the story's date and
      // time as it left them, and the place), for a perception of that moment written under another turn is one of it.
      const perceivedIn = new Map<string, Set<string>>();
      for (const item of record.items.values()) {
        if (item.part !== "perception" || item.dropped) continue;
        const turns = perceivedIn.get(item.character) ?? new Set<string>();
        turns.add(perceivedTurn(item));
        perceivedIn.set(item.character, turns);
      }
      const known = new Map<string, Character | null>();
      for (const c of characters) {
        known.set(c.id, c);
        if (!known.has(c.name)) known.set(c.name, c);
      }
      const characterNamed = (said: string): Character | null => {
        if (known.has(said)) return known.get(said) ?? null;
        const trimmed = said.trim();
        const byId = characters.find((c) => c.id === trimmed);
        if (byId !== undefined) { known.set(said, byId); return byId; }
        const key = nameKey(said);
        const found = characters.filter((c) => nameKey(c.name) === key).sort((a, b) => chats.indexOf(a.chat) - chats.indexOf(b.chat))[0] ?? null;
        known.set(said, found);
        return found;
      };
      /** The characters on stage at the turn read, each once, as the cast holds them: a name it holds no character for is none of them. */
      const uniqueCharacters = (names: readonly string[]) => {
        const people = new Map<string, Character>();
        for (const name of names) {
          const c = characterNamed(name);
          if (c !== null) people.set(c.id, c);
        }
        return [...people.values()];
      };
      const onStageNow = turn === null ? [] : uniqueCharacters(stage.get(turn)?.who ?? []);
      const participants = (t: string) => stage.get(t)?.participants ?? stage.get(t)?.who ?? [];
      const settling = turn === null ? [] : uniqueCharacters(participants(turn));
      const gapsIn = async (turns: readonly string[]): Promise<Gap[]> => {
        const out = new Map<string, Gap>();
        for (const t of turns) {
          for (const said of participants(t)) {
            const character = characterNamed(said);
            if (character !== null && perceivedIn.get(character.id)?.has(t) === true) continue;
            const key = character?.id ?? `name:${nameKey(said)}`;
            const gap = out.get(key) ?? { character: character?.id ?? null, name: character?.name ?? said.trim(), group: character === null ? "uncast" : groupOf(character), turns: [] };
            if (!gap.turns.includes(t)) gap.turns.push(t);
            out.set(key, gap);
          }
        }
        // The moments of the other turns on the path they hold perceptions of, read once.
        const others = [...new Set([...out.values()].flatMap((g) => [...(g.character === null ? [] : (perceivedIn.get(g.character) ?? []))].filter((t) => !stage.has(t) && at.order.has(t))))].sort((a, b) => (at.order.get(a) ?? 0) - (at.order.get(b) ?? 0));
        const more = others.length === 0 ? new Map<string, StageRead>() : await deps.onStage({ user: scope.user, chat: scope.chat }, others);
        const moment = (t: string): string | null => momentOf(stage.get(t) ?? more.get(t));
        return [...out.values()].flatMap((g) => {
          const theirs = [...(g.character === null ? [] : (perceivedIn.get(g.character) ?? []))].map(moment).filter((m): m is string => m !== null);
          const turns = g.turns.filter((t) => {
            const m = moment(t);
            return m === null || !theirs.includes(m);
          });
          return turns.length === 0 ? [] : [{ ...g, turns }];
        });
      };
      /** Each one's turns with no perception: the reply's number, the story's date and time, the place. */
      const missingOf = (gaps: readonly Gap[]): JsonObject[] =>
        gaps.map((g) => ({ name: g.name, casting: g.group, turns: g.turns.map((t) => ({ message: at.replyOf(t), time: stage.get(t)?.time ?? null, place: stage.get(t)?.place ?? null })) }));

      const values: Record<string, FactValue> = {};
      if (wanted.stage) {
        const gaps = turn === null ? [] : await gapsIn([turn]);
        values["stage.unperceived"] = valueOf(gaps, { read: (turn === null ? null : stage.get(turn)?.how) ?? "none", missing: missingOf(gaps) });
      }
      if (wanted.path) {
        const gaps = await gapsIn(earlier);
        const byMessage = new Map<number, Set<Group>>();
        for (const gap of gaps) for (const t of gap.turns) {
          const message = at.replyOf(t);
          if (message === null) continue;
          const groups = byMessage.get(message) ?? new Set<Group>();
          groups.add(gap.group);
          byMessage.set(message, groups);
        }
        const messages = [...byMessage.keys()].sort((a, b) => a - b);
        values["path.unperceived"] = valueOf(gaps, { messages, read: readsOf(earlier.map((t) => stage.get(t)?.how ?? "none")), missing: missingOf(gaps) }, {
          missing: memberships(gaps),
          messages: messages.map((m) => [...byMessage.get(m)!]),
        });
      }
      const addressOf = (character: Character): string | null => {
        const session = sessionOf(character, castingInForce(record, character));
        return session === null ? null : `@${session.key}`;
      };
      const parked = (character: Character) => {
        const casting = castingInForce(record, character);
        return casting?.parked === true && sessionOf(character, casting)?.definition === "character";
      };
      if (waits.size > 0) Object.assign(values, await waitingValues({ deps, scope, at, played, record, waiting, groupOf, waits, busy: (character) => inHand(character).length > 0, onStage: settling, addressOf, parked }));
      if (wanted.older) {
        try {
          values["cast.base.older"] = await baseOlder(deps, scope, chats);
        } catch {
          // Lumiverse cannot be read now: this fact is left out, as a fact the host cannot give is.
        }
      }
      if (wanted.proposed) values["cast.growth.proposed"] = growthProposed(record, characters);
      if (wanted.growthWaits) values["cast.growth.waiting"] = growthWaiting(record, characters, at, played, scope.turn ?? null, groupOf);
      if (wanted.lacking) {
        const pm = await deps.playerMind(scope);
        values["cast.base.lacking"] = await baseLacking(deps.store, scope, turn, onStageNow, groupOf, pm);
      }
      if (wanted.history) values["scene.history.owed"] = historyOwed(record, turn === null || deps.closedIn === undefined ? [] : await deps.closedIn({ user: scope.user, chat: scope.chat }, turn), characterNamed, groupOf);
      if (wanted.carried) {
        values["scene.opened.carried"] = await sceneOpenedCarried({
          deps,
          scope,
          agent,
          turn,
          earlier,
          chats,
          record,
          characters,
          present: turn === null ? [] : (stage.get(turn)?.who ?? []),
        });
      }
      Object.assign(values, mind);
      return values;
    },
  };
}

/** What `waitingValues` counts from. */
interface WaitingInput {
  deps: { store: Store; scenes: ScenesOf; settings(scope: Scope): Promise<Pick<CastSettings, "dreamAfterHours">>; tokens?(scope: Scope): Promise<(text: string) => number> };
  scope: Scope;
  at: CastAt;
  played: ReadonlySet<string>;
  record: CastRecord;
  waiting: readonly Waiting[];
  groupOf(character: Character): Group;
  waits: ReadonlySet<(typeof WAITING_FACTS)[number]>;
  /** The characters on stage at the turn read. */
  onStage: readonly Character[];
  /** Whether a job of the character's own agent has its perceptions in hand at the reading (`InHand`). */
  busy(character: Character): boolean;
  /** The address of the session that plays a character, as a `say` takes it (`@character:<id>`, `@ensemble:<group key>`); null: none plays it. */
  addressOf(character: Character): string | null;
  /** Whether a character's casting parks it: its session rests and is not woken. */
  parked(character: Character): boolean;
}

/** The facts of what waits for the characters' own agents, those of `waits` alone. */
async function waitingValues(input: WaitingInput): Promise<Record<string, FactValue>> {
  const { at, played, waiting, groupOf, waits, scope } = input;
  const out: Record<string, FactValue> = {};
  // A perception's size as its character's own agent is handed it, which a take-in's batches are cut by: the same measure wherever a backlog is said.
  const count = (await input.deps.tokens?.(scope)) ?? null;
  const reading = { record: input.record, clock: await castClockOffThread(input.deps.store, scope.user, scope.chat, scope.turn ?? null) };
  const size = count === null ? null : (item: Untaken["item"]): number => perceptionTokens(reading, item, count);
  // Each row with the address of the session that plays its character (`sessionOf`): what a word or a job for its memory work goes to.
  const rowOf = (w: Waiting, untaken: readonly Untaken[], more: JsonObject = {}) => ({ name: w.character.name, group: groupOf(w.character), held: { ...heldOf(at, played, w.character.name, groupOf(w.character), untaken, size), session: input.addressOf(w.character) as string, ...more } });
  // What waits is counted only for the characters a session plays: nobody can take in what one no session plays perceived. Nor for
  // one parked: its session rests and is not woken; the user's own presses and the job in order still reach it.
  const playedBy = waiting.filter((w) => input.addressOf(w.character) !== null && !input.parked(w.character));

  if (waits.has("stage.untaken")) {
    const here = new Set(input.onStage.map((c) => c.id));
    out["stage.untaken"] = heldValue(
      playedBy.filter((w) => here.has(w.character.id) && w.untaken.length > 0).map((w) => rowOf(w, w.untaken)),
      "held",
    );
  }
  // Of earlier turns: those of the path before the turn read (a job's, placed on the path, among them).
  const earlierOf = (w: Waiting): Untaken[] => w.untaken.filter((u) => u.turn !== scope.turn);
  if (waits.has("path.untaken")) out["path.untaken"] = heldValue(playedBy.flatMap((w) => (earlierOf(w).length > 0 ? [rowOf(w, earlierOf(w))] : [])), "held");

  if (waits.has("path.untaken.turns") || waits.has("scene.untaken")) {
    // The scene a perception is of is the scene of the turn it is of, whenever it was written. In the path's order, so each state read
    // there folds on from the one before it.
    const turns = [...new Set(waiting.flatMap((w) => w.untaken.map((u) => u.of)))].filter((t) => at.order.has(t)).sort((a, b) => (at.order.get(a) ?? 0) - (at.order.get(b) ?? 0));
    const scenes = await input.deps.scenes({ user: scope.user, chat: scope.chat }, turns, scope.turn ?? null);
    const closedOf = (u: Untaken): string | null => {
      const scene = scenes.of.get(u.of) ?? null;
      return scene !== null && scenes.closed.has(scene.id) ? scene.id : null;
    };
    if (waits.has("path.untaken.turns")) {
      const measured = playedBy.flatMap((w) => {
        const open = earlierOf(w).filter((u) => closedOf(u) === null);
        return open.length === 0 ? [] : [{ name: w.character.name, group: groupOf(w.character), turns: turnsSince(at, played, (open[0] as Untaken).index) }];
      });
      const counted = valueOf(measured);
      for (const group of UNPERCEIVED_GROUPS) (counted.by as Record<string, number>)[group] = Math.max(0, ...measured.filter((m) => m.group === group).map((m) => m.turns));
      out["path.untaken.turns"] = { ...counted, count: Math.max(0, ...measured.map((m) => m.turns)) };
    }
    if (waits.has("scene.untaken")) {
      const rows = playedBy.flatMap((w) => {
        const of = w.untaken.filter((u) => closedOf(u) !== null);
        if (of.length === 0) return [];
        const named = [...new Set(of.map((u) => closedOf(u) as string))].map((id) => scenes.closed.get(id)?.title ?? id);
        return [rowOf(w, of, { scenes: named })];
      });
      out["scene.untaken"] = heldValue(rows, "held");
    }
  }

  if (waits.has("dream.due")) out["dream.due"] = await dreamDue(input);
  return out;
}

/**
 * `dream.due`: each character for whom, since it last dreamt (or its first perception RPE recorded, if it never has), a sleep began or
 * the setting's story hours passed. A sleep begins at a turn RPE played whose world state has its person asleep, after the turn before it
 * on the path did not; a dream had while asleep is not asked for again until it wakes and sleeps again.
 */
async function dreamDue(input: WaitingInput): Promise<FactValue> {
  const { deps, scope, at, played, waiting, groupOf } = input;
  const u = deps.store.user(scope.user);
  const hours = (await deps.settings(scope)).dreamAfterHours;
  const now = (await castClock(deps.store, scope.user, scope.chat, scope.turn ?? null))?.now ?? null;
  const ctx = await worldAt(deps.store, scope.user, scope.turn ?? null, null, scope.chat);
  const rows: { name: string; group: Group; held: JsonObject }[] = [];
  const asked = waiting.flatMap((w) => {
    // Where it is counted from: its last dream, else its first perception on a turn RPE played; a character that has perceived nothing has lived nothing to dream of.
    const from = w.dreamt ?? firstPerceived(input.record, w.character, played);
    // One run of its agent at a time: a job of its own agent going on, or not yet counted, has what it has lived in hand; the dream waits for it.
    if (from === undefined || input.busy(w.character)) return [];
    // A dream of a job's that is placed on no turn of the path came after every turn but the one read.
    const index = at.order.get(from.turn) ?? at.turns.length - 2;
    const found = ctx === null ? null : personOfCharacter(ctx, w.character);
    return [{ w, from, index, person: found !== null && "id" in found ? found.id : null }];
  });
  const asleepAt = await sleepersAlong(deps.store, u, at, played, asked.flatMap((a) => (a.person === null ? [] : [{ person: a.person, after: a.index }])));
  for (const { w, from, index, person } of asked) {
    const passed = now === null || from.at === null ? null : (now - from.at) / 60;
    let slept = false;
    if (person !== null) {
      for (let i = Math.max(0, index + 1); i < at.turns.length && !slept; i++) {
        const t = at.turns[i] as string;
        if (!played.has(t) || !asleepAt(person, t)) continue;
        const before = i === 0 ? undefined : at.turns[i - 1];
        slept = before === undefined || !asleepAt(person, before);
      }
    }
    if (!slept && (passed === null || passed < hours)) continue;
    const dreamt = w.dreamt !== null && at.order.has(w.dreamt.turn) ? at.replyOf(w.dreamt.turn) : null;
    rows.push({ name: w.character.name, group: groupOf(w.character), held: { name: w.character.name, casting: groupOf(w.character), hours: passed === null ? null : Math.round(passed * 10) / 10, slept, dreamt } satisfies Record<string, JsonValue> });
  }
  return heldValue(rows, "due");
}

/**
 * Whether each of the people asked has the world state put asleep at the turns `dream.due` reads for them: every turn RPE played after
 * where each is counted from (`after`, its place on the path), and the turn before each. Read in one walk along the path, oldest first,
 * each state folded on from the one before it, inside `Store.afar`: a fold too long for RPE's thread, or with no state held on its path,
 * runs on a worker thread, and the walk goes on from the turn it was refused at, what it read before kept, for the store holds only a
 * chat's few newest states.
 */
async function sleepersAlong(store: Store, u: UserStore, at: CastAt, played: ReadonlySet<string>, asked: readonly { person: string; after: number }[]): Promise<(person: string, turn: string) => boolean> {
  const asleep = new Map<string, ReadonlySet<string>>();
  if (asked.length === 0) return () => false;
  const people = [...new Set(asked.map((a) => a.person))];
  const turns = new Set<string>();
  for (let i = Math.max(0, Math.min(...asked.map((a) => a.after + 1))); i < at.turns.length; i++) {
    const t = at.turns[i] as string;
    if (!played.has(t)) continue;
    if (i > 0) turns.add(at.turns[i - 1] as string);
    turns.add(t);
  }
  for (const t of turns) {
    if (asleep.has(t)) continue;
    const entities = (await u.stateAt(t)).state.world.entities;
    asleep.set(t, new Set(people.filter((p) => entities[p]?.fields.activity === ASLEEP)));
  }
  return (person, t) => asleep.get(t)?.has(person) === true;
}

/** A character's first perception standing on the record of a turn RPE played (or of a job's, placed on the path): its turn and story time. */
function firstPerceived(record: CastRecord, character: Character, played: ReadonlySet<string>): { turn: string; at: number | null } | undefined {
  const { order, turns } = record.at;
  const all = record
    .of(character.id, "perception")
    .map((item) => ({ turn: perceivedTurn(item), at: item.at }))
    .filter((p) => !order.has(p.turn) || played.has(p.turn))
    .sort((a, b) => (order.get(a.turn) ?? turns.length) - (order.get(b.turn) ?? turns.length));
  return all[0];
}

/**
 * `scene.opened.carried` (`4.01-tasks.md` 4.71 (e)): 1 (with `names` listing the present people
 * carried toward) for a played person's session at the first piece of an open scene in which
 * someone present is one they carry something toward (`carriedToward`); 0 otherwise.
 */
async function sceneOpenedCarried(input: {
  deps: {
    store: Store;
    scenes: ScenesOf;
    jobMembers?: JobMembers;
    priorPieceInScene?(arg: { user: string; chat: string; turns: readonly string[]; agent: AgentRef }): Promise<boolean> | boolean;
  };
  scope: Scope;
  agent: AgentRef | undefined;
  turn: string | null;
  earlier: readonly string[];
  chats: readonly string[];
  record: CastRecord;
  characters: readonly Character[];
  present: readonly string[];
}): Promise<FactValue> {
  const { deps, scope, agent, turn, earlier, chats, record, characters, present } = input;
  if (agent === undefined || agent.plays === undefined || turn === null || present.length === 0) {
    return { count: 0, names: [] };
  }
  const group = playsGroup(agent) ? groupsOn(record, characters).get(groupKey(agent.plays)) : undefined;
  const members = !group ? [] : agent.job === undefined ? group.members : await deps.jobMembers?.(scope, agent.job, group) ?? [];
  const names: string[] = [];
  if (!(await obsoletePersonal(deps.store, scope, agent))) {
    const reading: OwnReading = {
      store: deps.store,
      user: scope.user,
      chat: scope.chat,
      chats,
      turn,
      job: agent.job ?? null,
      record,
      clock: await castClock(deps.store, scope.user, scope.chat, turn),
    };
    const seen = new Set<string>();
    const add = (who: string): void => {
      const k = nameKey(who);
      if (!seen.has(k)) {
        seen.add(k);
        names.push(who);
      }
    };
    if (playsGroup(agent)) {
      const presentKeys = new Set(present.map(nameKey));
      for (const m of members) {
        if (!presentKeys.has(nameKey(m.character.name))) continue;
        for (const carried of await carriedToward(reading, m.character, present)) add(carried.who);
      }
    } else {
      const self = await findCharacter(deps.store.db, scope.user, chats, agent.plays!);
      if (self !== null) {
        for (const carried of await carriedToward(reading, self, present)) add(carried.who);
      }
    }
  }
  if (names.length === 0) return { count: 0, names: [] };

  // Check whether `turn` itself lies in an open scene before walking `earlier` turns.
  const atTurn = await deps.scenes({ user: scope.user, chat: scope.chat }, [turn], turn);
  const current = atTurn.of.get(turn) ?? null;
  if (current === null || atTurn.closed.has(current.id)) return { count: 0, names: [] };

  const scenes = earlier.length === 0 ? atTurn : await deps.scenes({ user: scope.user, chat: scope.chat }, [...earlier, turn], turn);
  const sceneTurns = [...earlier.filter((t) => scenes.of.get(t)?.id === current.id), turn];
  if (deps.priorPieceInScene !== undefined) {
    if (await deps.priorPieceInScene({ user: scope.user, chat: scope.chat, turns: sceneTurns, agent })) {
      return { count: 0, names: [] };
    }
  } else if (sceneTurns.length > 1) {
    return { count: 0, names: [] };
  }

  return { count: 1, names };
}
