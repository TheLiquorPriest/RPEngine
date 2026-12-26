// API §§1–7, 11–12 and UX §§3, 6. A shell may supply its existing branch watch.
// Paths are relative to /api/v1. Perspective reads never reuse the referee response.
import type { CastObjection, KeysetPageReply, ReplyDraftPart, SeatTier, UnderstudyMode } from "../../kernel/types";
import type { EntityHead } from "../../kernel/cow/read";
import type { ScopedHoldStateView } from "../live-store";
import { SignInRequired, studioFetch, studioJson, studioRequests } from "../workshop/http";

export type StageRoute = "live" | "standing" | "campfire" | "map" | "conservation" | "belongings" | "epistemics" | "cast" | "story" | "quests" | "desk" | "sessions" | "forensics" | "gm" | "turns" | "actors";
export interface StagePostureProps {
  worldId: string;
  branchId: string;
  ownerSessionId?: string;
  subRoute?: string;
  focusId?: string;
  onNavigate(route: StageRoute, focusId?: string): void;
  onStepIntoSeat(seatId: string, displayName: string): void;
  client?: StageClient;
  veilOpen?: boolean;
  onRequestShowrunner?: () => void;
  connection?: import("../shell/transport").StudioTransport;
  readOnly?: boolean | string;
  asOfStateSeq?: number;
  asOfTurnSeq?: number;
  surfaceVoice?: keyof typeof import("../tokens").PALETTES;
  defaultPostureMode?: string;
  seatId?: string;
  principalKind?: import("../../kernel/types").PrincipalKind;
  fleetLink?(entityId:string): string;
  migrated?:boolean;
  crystallize?:{completed:number;total:number;activeSceneReady:boolean};
  storyCraftLink?: string;
}
export interface StageClient {
  get<T>(path: string, signal: AbortSignal, viewerSeatId?: string): Promise<T>;
  write<T>(path: string, body: object, signal?: AbortSignal, method?: string): Promise<T>;
  watch?(worldId: string, branchId: string, refresh: () => void): () => void;
}
export const enc = encodeURIComponent;
export function query(path: string, fields: Record<string, string | number | undefined>) {
  const values = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) if (value != null && value !== "") values.set(name, String(value));
  return path + (values.size ? "?" + values : "");
}
import { createHttpPlayClient } from "../play/client";
export function createHttpStageClient(scope?:StagePostureProps): StageClient {
  const http = studioRequests("");
  const down=scope?.veilOpen===false ? createHttpPlayClient({...scope,veilOpen:false,principalKind:scope.principalKind ?? "owner"}) : undefined;
  const prefix=scope && "/worlds/"+enc(scope.worldId)+"/branches/"+enc(scope.branchId);
  return {
    write<T>(path:string,body:object,signal?:AbortSignal,method?:string) {
      if (down && prefix && path.startsWith(prefix+"/")) return down.write<T>(path.slice(prefix.length),body,signal,method);
      return http.write<T>(path,body,signal,method);
    },
    async get<T>(path: string, signal: AbortSignal, viewerSeatId?: string) {
      if (down && prefix && path.startsWith(prefix+"/")) return down.get<T>(path.slice(prefix.length),signal);
      if (!viewerSeatId) return await http.get<T>(path, signal);
      const res = await studioFetch("/api/v1" + path, { credentials: "same-origin", signal,
        headers: { "X-Rpe-Veil": "down", "X-Rpe-Step-Into-Seat": viewerSeatId } });
      if (res.status === 401) throw new SignInRequired();
      return studioJson<T>(res, signal);
    },
  };
}

export type Page<T> = KeysetPageReply<T>;
export type Person = EntityHead & {
  seatId?: string; seatTier: SeatTier; ensembleGroupId?: string; understudyMode?: UnderstudyMode;
  pendingObjectionCount?: number; portraitMediaSha256?: string;
};
export type PickerPerson = { entityId: string; displayName: string; seatId?: string; speakerColor?: string; placeId?: string; presence?: string };
export type Beat = {
  beatIndex: number; proseLiteral: string; placeId?: string; realityId: string;
  speakerSpans: { speakerEntityId: string; start: number; end: number }[];
};
export type Turn = {
  turnSeq: number; workflowKind: string; createdAt?: number; activeTakeId: string;
  turnId?: string; messageId?: string; beats: Beat[]; rulingAnswer?: string;
};
export type Perspective = { seatId: string; displayName: string; actorId?: string };
export type SceneLine = {
  displayName: string; text: string; turnSeq?: number; beatIndex?: number;
  private?: boolean; participants?: Perspective[];
  trial?: { optionOdds?:{label:string;probability:number}[]; notation: string; modifiers: string[]; outcome: string; total: number };
};
export type CampfireScene = {
  activeTurn?: import("../play/client").ActiveTurnSnapshot & {provisionalAuthorReview?:boolean};
  recovery?: import("../play/client").TurnRecoverySnapshot;
  working: boolean; turnSeq: number; onStage: Perspective[]; castCount: number;
  company: Perspective[]; lines: SceneLine[];
  objections?: Omit<CastObjection, "disposition">[];
  draft?: { locked: boolean; revision: number; outline: string[]; amendments: string[];
    obligations: string[]; parts: ReplyDraftPart[] };
};
export type Edit = { receiptId: string; summary: string; realityId?: string };
export type Chronicle = Page<Turn> & { headSeq: number; rphSessionId?: string; scene?: CampfireScene; gmEdits?: Edit[] };
export type Actor = Perspective & {
  role: string; connection?: string; model?: string; used: number; capacity?: number;
  standingPaused: boolean; working: boolean;
  holds?: ScopedHoldStateView;
};
export type Mutation = {
  headSeq?: number; realityId?: string; receiptId?: string; wordedSummary?: string;
  ok?: boolean; dryRun?: boolean; aborted?: boolean; status?: string;
};
export type ContextEntry = { id: string; kind: string; role: string; preview: string; tokens: number; dropped: boolean };
export type Interruption = {
  artifactId: string; preservedRequestId?: string; reason?: string;
  seatFault?: { seatId: string; displayName: string };
  completedParts?: { partName: string; prose: string }[];
};
