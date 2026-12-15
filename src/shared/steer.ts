// §5.1. A page repeats the observation it acted on. None of these fields
// identifies the person pressing the button or grants access to the work.
export interface SteerPress {
  op: string;
  chat: string | null;
  generation: string;
  epoch: string;
  rev: string;
  run?: string;
  turn?: string;
  attempt?: string;
  sessionIncarnation?: string;
  confirmTurn?: string;
}

export interface SteerReply {
  receipt: {
    op: string;
    requested: "answerJob" | "cancelJob" | "stopTalk" | "closeTalk" | "letGoItems" | "handoff"
      | "pauseLane" | "letGoLane" | "stopLane" | "pauseSession" | "letGoSession" | "stopSession"
      | "pause" | "letGo" | "pauseTurn" | "letGoTurn" | "stopTurn" | "pauseJob" | "letGoJob"
      | "say" | "tell" | "answer" | "retry" | "runOn" | "approval" | "forgetStanding";
    argsDigest: string;
    observed: string;
    generation: string;
    target: string;
    affected: string[];
    survivors: string[];
    state: "requested" | "pending" | "effective" | "refused" | "uncertain";
    reason?: string;
    event?: string;
    effectiveAt?: number;
  };
  done?: boolean;
  became?: "at-work" | "inbox" | "woken" | "window" | null;
  did?: "now" | "again" | null;
  answered?: boolean;
  settled?: boolean;
}
