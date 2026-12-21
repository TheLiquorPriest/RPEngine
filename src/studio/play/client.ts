// API §§1–5, 7, 10–12 and CORE §6. The shell owns the Chord watch. HTTP reads and writes
// here share one branch, viewer and Veil. Keep the story turn number separate from the write revision.
import type { KeysetPageReply, NewestInputMode, PacingPolicy, PrincipalKind, ReplyDraftPart, TurnWorkflowKind } from "../../kernel/types";
import { studioRequests, StudioError, SignInRequired } from "../workshop/http";
import type { Voice, Mode } from "../tokens";

export interface Speaker {
  speakerEntityId: string;
  start: number;
  end: number;
  speakerColor?: string;
  speakerName?: string;
  portraitSha256?: string;
}
export interface Beat {
  beatIndex: number;
  proseLiteral: string;
  speakerSpans?: readonly Speaker[];
  title?: string;
  placeId?: string | null;
  worldClockMs?: number;
  retconContinuityBadge?: { effectiveTurnSeq: number; label?: string; fenceId?: string };
}
export interface Picture { mediaSha256: string; caption?: string; beatIndex?: number; state?: string }
export interface Take { takeId: string; starred: boolean }
export interface Turn {
  turnSeq: number;
  activeTakeId: string;
  takeCount: number;
  takes?: readonly Take[];
  starred: boolean;
  feedback?: string;
  bookmarked: boolean;
  beats: readonly Beat[];
  turnPictures?: readonly Picture[];
  phaseB1Status?: string;
  phaseB2Status?: string;
  rulingAnswer?: string | null;
  workflowKind?: TurnWorkflowKind;
  stateSeq?: number;
}
export interface ChroniclePage extends KeysetPageReply<Turn> {
  headSeq: number;
  contextHorizonTurnSeq: number;
  scene?: import("./SceneTools").Scene;
}
export interface Recovery {
  turnSeq: number;
  artifactId: string;
  cause: string;
  refused?: boolean;
  preservedRequestId?: string;
  fallbackAvailable?: boolean;
  fallbackConnectionId?: string;
}
export interface LiveStory {
  scene?: ChroniclePage["scene"];
  headSeq?: number;
  turnSeq?: number;
  working?: boolean;
  parts?: readonly ReplyDraftPart[];
  thinking?: string;
  phaseB1Status?: string;
  phaseB2Status?: string;
  recovery?: Recovery;
}
export interface Persona {
  seatId: string;
  name: string;
  outlets?: readonly string[];
}
export interface PlayScope {
  worldId: string;
  branchId: string;
  veilOpen: boolean;
  seatId?: string;
  principalKind: PrincipalKind;
}
export interface PlayPostureProps extends PlayScope {
  onNavigate(hash: string): void;
  onOpenStage(turnSeq: number, beatIndex: number, view: "stage" | "heard"): void;
  onOpenWiki(entityId?: string): void;
  onSeatChange?(seatId: string): void;
  onOpenReceipt?(receiptId: string): void;
  onWhisper?(recipient: string, body: string): Promise<void>;
  personas?: readonly Persona[];
  whispers?: readonly { from: string; text: string }[];
  surfaceVoice?: Voice;
  mode?: Mode;
  client?: PlayClient;
  /** When injecting an open GM client, supply the seat-scoped reads for the POV folio. */
  povClient?: PlayClient;
  /** Ascending initial window, including the authenticated branch head. */
  initialPage?: ChroniclePage;
  live?: LiveStory;
  active?: boolean;
  defaultPostureMode?: import("../../kernel/types").PostureMode;
  jumpTurnSeq?: number;
  storyDate?: string;
  weather?: string;
  sceneInfo?: import("./SceneTools").SceneInfo;
  place?: string;
  asOfStateSeq?: number;
  readOnly?: boolean;
  createCharacter?(name:string): Promise<void>;
  assistant?: import("preact").ComponentChildren;
  onOpenAssistant?(): void;
  assistantOpen?: boolean;
  onCloseAssistant?(): void;
}
export interface TurnInput {
  rawInput: string;
  newestInputMode: NewestInputMode;
  oocMode?: "turn_direction" | "pure_ruling";
  pacingPolicy: PacingPolicy;
  workflowOverride?: TurnWorkflowKind;
  lineActorId?: string;
  prefillPrefix?: string;
  attachmentMediaHashes?: string[];
}
export interface PlayClient {
  get<T>(path: string, signal?: AbortSignal): Promise<T>;
  write<T>(path: string, body: object, signal?: AbortSignal, method?: string): Promise<T>;
  settings: ReturnType<typeof studioRequests>;
  media(hash: string, thumb: boolean, signal: AbortSignal): Promise<Blob>;
  exportChapter(query: URLSearchParams): Promise<Blob>;
  fork(label: string, forkTurnSeq: number): Promise<{ branchId: string }>;
}
export const encode = encodeURIComponent;
export const route = (scope: PlayScope, page = "play") =>
  "#/w/" + encode(scope.worldId) + "/b/" + encode(scope.branchId) + "/" + page;

export function veilHeaders(scope: PlayScope): Record<string, string> {
  if (scope.principalKind === "owner" && scope.veilOpen) return { "X-Rpe-Veil": "open" };
  return { "X-Rpe-Veil": "down", ...(scope.seatId && { "X-Rpe-Step-Into-Seat": scope.seatId }) };
}

export function createHttpPlayClient(scope: PlayScope, baseUrl = ""): PlayClient {
  const http = studioRequests(baseUrl);
  const root = baseUrl.replace(/\/+$/, "") + "/api/v1";
  const branches = "/worlds/" + encode(scope.worldId) + "/branches";
  const branch = branches + "/" + encode(scope.branchId);
  const headers = veilHeaders(scope);
  let session: Promise<{ csrfToken: string }> | undefined;
  async function request(path: string, init: RequestInit) {
    const res = await fetch(root + path, { credentials: "same-origin", ...init,
      headers: { ...headers, ...init.headers }, cache: "no-store" });
    if (res.status === 401) {
      session = undefined;
      throw new SignInRequired();
    }
    if (!res.ok) {
      if (res.status === 403) session = undefined;
      const { error } = await res.json();
      if (error?.message) throw new StudioError(error);
      throw Error("Unexpected response");
    }
    return res;
  }
  async function write<T>(path: string, body: object, signal?: AbortSignal, method = "POST") {
    const { csrfToken } = await (session ??= http.get<{ csrfToken: string }>("/auth/session").catch(error => {
      session = undefined;
      throw error;
    }));
    if (!csrfToken) throw new SignInRequired();
    const response = await request(path, { method, signal, body: body instanceof FormData ? body : JSON.stringify(body),
      headers: { ...!(body instanceof FormData) && { "content-type": "application/json" }, "x-rpe-csrf": csrfToken } });
    return await response.json() as T;
  }
  return {
    settings: http,
    async get<T>(path: string, signal?: AbortSignal) {
      return await (await request(branch + path, { signal })).json() as T;
    },
    write: (path, body, signal, method) => write(branch + path, body, signal, method),
    async media(hash, thumb, signal) {
      return (await request(branch + "/media/" + encode(hash) + (thumb ? "?thumbnail=true" : ""), { signal })).blob();
    },
    async exportChapter(query) {
      return (await request(branch + "/chronicle/export?" + query, {})).blob();
    },
    fork: (label, forkTurnSeq) => write(branches, { label, forkTurnSeq, parentBranchId: scope.branchId }),
  };
}

export function download(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.click();
  requestAnimationFrame(() => URL.revokeObjectURL(link.href));
}
