// API §§3.5, 12.1 and UX §§3.6, 6.7. The same branch view feeds every Studio surface.
import type { PortrayalMode } from "../../kernel/types";
export type { PortrayalMode };
export type LiveScope = LiveTurnStore["scope"];
export type TransportState = LiveTurnStore["transportState"];
export interface WaitingDecisionItem {
  itemId:string; runId:string; seatId:string; seatDisplayName:string; callId:string; revision:number; digest:string;
  kind:"player_question"|"outline_hold"|"tool_consent"|"spend_limit"|"claim_contention"|"pc_growth_approval";
  promptText:string; choices?:readonly string[]; createdAtMs:number;
  spendSnapshot?:{currentUsd:number;limitUsd:number;tokensUsed:number};
  claimHolderInfo?:Readonly<Record<string,unknown>>;
}
export interface ResolveDecisionRequest {
  opId:string; runId:string; seatId:string; callId:string; expectedRevision:number; digest:string;
  verb:"go_on_no_note"|"send_answer"|"approve"|"deny"|"approve_spend_limit"|"end_job"|"resume_holder"|"supersede_requeue"|"hold_turn";
  answerText?:string; nextSpendLimitUsd?:number;
}
export interface ResolveDecisionReply {status:"resolved"|"already_answered"|"target_changed"|"expired"; itemId?:string}
export interface SendSteerRequest {
  opId:string; observedEventSeq:number; text:string; target:{kind:"seat"|"window"|"run_default";id?:string};
  delivery:"urgent_next_request"|"follow_up"; idlePolicy:"leave_idle"|"explicit_wake";
}
export type SteerChip = "waiting_to_send"|"held_at_seat"|"delivered_to_model"|"verify_status";
export interface CommandReceiptView {
  opId:string; status:SteerChip|"acted_on"|"rejected"|"withdrawn"|"applied"|"resolved"|"needs_check";
  targetLabel:string; updatedAtMs:number; kind?:string;
}
export interface HoldChangeRequest {
  opId:string; scope:"run_seat"|"run_lane"|"run_all"|"standing_seat"; targetId?:string;
  action:"hold"|"resume"; expectedExecutionRev?:string;
}
export type HoldScope = "session"|"room"|"actor"|"standing_actor";
export interface ScopedHoldStateView {
  sessionHeld:boolean; roomHeldIds:readonly string[]; actorHeldIds:readonly string[]; standingPausedActorIds:readonly string[];
}
export interface StopRunRequest {
  opId:string; scope:"seat"|"lane"|"run_all"; targetId?:string; expectedExecutionRev?:string;
  confirmTurnSeq?:number; previewOnly?:boolean;
}
export interface StopRunReplyView {
  affectedSeats:readonly string[]; unaffectedSeats:readonly string[]; beforeReleaseCommitPoint:boolean; stopped?:boolean;
}
export interface HotSwapRequest {
  opId:string; seatId:string; expectedExecutionRev:string; connectionId:string; modelId:string;
  effort?:string; persistAsDefault?:boolean; previewOnly?:boolean;
}
export interface HotSwapReplyView {
  status:"preview"|"pending_next_call"|"applied"|"target_changed"|"expired"|"invalid_effort";
  fitsContextWindow:boolean; currentTokens:number; targetContextWindow:number; handleRescueTokensEstimated:number;
  prefixCacheResetRequired:true; configGeneration:number;
}
export interface OutlineHoldReply {armed?:boolean;alreadyLocked?:boolean;lockedRevision?:number;options?:readonly string[]}
export interface OutlineAmendRequest {
  action:"begin"|"save_relock"|"cancel";expectedRevision:number;outlineDraft?:Readonly<Record<string,unknown>>;
}
export interface BeatPortrayal {
  actorId:string; portrayalMode:PortrayalMode; ensembleGroupId?:string;
}
export interface OutlineAmendReply {
  lockState:"drafting"|"locked"|"amending";lockedRevision:number;draftRevision?:number;releaseHold?:boolean;
  movements:readonly {partId:string;readiness:"drafting"|"anchored"|"superseded"|"released";
    feedsFromSectionIds?:readonly string[];activeCastIds?:readonly string[];portrayals?:readonly BeatPortrayal[]}[];
}
export interface CharacterSettling {
  actorId:string;displayName:string;turnSeq:number;beatIndex:number;portrayalMode:PortrayalMode;
  status:"pending"|"settled"|"failed";error?:string;retryCount:number;updatedAtMs:number;
}
export interface OffscreenSimulation {
  promiseId:string;title:string;actorIds:readonly string[];placeId?:string;conversationId?:string;
  status:"waiting_release"|"running"|"settled"|"preempted"|"stopped"|"failed";startedAtMs?:number;updatedAtMs:number;
}
export interface SettlingView {
  settling:boolean;asOfStateSeq:number;asOfTurnSeq:number;realityId:string;
  characterSettling?:readonly CharacterSettling[];offscreenSimulations?:readonly OffscreenSimulation[];
}
export interface SettlementSummary {
  settlingTurnSeq?:number|null; pendingWorldDetailsCount:number; stage:"idle"|"clerk"|"keeper"|"castlife";
  affectedWorkspaceIds:readonly string[];
}
export interface LiveSeat {
  conversationId?:string; role?:string; portrayalMode?:PortrayalMode;
  seatId:string; executionRev:string; seatDisplayName:string; laneId:string;
  status:"thinking"|"writing"|"tool"|"listening"|"waiting"|"asking"|"paused"|"idle"|"failed"|"stopped"|"done";
  connectionName?:string; modelId?:string; effort?:string; zoneTokens?:readonly number[];
  cacheHitRatio?:number; currentToolLabel?:string;
}
export interface ShowrunnerLiveBoardView {
  characterSettling?:readonly CharacterSettling[];
  offscreenSimulations?:readonly OffscreenSimulation[];
  veil:"showrunner"; runEnvelope:{turnSeq:number;takeId:string;beatIndex:number;pathEpoch:number;stateSeq:number;workflowId:string;startedAtMs?:number;executionRev?:string}|null;
  lanes:readonly {laneId:string;label:string;seatIds:readonly string[];executionRev?:string}[]; seats:readonly LiveSeat[];
  knots:readonly {beatIndex:number;acousticZoneId:string;joinedAtSeq:number;partedAtSeq?:number}[];
  waitEdges:readonly {fromNodeId:string;toNodeIds:readonly string[]}[];
  obligations:OutlineAmendReply|null; panes:readonly {windowId:string;title:string;revision:number}[];
  holds:ScopedHoldStateView; needsYouNow:readonly WaitingDecisionItem[]; settlement:SettlementSummary;
  commandReceipts?:readonly CommandReceiptView[];
}
export interface SpoilerSafeSceneLiveView {
  veil:"down"; onStageSpeakers:readonly {knownName:string;speakerColor?:string}[];
  roomFloorPlan?:Readonly<Record<string,unknown>>;
  streamedBeats:readonly {beatIndex:number;text:string;partName?:string;speakerSpans?:readonly {start:number;end:number;speakerEntityId:string}[]}[];
  needsYouNow:readonly WaitingDecisionItem[]; settlementStatus:"idle"|"updating"; canStop:boolean; canSwitchToShowrunner:boolean;
}
export interface LiveSnapshot {
  headEventSeq:number; headStateSeq:number; headTurnSeq:number; view:ShowrunnerLiveBoardView|SpoilerSafeSceneLiveView;
}
export interface LiveBoardStreamEvent {
  eventSeq:number; sourceId:string; sourceSeq:number; callId:string; kind:"delta"|"call_state"|"structural";
  deltaText?:string; columnId?:string; status?:string; receipt?:CommandReceiptView;
}
// CONTRACT §10.4. Conversation sequence and the branch ring cursor are independent.
export type RphActorStreamEvent={conversationId:string;eventSeq:number;seatId?:string} & (
  | {kind:"reasoning_delta"|"output_delta";callIndex:number;textDelta:string}
  | {kind:"reasoning_done";callIndex:number;durationMs:number}
  | {kind:"tool_call";callIndex:number;toolCallId:string;toolName:string;argsPreviewJson:string}
  | {kind:"tool_result";callIndex:number;toolCallId:string;toolName:string;isError:boolean;durationMs:number;summaryText:string}
  | {kind:"room_message";roomId:string;fromActorId:string;toActorIds?:string[];bodyPreview:string}
  | {kind:"error";code:string;message:string;recoverable:boolean}
);
export interface HandBackReply {
  ok:boolean; opId?:string; cutoffAfterBeatIndex:number; lastReleasedBeatIndex:number;
  state:"cutoff_applied"|"already_released"|"stale_target"; runId?:string; tasksCancelled?:number;
}
export interface EventPage {actorEvents?:readonly RphActorStreamEvent[];events:readonly LiveBoardStreamEvent[];headEventSeq:number;gapDetected:boolean}
export interface ColumnFollow {
  followMode:"live_following"|"user_frozen";anchorItemId:string|null;unreadCount:number;seenSourceSeq:Map<string,number>;
}

export interface LiveTurnStore {
  readonly scope: { readonly worldId: string; readonly branchId: string; readonly veil: "down" | "showrunner" };
  readonly transportState: "direct_ws" | "relay_fallback" | "reconnecting" | "offline";
  readonly headEventSeq: number;
  readonly snapshot: SpoilerSafeSceneLiveView | ShowrunnerLiveBoardView | null;
  readonly needsYouNow: readonly WaitingDecisionItem[];
  readonly pendingAnswerPin: string | null; // Locks selector while CAS resolve is in-flight (S-CDO-4)
  readonly locallyAnsweredIds: ReadonlySet<string>;
  readonly commandReceipts: ReadonlyMap<string, CommandReceiptView>;
  readonly columnFollow: ReadonlyMap<string, {
    readonly followMode: "live_following" | "user_frozen";
    readonly anchorItemId: string | null;
    readonly unreadCount: number;
    readonly seenSourceSeq: ReadonlyMap<string, number>;
  }>;

  setColumnFrozen(columnId: string, anchorItemId: string | null): void;
  returnColumnLive(columnId: string): void;
  sendSteer(input: Omit<SendSteerRequest, "opId" | "observedEventSeq">): Promise<CommandReceiptView>;
  editSteer(opId: string, text: string): Promise<CommandReceiptView>;
  withdrawSteer(opId: string): Promise<CommandReceiptView>;
  wakeSteerNow(opId: string): Promise<CommandReceiptView>;
  verifyReceipt(opId: string): Promise<CommandReceiptView>;
  changeHold(input: Omit<HoldChangeRequest, "opId">): Promise<ScopedHoldStateView>;
  requestStop(input: Omit<StopRunRequest, "opId">): Promise<StopRunReplyView>;
  hotSwapModel(input: Omit<HotSwapRequest, "opId">): Promise<HotSwapReplyView>;
  resolveNeedsYouNow(itemId: string, input: Omit<ResolveDecisionRequest, "opId">): Promise<ResolveDecisionReply>;
  toggleOutlineHold(armed: boolean, turnSeq?: number): Promise<OutlineHoldReply>;
  amendOutline(input: OutlineAmendRequest): Promise<OutlineAmendReply>;
  clearAuthScopedState(): void; // Invoked immediately on sign-out / 401 / grant revocation (S-CDO-4)
}

// A post-release conversation can outlive its visible seat. The feed
// resolves the conversation first and uses only the seat key as a fallback.
export interface ActorFeed {
  readonly gap:boolean;
  rows(source:Pick<LiveSeat,"seatId"|"conversationId">):readonly import("./watermark").ActorRow[];
  count(seat:LiveSeat):number;
}

export interface ObservableLiveTurnStore extends LiveTurnStore {
  readonly sheetBoard:ShowrunnerLiveBoardView|null;
  readonly actorEvents:ActorFeed;
  readonly sheetError:unknown;
  openLiveSheet():()=>void;
  readonly handBackPending:boolean;
  handBack():Promise<HandBackReply>;
  readonly headStateSeq:number;
  readonly headTurnSeq:number;
  readonly error:unknown;
  readonly streams:ReadonlyMap<string,string>;
  readonly revision:number;
  subscribe(listener:()=>void):()=>void;
  refresh():Promise<void>;
}
