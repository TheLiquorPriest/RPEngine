// What the turn lane takes from the story record for the briefing (plan §8.1, §10.2).
//
// The story brief: the current scene, the threads the Author holds hot, the arcs of those the scene
// has on stage, the futures whose time has come by story time, and the player model. What goes in is
// decided by the Author's own marks, by who the scene has on stage and by due times; code ranks
// nothing and summarizes nothing. Its layout and every word around the record's own are the prompt
// part `.prompts/story-brief.md`.
//
// The record's parts for the story so far: the summaries written for chapters and scenes and every
// beat, each with the messages it stands for, in the shape `src/story/sofar` takes.

import type { JsonObject } from "rp-harness/contracts";
import type { PathEntry, Store } from "../store";
import { coverageOf } from "./cover";
import { allSpans, itemView, namesOf, storyClock } from "./kit";
import { storyAt } from "./path";
import { arcsOnStage } from "./stage";
import { nameKey, type SpanPart, type StoryItem, StoryRecord } from "./record";
import type { StoryBeat, StoryRecordParts, StorySoFarInput, StorySummary } from "./sofar/index";

/** Which record to read: whose, in which chat, at which turn (null: the chat's head). */
export interface StoryPoint {
  store: Store;
  user: string;
  chat: string;
  turn: string | null;
  /** The messages of the line the reading goes along, where it is not the chat's own (the path a generation was made on); the chat's path when left out. */
  messages?: readonly PathEntry[];
  /** Who is on stage, by name, as the turn lane reads it (`stageAt`: the open scene's people and whoever the state places in its place); the open scene's people when left out. */
  stage?: readonly string[];
}

/** A list the layout shows under one heading: the heading's block is the object, its lines the items. */
export type BriefList = { items: JsonObject[] };

/** The fields of `.prompts/story-brief.md`; a part with nothing in it is left out, so the layout shows nothing of it. (A type, not an interface, so it is a template's fields.) */
export type StoryBriefFields = {
  scene?: JsonObject;
  threads?: BriefList;
  arcs?: BriefList;
  futures?: BriefList;
  player?: BriefList;
  /** Story time now, where the chat keeps a clock. */
  now?: string;
};

export interface StoryBrief {
  /** The block as laid out; empty when the record holds nothing for it. */
  text: string;
  fields: StoryBriefFields;
}

async function readAt(point: StoryPoint): Promise<StoryRecord> {
  return await StoryRecord.read(point.store, point.user, await storyAt(point.store.user(point.user), point.chat, point.turn, point.messages));
}

/**
 * An item as the layout reads it: a list held as an object's own value (`.`), so that a block on it
 * shows once and `{{name}}` puts the names in joined, as the template syntax has it.
 */
function laidOut(view: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(view).map(([key, value]) => [key, Array.isArray(value) ? { ".": value } : value]));
}

/** The story brief for a turn: the turn being answered, or the chat's head. */
export async function storyBrief(point: StoryPoint & { layout: StorySoFarInput["layout"] }): Promise<StoryBrief> {
  const record = await readAt(point);
  const clock = await storyClock(point.store, point.user, point.chat, point.turn);
  const spans = allSpans(record);
  const view = (item: StoryItem): JsonObject => laidOut(itemView(record, item, clock, spans));
  const current = record.current("scene");
  const scene = current !== null && current.closedBy === null ? current : null;
  // Who is on stage as the turn lane reads it (R-56); with none given, the open scene's people.
  const stage = point.stage ?? (scene === null ? [] : namesOf(scene));
  const threads = record.of("thread").filter((t) => t.fields.hot === true && t.closedBy === null);
  const arcs = await arcsOnStage(point.store, point.user, point.chat, point.turn, record.of("arc"), stage);
  const futures = clock === null ? [] : record.of("future").filter((f) => f.closedBy === null && typeof f.fields.due === "number" && f.fields.due <= clock.now);
  const player = record.of("player");
  const list = (items: StoryItem[]): BriefList | undefined => (items.length > 0 ? { items: items.map(view) } : undefined);
  const parts = { threads: list(threads), arcs: list(arcs), futures: list(futures), player: list(player) };
  const fields: StoryBriefFields = { ...(scene !== null ? { scene: view(scene) } : {}) };
  for (const [name, value] of Object.entries(parts)) if (value !== undefined) fields[name as keyof typeof parts] = value;
  if (Object.keys(fields).length === 0) return { text: "", fields };
  const now = clock === null ? null : clock.text(clock.now);
  if (now !== null) fields.now = now;
  return { text: point.layout.render(fields).text.trimEnd(), fields };
}

/** The fields of `.prompts/scene-digest.md`; a part with nothing in it is left out. */
export type SceneDigestFields = {
  /** The scene before the open one, by what the record holds of it: its id, its title, the messages it spans (`span`, where the record places both ends) and its summary where one is written. */
  before?: JsonObject;
  /**
   * The messages of the open scene that lie before the ones the agent is handed, named whether or not a beat is recorded for them,
   * with the beats that lie there, oldest first; `recorded` where there is any.
   */
  earlier?: { from: number; to: number; items: JsonObject[]; recorded?: true };
};

/**
 * The scene digest (plan 3.2 §6.6): what stands in for the messages of the scene an agent is not handed. The scene before the open
 * one by its title and the summary the record holds, and the messages of the open scene that lie before `shownFrom`, the first
 * message the agent is handed (null: it is handed the whole scene), with the beats recorded for them: the stretch is named even where
 * no beat is, so that an agent is never told nothing lies there. Code writes no summary: a scene with none recorded is given by its
 * title alone, and the layout says so. Empty text when the record holds neither.
 */
export async function sceneDigest(point: StoryPoint & { layout: StorySoFarInput["layout"]; shownFrom: number | null }): Promise<{ text: string; fields: SceneDigestFields }> {
  const record = await readAt(point);
  const spans = record.spans("scene");
  const scenes = record.of("scene");
  const current = record.current("scene");
  const open = current !== null && current.closedBy === null ? current : null;
  const before = open === null ? scenes.at(-1) : scenes[scenes.indexOf(open) - 1];
  const fields: SceneDigestFields = {};
  if (before !== undefined) {
    const span = spans.get(before.id);
    const text = (name: string): JsonObject => (typeof before.fields[name] === "string" && before.fields[name].trim() !== "" ? { [name]: before.fields[name] } : {});
    fields.before = { id: before.id, ...text("title"), ...text("summary"), ...(span?.from != null && span.to != null ? { span: { from: span.from, to: span.to } } : {}) };
  }
  const start = open === null ? null : record.startOf(open);
  if (open !== null && start !== null && point.shownFrom !== null && point.shownFrom > start) {
    const items = record.of("beat").flatMap((beat): JsonObject[] => {
      const at = record.beatAt(beat);
      return at !== null && at >= start && at < point.shownFrom! && typeof beat.fields.text === "string" ? [{ id: beat.id, text: beat.fields.text, message: at }] : [];
    });
    fields.earlier = { from: start, to: point.shownFrom - 1, items, ...(items.length > 0 ? { recorded: true as const } : {}) };
  }
  if (Object.keys(fields).length === 0) return { text: "", fields };
  return { text: point.layout.render(fields).text.trimEnd(), fields };
}

/** The written summaries of a timeline part, each with the messages it stands for; one whose messages were deleted stands where the turn that wrote it does, marked. One not placed yet (its turn is still open) is left out. */
function summaries(record: StoryRecord, part: SpanPart): StorySummary[] {
  const spans = record.spans(part);
  return record.of(part).flatMap((item): StorySummary[] => {
    const span = spans.get(item.id);
    const text = item.fields.summary;
    if (typeof text !== "string") return [];
    if (span?.from != null && span.to != null) return span.to < span.from ? [] : [{ from: span.from, to: span.to, text }];
    if (item.fields.first === undefined && item.fields.last === undefined) return [];
    const at = record.at.replyOf(item.rows.findLast((r) => typeof r.value.summary === "string")?.turn ?? item.touched);
    return at === null ? [] : [{ from: at, to: at, text, gone: true }];
  });
}

/**
 * What the story so far is drawn from: chapter and scene summaries and the beats, each where it lies in the chat (a beat that stands
 * for a stretch with the last message of it), what the record holds of messages that were deleted where the turn that wrote it stands,
 * marked, and the stretches of the chat the record covers nowhere.
 */
export async function storyRecordParts(point: StoryPoint): Promise<StoryRecordParts> {
  const record = await readAt(point);
  const beats = record.of("beat").flatMap((beat): StoryBeat[] => {
    if (typeof beat.fields.text !== "string") return [];
    const { from, to } = record.beatSpan(beat);
    if (from !== null) return [{ at: from, ...(to !== null && to > from ? { to } : {}), text: beat.fields.text }];
    const at = beat.fields.message === undefined ? null : record.at.replyOf(beat.opened);
    return at === null ? [] : [{ at, text: beat.fields.text, gone: true }];
  });
  const uncovered = coverageOf(record)
    .stretches.filter((s) => !s.covered)
    .map((s) => ({ from: s.from, to: s.to }));
  return { chapters: summaries(record, "chapter"), scenes: summaries(record, "scene"), beats, uncovered };
}
