// CORE §§6.1, 7.1 and API §3. Report actual Pi work without logging prompts,
// arguments, model output or connection credentials. The API owns viewer policy.
import type { TaskGraph } from "@earendil-works/pi-durable";
import { redactSecrets } from "../../kernel/log/redact";
import type { ReplyDraftPart } from "./draft";
import type { BranchRef } from "./store";

export type Phase = "a0" | "cast" | "narrator" | "b1" | "b2";
export interface SeatProgress {
  seatId: string;
  role: string;
  displayName: string;
  placeId?: string;
  connectionId?: string;
  connectionName?: string;
  modelId?: string;
  effort?: string;
  fallbackConnectionId?: string;
}

// The pipeline only needs the seat and draft subset of the flight recorder.
// This dependency points down from the API, including in worker bundles.
type Fields = {
  area: "seat" | "draft";
  event: string;
  message: string;
  worldId: string;
  branchId: string;
  turnSeq?: number;
  takeId?: string;
  durationMs?: number;
  status?: number | string;
  tool?: string;
  toolLabel?: string;
  data?: Readonly<Record<string,unknown>>;
} & Partial<SeatProgress>;
export interface FlightLogger {
  info(fields: Fields): void;
  error(fields: Fields): void;
}

export interface TurnProgress {
  turnSeq?: number;
  takeId?: string;
  flightLog?: FlightLogger;
  onPhase?(phase: Phase, beat?: number): void;
  onSeatQueued?(seat: SeatProgress): void;
  onSeatStart?(seat: SeatProgress): void;
  onSeatTool?(seat: SeatProgress, tool: string): void;
  onSeatThinking?(seat: SeatProgress, preview: string | undefined, writing: boolean): void;
  onSeatDone?(seat: SeatProgress): void;
  onSeatFault?(seat: SeatProgress, error: unknown): void;
  onBeatReleased?(part: ReplyDraftPart): void;
  onConversation?(id: number): void;
  changed?():void;
  onCompany?(run:import("../company/lanes").CompanyRun):void;
  onSession?(tasks: (()=>TaskGraph) | undefined): void;
  onReleasedPrefix?(parts: readonly ReplyDraftPart[]): void;
  onSettledStage?(stage: "b1" | "b2"): void;
  onCommitted?(): void;
}

export function humanizeToolName(tool: string) {
  switch (tool) {
    case "recall": return "Checking memories";
    case "canon_read": return "Reading canon";
    case "canon_check": return "Checking continuity";
    case "chronicle_search": case "chronicle_span": return "Reading story history";
    case "world_graph_query": return "Checking world graph";
    case "epistemic_query": return "Checking who knows";
    case "picture_draw": return "Drawing illustration";
    case "desk_read": case "desk_write": return "Checking notes";
    case "friction": return "Recording note";
    case "bp_invoke": return "Checking ledger";
    default: return "Checking details";
  }
}

// CORE §1.4. Scrub complete credentials before shortening the message, even
// when the worker is using the console fallback instead of the flight log.
export function seatFaultMessage(error: unknown) {
  const message = (error as { message?: unknown })?.message;
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error :
    typeof message === "string" ? message : String(error ?? "Seat could not finish.");
  const redacted = raw.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/Basic\s+\S+/gi, "Basic [REDACTED]")
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[REDACTED]")
    .replace(/sk-[A-Za-z0-9_-]+/gi, "[REDACTED]");
  return String(redactSecrets(redacted)).replace(/\s+/g, " ").trim().slice(0, 400) || "Seat could not finish.";
}

export function flightEvents(options: BranchRef & TurnProgress) {
  const {worldId,branchId,turnSeq,takeId}=options;
  const ref={worldId,branchId,turnSeq,takeId};
  const log=options.flightLog ?? {
    info:(fields:Fields)=>console.info(JSON.stringify({level:"info",...fields})),
    error:(fields:Fields)=>console.error(JSON.stringify({level:"error",...fields})),
  };
  const fields=(seat:SeatProgress)=>{
    const {seatId,role,connectionId,connectionName,modelId,effort}=seat;
    return {...ref,area:"seat" as const,seatId,role,connectionId,connectionName,modelId,effort};
  };
  return {
    start(seat:SeatProgress) {
      options.onSeatStart?.(seat);
      log.info({...fields(seat),event:"seat.start",message:"Seat started."});
    },
    tool(seat:SeatProgress,tool:string,durationMs:number) {
      options.onSeatTool?.(seat,tool);
      const toolLabel=humanizeToolName(tool);
      log.info({...fields(seat),event:"seat.tool",message:toolLabel,tool,toolLabel,durationMs});
    },
    done(seat:SeatProgress,durationMs:number,usage:unknown) {
      options.onSeatDone?.(seat);
      log.info({...fields(seat),event:"seat.done",message:"Seat finished.",durationMs,data:{usage}});
    },
    fault(seat: SeatProgress, error: unknown, durationMs: number) {
      options.onSeatFault?.(seat, error);
      const e = error as { status?: number; message?: string };
      const status = e?.status ?? /\b([45]\d\d)\b/.exec(e?.message ?? "")?.[1];
      const safeError = seatFaultMessage(error);
      log.error({ ...fields(seat), event: "seat.fault", message: "Seat could not finish.",
        durationMs, status, data: { error: safeError } });
    },
    released(part:ReplyDraftPart) {
      options.onBeatReleased?.(part);
      log.info({...ref,area:"draft",event:"draft.beat_released",message:"Beat released.",
        data:{beat:part.movementIndex ?? part.orderIndex,beatIndex:part.movementIndex ?? part.orderIndex,placeId:part.placeId,chars:part.prose.length}});
    },
  };
}
