// Off-screen life, the gm's view of it (plan 3.2.2 build 4, §2.1.8, task 4.9): `offscreen:due`, what the gm lane is handed of the
// people of the story who are out of the scene, so that its settle can play, tell or step the time that passed for them. It only reads
// and lays out: who is out of the scene and not parked (principals and supporting characters, extras where their dial plays them),
// each with its casting, group, session, reality, whereabouts, intention and time meant for, the story time its life off-screen was
// played to (`away.played_to`) or, where none was, the time it left the scene (the first write of its away item since it was last
// taken back), the story minutes not yet played, and how it is played (its sheet's `offscreen` over its casting's dial, principals
// together or alone by place); grouped by the place they are at, so who else is there shows; each span marked short of the shortest
// worth playing or past the longest one scene plays. Beside them: the off-screen scenes under way (the chat's jobs started `for:
// offscreen`), each reality where no principal stands with its clock and its dial, and the world's dial.
//
// Code starts no scene, decides nobody's part and passes no time: the gm does, by its guidance (`.skills/offscreen/SKILL.md`). The
// view's text holds nothing that moves by itself (no clock time of the machine, no count of calls): read again with nothing changed, it
// is the same. It is the omniscient side's: an agent that plays a character is given nothing of it. Its words are its prompt part's
// (`.prompts/offscreen-due.md`); code lays out the fields and writes no word around them.

import type { AgentRef, JobView, JsonObject, Log, Scope } from "rp-harness/contract";
import type { PromptPart } from "../app/guidance";
import { castClock } from "../cast/kit";
import { castAt } from "../cast/path";
import { awayItemId, type CastItem, type CastingInForce, castingInForce, CastRecord, type Character, charactersOf, chatLine, findCharacter, type OffscreenMode, sheetSettings } from "../cast/record";
import { sessionKeyOf } from "../cast/views";
import { calendarOf, formatClock } from "../engine/calendar";
import { awayTo, isGone, placeOfEntity } from "../engine/scope";
import type { WorldDoc } from "../shared/world";
import { inReality, type RealityListed, realitiesOf, type Store, type StoreState } from "../store";
import { clockRecorded } from "../store/blank";
import { storyAt } from "../story/path";
import { countedOn, stageAt } from "../turn/stage";
import type { OffscreenSettings } from "./settings";

/** The view's name, as a definition's `given:` names it, and the prompt part that lays it out. */
export const OFFSCREEN_VIEW = "offscreen:due";
export const OFFSCREEN_PART = "offscreen-due";

/** The purpose an off-screen scene's job is started for (`job_start {for: "offscreen"}`): what tells the chat's off-screen scenes from its other jobs. */
export const OFFSCREEN_FOR = "offscreen";

/** The states a job is still under way in: waiting for a place, held, at work, or asking its owner. */
export const UNDER_WAY = ["queued", "held", "running", "asking"] as const satisfies readonly JobView["state"][];

/** Whether a job is an off-screen scene still under way. */
export function offscreenUnderWay(job: Pick<JobView, "for" | "state">): boolean {
  return job.for === OFFSCREEN_FOR && (UNDER_WAY as readonly string[]).includes(job.state);
}

/** What the view reads, from the areas that hold it. */
export interface OffscreenDeps {
  store: Store;
  /** The prompt parts in force at a scope. */
  parts(scope: Scope): { part(name: string): Promise<PromptPart | undefined> };
  /** The dials of off-screen life in force at a scope. */
  settings(scope: Scope): Promise<OffscreenSettings>;
  /** The chat's jobs still under way, as the harness keeps them; none where no harness is at hand. */
  jobs(user: string, chat: string): Promise<readonly JobView[]>;
  log: Log;
}

/** A state's clock as the world's calendar writes it, where play has set it; null where it has not, or its world is not found. */
function clockText(store: Store, state: StoreState): string | null {
  const doc = store.env.worlds(state.world.revision);
  if (doc === undefined || !clockRecorded(state)) return null;
  return formatClock(calendarOf(store.env.registry.context(doc, state.world).world), state.world.clock);
}

/** The reality a person stands in, present and not gone: the first that holds them so; else the one the scene's reality marks them away to; null where none does. */
function realityOfPerson(state: StoreState, realities: readonly RealityListed[], person: string): { listed: RealityListed; state: StoreState } | null {
  for (const listed of realities) {
    const there = inReality(state, listed.id);
    if (there === undefined) continue;
    const e = there.world.entities[person];
    if (e !== undefined && awayTo(e) === null && !isGone(there.world, person)) return { listed, state: there };
  }
  const to = awayTo(state.world.entities[person]);
  const listed = to === null ? undefined : realities.find((r) => r.id === to);
  const there = listed === undefined ? undefined : inReality(state, listed.id);
  return listed === undefined || there === undefined ? null : { listed, state: there };
}

/** What an away item says while it stands: its fields, and the story time of its first write since it was last taken back (when the person left the scene); null where it was taken back, or there is none. */
function awayOf(item: CastItem | undefined): { fields: JsonObject; left: number | null } | null {
  if (item === undefined || item.dropped) return null;
  let from = 0;
  item.rows.forEach((row, i) => {
    if (row.value.drop === true) from = i + 1;
  });
  return { fields: item.fields, left: item.rows[from]?.at ?? null };
}

const textOf = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/** One person out of the scene, as the view reads them before they are laid out. */
interface Out {
  character: Character;
  casting: CastingInForce;
  sheet: OffscreenMode | null;
  /** Where they are, as a key of the reality and the place (null: no place known, so nobody is known to be with them), and in words. */
  key: string | null;
  where: string | null;
  reality: RealityListed | null;
  fields: JsonObject;
}

/** How a person is played off-screen, and whether their sheet said so: the sheet's over the dial of their casting (a principal's by whether another principal is at their place). */
function playedAs(o: Out, s: OffscreenSettings, together: boolean): { mode: OffscreenMode; sheet: boolean } {
  if (o.sheet !== null) return { mode: o.sheet, sheet: true };
  const mode = o.casting.as === "principal" ? (together ? s.together : s.alone) : o.casting.as === "supporting" ? s.supporting : s.extras;
  return { mode, sheet: false };
}

/**
 * The text of `offscreen:due` at the scope: null for a name that is not it, for a run of no chat, for an agent that plays a character
 * or a group (the view is the gm lane's), and where its part is off.
 */
export async function offscreenView(deps: OffscreenDeps, scope: Scope, agent: AgentRef, ref: string): Promise<string | null> {
  if (ref !== OFFSCREEN_VIEW || agent.plays !== undefined) return null;
  const layout = await deps.parts(scope).part(OFFSCREEN_PART);
  if (layout?.format !== "template") return null;
  const fields = await dueFields(deps, scope, agent.job ?? null);
  deps.log.debug("The gm lane was given who is due off-screen.", { agent: agent.id, key: agent.key ?? null, people: Array.isArray(fields.places) ? fields.places.length : 0 });
  return layout.render(fields).text.trim();
}

/** The view's fields at the scope, read as `job` (the job the agent works in, where it works in one) sees the chat: what it wrote counts at once. */
async function dueFields(deps: OffscreenDeps, scope: Scope, job: string | null): Promise<JsonObject> {
  const { store } = deps;
  const { user, chat } = scope;
  const turn = scope.turn ?? null;
  const u = store.user(user);
  if (u.chat(chat) === null) return { none: true };
  const s = await deps.settings(scope);
  const clock = castClock(store, user, chat, turn);
  const head: JsonObject = { ...(clock !== null && clock.text(clock.now) !== null ? { clock: clock.text(clock.now) } : {}) };
  if (!s.on) return { ...head, off: true };

  const chats = chatLine(u, chat);
  const record = CastRecord.read(store, user, castAt(u, chat, turn), job);
  const state = (turn === null ? u.headFor(chat, job) : job === null ? u.stateAt(turn) : u.stateFor(turn, job)).state;
  const doc = store.env.worlds(state.world.revision);
  const realities = realitiesOf(state, store.env.worlds);
  const many = realities.length > 1;
  const stage = stageAt(store, user, chat, turn);
  const onStage = new Set((stage === null ? [] : countedOn(stage).who).flatMap((said) => findCharacter(store.db, user, chats, said)?.id ?? []));

  const out: Out[] = [];
  /** The realities a principal stands in, parked or not, on stage or not. */
  const withPrincipal = new Set<string>();
  for (const character of charactersOf(store.db, user, chats)) {
    const casting = castingInForce(record, character);
    if (casting === null) continue;
    const there = character.person === null ? null : realityOfPerson(state, realities, character.person);
    if (casting.as === "principal") withPrincipal.add(there?.listed.id ?? realities[0]?.id ?? "");
    // The owner's character is never played off-screen: the player plays it.
    if (casting.parked || onStage.has(character.id) || (doc !== undefined && character.person === doc.pov)) continue;
    const away = awayOf(record.items.get(awayItemId(character.id)));
    const placeDoc: WorldDoc | undefined = there === null ? doc : (store.env.worlds(there.state.world.revision) ?? doc);
    // Where they are: the place their away item names by ref, else where the world places them in their reality.
    const placeRef = textOf(away?.fields.place_ref)?.replace(/^place:/, "") ?? (there === null || character.person === null ? null : placeOfEntity(there.state.world, character.person));
    const realityKey = there?.listed.id ?? "";
    const named = placeRef === null ? undefined : placeDoc?.places[placeRef]?.name;
    const where = named ?? textOf(away?.fields.place) ?? textOf(away?.fields.whereabouts);
    const playedTo = typeof away?.fields.played_to_at === "number" ? away.fields.played_to_at : null;
    const from = playedTo ?? away?.left ?? null;
    const minutes = clock === null || from === null ? null : Math.max(0, clock.now - from);
    // The time their intention is meant for, as the clock writes it where the write read one, else in the words it was given.
    const until = (typeof away?.fields.until_at === "number" ? clock?.text(away.fields.until_at) : null) ?? textOf(away?.fields.until);
    const fields: JsonObject = {
      name: character.name,
      id: character.id,
      casting: casting.as,
      ...(casting.group !== null ? { group: casting.group } : {}),
      ...(casting.as !== "extra" ? { session: sessionKeyOf(character, casting).key } : {}),
      ...(away === null ? { unrecorded: true } : {}),
      ...(textOf(away?.fields.whereabouts) !== null ? { whereabouts: textOf(away?.fields.whereabouts) } : {}),
      ...(textOf(away?.fields.intention) !== null ? { intention: textOf(away?.fields.intention) } : {}),
      ...(until !== null ? { until } : {}),
      ...(from !== null ? { from: clock?.text(from) ?? String(from), ...(playedTo !== null ? { played_to: true } : { left: true }) } : {}),
      ...(minutes !== null ? { minutes } : {}),
      ...(minutes !== null && minutes < s.shortestMinutes ? { short: true } : {}),
      ...(minutes !== null && s.longestMinutes !== null && minutes > s.longestMinutes ? { long: true, scenes: Math.ceil(minutes / s.longestMinutes) } : {}),
    };
    out.push({ character, casting, sheet: sheetSettings(store.db, user, chats, character.id).offscreen, key: placeRef === null ? null : `${realityKey}\u0000${placeRef}`, where, reality: there?.listed ?? null, fields });
  }

  // Principals together are those at one place with another principal out of the scene; each place's people listed together, in the order the cast holds them.
  const principalsAt = new Map<string, number>();
  for (const o of out) if (o.key !== null && o.casting.as === "principal") principalsAt.set(o.key, (principalsAt.get(o.key) ?? 0) + 1);
  const places: { key: string | null; where: string | null; reality: RealityListed | null; together: boolean; people: JsonObject[] }[] = [];
  for (const o of out) {
    const together = o.key !== null && (principalsAt.get(o.key) ?? 0) > 1;
    const played = playedAs(o, s, together);
    // An extra is listed only where it is played: the rest are not looked at once they leave.
    if (o.casting.as === "extra" && played.mode === "off") continue;
    const person = { ...o.fields, mode: played.mode, [played.mode]: true, ...(played.sheet ? { by_sheet: true } : {}) };
    const at = o.key === null ? undefined : places.find((p) => p.key === o.key);
    if (at !== undefined) at.people.push(person);
    else places.push({ key: o.key, where: o.where, reality: o.reality, together: false, people: [person] });
  }
  for (const p of places) p.together = p.key !== null && (principalsAt.get(p.key) ?? 0) > 1;

  const path = storyAt(u, chat, null);
  const scenes = (await deps.jobs(user, chat)).filter(offscreenUnderWay).map((j) => {
    const message = j.scope.turn === undefined ? null : path.replyOf(j.scope.turn);
    const brief = j.brief.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
    return { job: j.id, state: j.state, agent: j.agent, ...(j.scope.turn !== undefined ? { turn: j.scope.turn } : {}), ...(message !== null ? { message } : {}), ...(brief !== "" ? { brief } : {}) };
  });
  const resting = realities
    .filter((r) => !r.scene && !withPrincipal.has(r.id))
    .map((r) => {
      const there = inReality(state, r.id);
      const text = there === undefined ? null : clockText(store, there);
      return { reality: r.id, name: r.name, ...(text !== null ? { reality_clock: text } : {}), [s.realities]: true };
    });

  return {
    ...head,
    shortest: s.shortestMinutes,
    ...(s.longestMinutes !== null ? { longest: s.longestMinutes } : {}),
    ...(places.length === 0 ? { nobody: true } : {}),
    ...(places.length > 0
      ? {
          places: places.map((p) => ({
            ...(p.where !== null ? { where: p.where } : { unplaced: true }),
            ...(many && p.reality !== null ? { reality: p.reality.name !== "" ? p.reality.name : p.reality.id } : {}),
            ...(p.together ? { together: true } : {}),
            people: p.people,
          })),
        }
      : {}),
    ...(scenes.length > 0 ? { scenes: { items: scenes } } : {}),
    ...(resting.length > 0 ? { realities: { items: resting } } : {}),
    [`world_${s.world}`]: true,
  };
}
