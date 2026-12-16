// §5.5. Scene positions are decimal ordinals in one authorized turn and scene.
// An absent fact is unknown. A viewer of the page is never added to the story.
import type { Ref, ScopeRef } from "./api";

export type SceneSquare = [number, number]; // one-based, column then row
export interface SceneRoom {
  grid: string;
  place: string;
  width: number;
  height: number;
  rows: string[];
  doors: { square: SceneSquare; state: "open" | "closed" | "locked" }[];
  exits: { square: SceneSquare; state: "open" | "closed" | "locked" }[];
  exitsKnown: boolean;
  fixtures: { id: string; square: SceneSquare }[];
  positions: { id: string; square: SceneSquare }[];
}

export type SceneFact =
  | { kind: "room"; room: SceneRoom }
  | { kind: "position"; entity: string; place: string; from: SceneSquare | null; to: SceneSquare | null; path: SceneSquare[] | null }
  | { kind: "sight"; viewer: string; from: SceneSquare; to: SceneSquare; seen: boolean; clear: boolean; lit: boolean }
  | { kind: "attendance"; person: string; transition: "arrived" | "left"; place: string }
  | { kind: "seat"; person: string; table: string }
  | { kind: "speech" | "aside"; window: string; line: string | null; text: string; to: string[] | null; returnBeat: string | null }
  | { kind: "witness"; person: string; table: string; lines: string[] }
  | { kind: "correction"; person: string; lines: string[] }
  | { kind: "intent" | "reaction"; text: string }
  | { kind: "trial"; action: "open" | "keep" | "drop" | "keepUntil"; name: string; status: "open" | "kept" | "dropped"; keptUntil: number | null }
  | { kind: "attempt"; action: string; target: string | null; result: string | null; roll: string | null; harm: number | null; reachable: boolean | null }
  | { kind: "odds"; action: string; chances: Record<string, number> | null; dc: number | null }
  | { kind: "roll"; total: number; outcome: string | null; notation: string | null }
  | { kind: "ruling"; decision: string; reason: string | null; at: SceneSquare | null }
  | { kind: "consequence"; op: string }
  | { kind: "window"; window: string; part: string; version: number }
  | { kind: "part"; part: string; order: number }
  | { kind: "decision"; approved: boolean };

export type SceneStage = "rehearsal" | "proposal" | "approval" | "actual" | "consequence"
  | "draft" | "release" | "replacement" | "correction";

export type SceneEvent = SceneFact & {
  id: string;
  seq: string;
  scene: string;
  beat: string | null;
  take: string | null;
  trial: string | null;
  clock: number | null;
  stage: SceneStage;
  actor: string | null;
  playedBy: { definition: string; key: string; membershipRev: string } | null;
  voice: string | null;
  understudy: boolean | null;
  audience: string[] | null;
  respondsTo: Ref | null;
  parallelGroup: string | null;
  basis: Ref[];
  sourceRef: Ref;
  generation: string;
  changeRef: Ref | null;
  supersedes: Ref | null;
  roomRev: Ref | null;
};

export interface SceneQuery {
  turn: string;
  beat?: string;
  take?: string;
  after?: string;
  at?: string;
  cursor?: string;
}

export interface ScenePage {
  scope: ScopeRef;
  generation: string;
  asOf: string;
  high: string;
  through: string;
  items: SceneEvent[];
  gaps: { seq: string; reason: "missing" | "unreadable" | "oversize" }[];
  more: boolean;
  next?: string;
}
