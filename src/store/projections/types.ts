// 4.1.1 §4. A scope always includes the authenticated user. "~" denotes the chat before its first turn.
import type { EntityState } from "../../engine/state";
import type { JsonObject } from "../../shared/json";
import type { WorldDoc } from "../../shared/world";
import type { Thing } from "../search";
import type { DueEntry } from "../world-state";

export type Scope = [user: string, chat: string, node: string, reality: string];
export interface ProjectionOptions { node?: string | null; reality?: string | null }
export interface Page extends ProjectionOptions { limit?: number; offset?: number }
export interface Browse extends ProjectionOptions {
  at: string | null; holder: string | null; here: string | null | undefined;
  tier: string | undefined; gone: string; after: string | undefined; limit: number | undefined;
}
export interface EntityFilter extends Page { entitiesOnly?: boolean; ids?: readonly string[]; kind?: string; place?: string; holder?: string; standing?: string }
export interface SearchFilter extends EntityFilter { query: string; omitQuests?: boolean }
export interface RelationFilter extends Page { entityId?: string; kind?: string }
export interface CastFilter extends Page { name?: string; ids?: readonly string[] }
export interface StoryFilter extends Page { kind?: string; sceneId?: string; status?: string }
export interface DueFilter extends Page { phase?: "slot" | "next"; before?: number; after?: number }

export interface ProjectionMark {
  user: string; chat: string; node: string; reality: string; fingerprint: string;
  fold_mark: number; source_mark: string; updated_at: number; scene: number; clock: number; revision: string;
  entity_count: number; relation_count: number; cast_count: number; story_count: number; due_count: number;
}
export interface EntityRow {
  id: string; ref: string; kind: string; name: string; holder: string | null; place: string | null;
  standing: string | null; summary: string; doc: EntityState | WorldDoc["places"][string] | JsonObject;
}
export interface RelationRow { id: string; kind: string; from: string; to: string; label: string; doc: EntityState["relations"][number] }
export interface CastRow { characterId: string; name: string; personId: string | null; standing: string | null; location: string | null; doc: JsonObject }
export interface StoryRow { itemId: string; kind: string; sceneId: string | null; status: string; ord: number; doc: JsonObject }
export type DueRow = DueEntry & { dueId: string };
export type EntitySlice = EntityRow[];
export type CastSlice = CastRow[];
export type StorySlice = StoryRow[];
export type DueSlice = DueRow[];
export interface BoardWorldSummary extends ProjectionMark {
  entities: EntitySlice; cast: CastSlice; story: StorySlice; due: DueSlice;
}
export type Word = [word: string, score: number, matched: string];
export interface ProjectedEntity extends EntityRow { category: string; ord: number; search: Thing | null; words: Word[]; level: string | null; provenance?: string }
export interface Timed { entry: DueEntry; refs: (string | null)[] }
export interface TurnSpan {
  turn: string;
  from: number;
  to: number;
  revision: string;
  recorded: boolean;
  place: string | null;
  names: Record<string, string>;
  schedules: string[];
  more: number | null;
  limit: number;
}
export interface StoryPosition {
  chapter?: string | null;
  scene?: string | null;
  messages?: { number: number; id: string }[];
  span: { from: number | null; to: number | null } | null;
  numbers: Record<string, number | null>;
  replies: Record<string, number | null>;
}
export interface StoryMeta {
  coverage: { count: number; hidden: number[];
    stretches: { from: number; to: number; covered: boolean; beats: boolean; summarized: boolean }[] };
  scene: string | null;
  chapter: string | null;
  counts: Record<string, number>;
}
export interface ProjectionData {
  nativeTurn?: string;
  otherRefs: string;
  layout?: { meta: StoryMeta; rows: Record<string, StoryPosition> };
  reality: string; scene: boolean; clock: number; revision: string;
  context: string; tree: string; missed: string; span: string | null;
  entities: ProjectedEntity[]; relations: RelationRow[]; cast: CastSlice; story: StorySlice;
  due: Timed[]; elapsed: DueEntry[]; slots: DueEntry[];
}
