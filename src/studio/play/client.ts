// API §§1–5, 7, 10–12 and CORE §6. The shell owns the Chord watch. HTTP reads and writes
// here share one branch, viewer and Veil. Keep the story turn number separate from the write revision.
import type { CharacterGender, KeysetPageReply, NewestInputMode, PacingPolicy, PrincipalKind, ReplyDraftPart, TurnWorkflowKind } from "../../kernel/types";
import { studioFetch, studioJson, studioRequests, SignInRequired } from "../workshop/http";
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
  artifacts?:readonly import("../../blueprints/artifacts").DiegeticArtifact[];
  playerChannel?: "action" | "speech";
  authorName?: string;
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
// The server projects private channels for the authenticated author only (also in VTT).
export interface AuthorChannels {
  authorName?: string;
  hasAction?: boolean;
  hasSpeech?: boolean;
  hasThought?: boolean;
  action?: string;
  speech?: string;
  thought?: string;
  directorsNote?: string;
  targetedReplySeatId?: string;
  targetedReplySeatName?: string;
  replyText?: string;
  ooc?: string;
  oocMode?: TurnInput["oocMode"];
}
export interface Turn {
  hasPostTurnStewardEdits?: boolean;
  postTurnStewardEditCount?: number;
  authorName?: string;
  authorChannelSummary?: AuthorChannels;
  excludePlayerInput?: boolean;
  excludeAiReply?: boolean;
  sendTimeLeaveOut?: boolean;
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
  scene?: import("./SceneTools").Scene & {
    activeTurn?: ActiveTurnSnapshot | null;
    recovery?: TurnRecoverySnapshot | null;
  };
  recovery?: TurnRecoverySnapshot | null;
}

// API §3. Only the open owner projection includes private seat details.
export type ActiveTurnPhase = "a0" | "cast" | "narrator" | "b1" | "b2" | "stopping";
export type ActiveTurnStatus = "running" | "stopping" | "aborted" | "faulted";
export type ActiveTurnSeatKind = "character" | "narrator" | "referee" | "gm" | "author" | "other";
export type ActiveTurnSeatStatus = "waiting" | "thinking" | "ready" | "writing" | "faulted";
export interface ActiveTurnSeatSnapshot {
  readonly seatId: string;
  readonly displayName: string;
  readonly kind: ActiveTurnSeatKind;
  readonly status: ActiveTurnSeatStatus;
  readonly role?: string;
  readonly placeName?: string;
  readonly connectionName?: string;
  readonly modelId?: string;
  readonly effort?: string;
  readonly currentTool?: string;
  readonly currentToolLabel?: string;
  readonly toolCount?: number;
  readonly elapsedMs?: number;
  readonly thinkingPreview?: string;
  readonly errorSummary?: string;
}
export interface ActiveTurnActivityEvent {
  readonly atMs: number;
  readonly seatId?: string;
  readonly displayName?: string;
  readonly kind: "phase" | "seat_start" | "tool" | "seat_done" | "beat" | "fault" | "abort";
  readonly summary: string;
}
export interface ActiveTurnSnapshot {
  readonly turnSeq: number;
  readonly takeId: string;
  readonly status: ActiveTurnStatus;
  readonly workflowLabel: string;
  readonly phase: ActiveTurnPhase;
  readonly phaseLabel: string;
  readonly startedAtMs: number;
  readonly elapsedMs: number;
  readonly lastEventAtMs: number;
  readonly canStop: boolean;
  readonly completedBeats: readonly {
    readonly beatIndex: number;
    readonly artifacts?:readonly import("../../blueprints/artifacts").DiegeticArtifact[];
    readonly partName: string;
    readonly proseLiteral: string;
    readonly speakerSpans: readonly Speaker[];
  }[];
  readonly seats: readonly ActiveTurnSeatSnapshot[];
  readonly activity?: readonly ActiveTurnActivityEvent[];
}
export function running(turn?: ActiveTurnSnapshot | null): turn is ActiveTurnSnapshot {
  return turn?.status === "running" || turn?.status === "stopping";
}
export type TurnRecoveryFaultKind = "auth" | "refusal" | "gateway" | "stall" | "acp" | "stopped";
export interface TurnRecoverySnapshot {
  readonly turnSeq: number;
  readonly artifactId?: string;
  readonly faultKind: TurnRecoveryFaultKind;
  readonly headline: string;
  readonly detail: string;
  readonly technicalDetail?: string;
  readonly seatId?: string;
  readonly seatDisplayName?: string;
  readonly role?: string;
  readonly connectionId?: string;
  readonly connectionName?: string;
  readonly modelId?: string;
  readonly restorableDraft?: string;
  readonly refused?: boolean;
  readonly preservedRequestId?: string;
  readonly fallbackAvailable?: boolean;
  readonly fallbackConnectionId?: string;
  readonly atMs: number;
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
  activeTurn?: ActiveTurnSnapshot | null;
  recovery?: TurnRecoverySnapshot | null;
  refresh(): number;
  revision: number;
  asOfTurnSeq: number;
  error?: unknown;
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
export interface PlayPostureProps extends Omit<PlayScope, "veilOpen"> {
  connection?: import("../shell/transport").StudioTransport;
  veilOpen?: boolean;
  onRequestShowrunner?: () => void;
  onOpenLiveBoard?(): void;
  explicitStepSeatId?: string;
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
  createCharacter?(name:string,gender:CharacterGender): Promise<void>;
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
  workflowOverride?: string;
  targetedReplySeatId?: string;
  directPassThroughSeatId?: string;
  holdAtOutline?: boolean;
  leaveOut?: boolean;
  lineActorId?: string;
  prefillPrefix?: string;
  attachmentMediaHashes?: string[];
}
export interface PlayClient {
  sessionId?(): Promise<string>;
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
  type Session = { csrfToken: string; sessionId: string };
  let session: Promise<Session> | undefined;
  const identify = () => session ??= http.get<Session>("/auth/session").catch(error => {
    session = undefined;
    throw error;
  });
  async function request(path: string, init: RequestInit) {
    const res = await studioFetch(root + path, { credentials: "same-origin", ...init,
      headers: { ...headers, ...init.headers }, cache: "no-store" });
    if (res.status === 401) {
      session = undefined;
      throw new SignInRequired();
    }
    if (!res.ok) {
      if (res.status === 403) session = undefined;
      return studioJson<never>(res, init.signal);
    }
    return res;
  }
  async function write<T>(path: string, body: object, signal?: AbortSignal, method = "POST") {
    const { csrfToken } = await identify();
    if (!csrfToken) throw new SignInRequired();
    const response = await request(path, { method, signal, body: body instanceof FormData ? body : JSON.stringify(body),
      headers: { ...!(body instanceof FormData) && { "content-type": "application/json" }, "x-rpe-csrf": csrfToken } });
    return studioJson<T>(response, signal);
  }
  return {
    settings: http,
    sessionId: async () => (await identify()).sessionId,
    async get<T>(path: string, signal?: AbortSignal) {
      return studioJson<T>(await request(branch + path, { signal }), signal);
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
