// CORE §6.2 D60/D61 and RPH §§2.2, 6.3. Pi owns admission, fault signals and the attempt journal.
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { withoutAbortSignal } from "@earendil-works/chord/context";
import { muxFamily, MuxArtifactDocFamily, MuxArtifactPartDocFamily, MuxSeatsDocToken, reportSeatFault, updateSeatStatus,
  type SeatFaultRecord } from "pi-multiplex";
import { artifactWriter, onSession, type DraftHost, type DraftBeat } from "../phase-a/draft";
import type { TurnInput } from "../phase-a";
import { problem, type Data, type EntryPoints } from "../phase-a/store";

const Interruptions = muxFamily("rpe.interrupted", obj({
  artifactId: str(), turnSeq: int(), takeId: str(), seed: str(), outcomes: str(), worldId: str(), branchId: str(),
  preservedRequestId: opt(str()), seatId: opt(str()), autoMends: int(), running: bool(), completed: bool(),
  checkpoint: opt(str()),
}));
// Private to the interruption journal. A completed cast call can have side
// effects, so a retry resumes at the failed seat with the same preceding bids.
export interface CastResult {
  actor:string;
  placeId?:string;
  consulted:boolean;
  reply?:string;
}
export interface Interruption {
  artifactId: string; turnSeq: number; takeId: string; seed: string; outcomes: Data;
  worldId: string; branchId: string; preservedRequestId?: string; seatFault?: SeatFaultRecord;
  checkpoint?: { input: TurnInput; beats: DraftBeat[]; priorTake: string | null; startClock: number;
    calls: Data[]; lockedRevision?: number; castResults?: CastResult[]; entries?: EntryPoints };
}
type Journal = ReturnType<typeof Interruptions.parse>;

// Remote sessions have a single writer. Use the same Pi revision fence for
// both the saved checkpoint and admission of a recovery attempt.
async function journal(host: DraftHost, artifactId: string) {
  const id = "interruption-" + artifactId;
  const current = await host.rph!.client.readArtifact({ id });
  const write = artifactWriter(host,id,current?.revision);
  return {
    saved: current?.text ? Interruptions.parse(JSON.parse(current.text)) : undefined,
    async save(value: Journal) {
      if (!current) await write({ action:"create",kind:"Interruption",membrane:{ allowSeats:[host.author] } });
      await write({ action:"upsertPart",authorSeatId:host.author,partId:"checkpoint",content:JSON.stringify(value) });
    },
  };
}

export async function recordInterruptedTurn(host: DraftHost, input: Interruption,reported=false) {
  const { seatFault, outcomes, checkpoint, ...ref } = input;
  if (host.rph) {
    const { saved,save } = await journal(host,ref.artifactId);
    if (saved && saved.takeId !== input.takeId) throw problem("head_seq_conflict",409);
    if (seatFault && !reported) await host.rph.client.reportSeatFault(seatFault);
    await save({ autoMends:0, running:false, completed:false, ...saved, ...ref, outcomes: JSON.stringify(outcomes),
      ...(checkpoint && { checkpoint:JSON.stringify(checkpoint) }), ...(seatFault && { seatId:seatFault.seatId }) });
    return;
  }
  await onSession({ ...host,context: withoutAbortSignal(host.context) }, async tx => {
    if (seatFault && !reported) await reportSeatFault(tx,seatFault);
    const current = await tx.doc(Interruptions,ref.artifactId,{ ...ref, outcomes: JSON.stringify(outcomes),
      ...(seatFault && { seatId: seatFault.seatId }), autoMends: 0, running: false, completed: false });
    if (current.takeId !== input.takeId) throw problem("head_seq_conflict",409);
    if (checkpoint) current.checkpoint = JSON.stringify(checkpoint);
    if (ref.preservedRequestId) current.preservedRequestId = ref.preservedRequestId;
    if (seatFault) current.seatId = seatFault.seatId;
  });
}

export type RecoveryAction = "retry_beat" | "continue_from_here" | "switch_model_retry" | "auto_mend" |
  "fallback_connection_retry" | "retry_seat" | "swap_seat_connection";
export interface RecoveryRequest {
  artifactId: string;
  action: RecoveryAction;
  autoMendOnFault?: boolean;
  modelId?: string;
  seatId?: string;
  replacementConnectionId?: string;
}
export interface ResumePoint extends Omit<Interruption, "seatFault"> {
  action: RecoveryAction;
  completedParts: readonly { partName: string; prose: string; revision: number; authorSeatId: string }[];
  nextBeat: number;
  attempt: { seatId?: string; connectionId?: string; modelId?: string; autoMends: number };
}

export async function recoverTurn<T>(host: DraftHost, ask: RecoveryRequest, resume: (point: ResumePoint) => Promise<T>) {
  const { artifactId, action, replacementConnectionId, seatId, modelId } = ask;
  if (!["retry_beat","continue_from_here","switch_model_retry","auto_mend","fallback_connection_retry",
    "retry_seat","swap_seat_connection"].includes(action)) throw problem("schema_invalid");
  const remote = host.rph && await journal(host,artifactId);
  const saved = remote ? remote.saved : await host.session.snapshot(Interruptions, artifactId, host.context);
  if (!saved) throw problem("not_found",404);
  const seatRetry = action === "retry_seat" || action === "swap_seat_connection";
  if (seatRetry && (!seatId || saved.seatId !== seatId)) throw problem("seat_forbidden",403);
  if (action === "fallback_connection_retry" && !saved.preservedRequestId ||
    (action === "swap_seat_connection" || action === "fallback_connection_retry") && !replacementConnectionId ||
    action === "switch_model_retry" && !modelId) throw problem("schema_invalid");
  const checkpoint: Interruption["checkpoint"] = saved.checkpoint && JSON.parse(saved.checkpoint);
  const draft = await host.session.snapshot(MuxArtifactDocFamily,artifactId,host.context);
  const completedParts: ResumePoint["completedParts"][number][] = [];
  for (const partName of draft?.partOrder.slice(0,checkpoint?.beats.length) ?? []) {
    const part = await host.session.snapshot(MuxArtifactPartDocFamily,artifactId + ":" + partName,host.context);
    if (!part) throw problem("conflicts_unresolved",409);
    const expected = checkpoint?.beats[completedParts.length];
    if (expected && (expected.partRevision !== part.revision || expected.prose !== part.content))
      throw problem("head_seq_conflict",409);
    completedParts.push({ partName, prose: part.content, revision: part.revision, authorSeatId: part.authorSeatId });
  }
  async function admitRemote(doc: Journal) {
    if (doc.completed || doc.running) throw problem("head_seq_conflict",409);
    if (action === "auto_mend" && (!ask.autoMendOnFault || doc.autoMends >= 2)) throw problem("auto_mend_unavailable",409);
    const fault = seatRetry ? (await host.session.snapshot(MuxSeatsDocToken,"roster",host.context))?.seats[seatId!]?.lastFault : undefined;
    if (seatRetry && !fault) throw problem("head_seq_conflict",409);
    const autoMends = doc.autoMends + Number(action === "auto_mend");
    await remote!.save({ ...doc,autoMends,running:true });
    return { autoMends,fault };
  }
  const { autoMends, fault } = remote ? await admitRemote(remote.saved!) : await onSession(host, async tx => {
    const doc = await tx.doc(Interruptions,artifactId,null);
    if (doc.completed || doc.running) throw problem("head_seq_conflict",409);
    if (action === "auto_mend") {
      if (!ask.autoMendOnFault || doc.autoMends >= 2) throw problem("auto_mend_unavailable",409);
      doc.autoMends++;
    }
    const fault = seatRetry ? (await tx.doc(MuxSeatsDocToken,"roster",null)).seats[seatId!]?.lastFault : undefined;
    if (seatRetry) {
      if (!fault || doc.seatId !== seatId) throw problem("head_seq_conflict",409);
      await updateSeatStatus(tx,seatId!,"idle");
    }
    doc.running = true;
    return { autoMends:doc.autoMends, fault:fault && { ...fault } };
  });
  let completed = false;
  try {
    if (host.rph && fault) await host.rph.client.retrySeat({ seatId:seatId! });
    const result = await resume({ ...saved, checkpoint, outcomes: JSON.parse(saved.outcomes), artifactId, action,
      completedParts, nextBeat: completedParts.length, attempt: { autoMends,
        ...(seatRetry && { seatId }), ...(action === "switch_model_retry" && { modelId }),
        ...((action === "fallback_connection_retry" || action === "swap_seat_connection") &&
          { connectionId: replacementConnectionId }) } });
    completed = true;
    return result;
  } finally {
    if (host.rph) {
      const latest = await journal(host,artifactId);
      if (!completed && fault) await host.rph.client.reportSeatFault(fault);
      await latest.save({ ...latest.saved!, running:false, completed });
    } else await onSession({ ...host,context: withoutAbortSignal(host.context) }, async tx => {
      const doc = await tx.doc(Interruptions,artifactId,null);
      if (!completed && fault) {
        const seat = (await tx.doc(MuxSeatsDocToken,"roster",null)).seats[fault.seatId];
        if (seat.status === "idle") await reportSeatFault(tx,fault);
      }
      doc.running = false;
      doc.completed = completed;
    });
  }
}
