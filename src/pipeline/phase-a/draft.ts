// CORE §6.2, RPH §§2.2, 8.2. Each released prefix is observable in its own durable Pi commit.
import type { Context } from "@earendil-works/chord/context";
import type { Session, Tx, JsonObject } from "@earendil-works/pi-durable";
import { drainStage, mutateMuxArtifact, postChannelMessage, requireLocked, requireSignOff, MuxArtifactDocFamily,
  MuxArtifactPartDocFamily, type MuxFamily, type MuxArtifactAction, type MuxArtifactDoc, type MuxArtifactPartDoc } from "pi-multiplex";
import { actorIdOf, seatId, type Multiplex, type SessionClient, type RoomClient } from "rp-harness";
import type { PacingPolicy, ReplyDraftPart as KernelPart } from "../../kernel/types";
import { extractAndStripThoughtSpans, extractProseArtifactsAndSpeakers, type CastSpeaker, type DiegeticArtifact, type SpeakerSpan } from "../prose";
import { beatAudience, type BeatMembraneAcl, problem, type Beat, type TakeRef } from "./store";

export type ReplyDraftPart=KernelPart & {membraneAcl:BeatMembraneAcl;sceneFocalizerActorId?:string;playedBy?:"understudy"};
export interface DraftHost {
  settlement?:()=>Promise<void>;
  run?:import("../company/lanes").CompanyRun;
  progress?: import("./progress").TurnProgress;
  session: Partial<Pick<Session,"commit">> & {
    snapshot<T extends JsonObject>(token: MuxFamily<T>, key: string, ctx: Context): Promise<Readonly<T> | undefined>;
  };
  context: Context;
  multiplex: Pick<Multiplex, "id"> & Partial<Pick<Multiplex,"bind">>;
  author: string;
  clerk: string;
  keeper: string;
  company: string;
  narrator?: string;
  rph?: { client: SessionClient; room: RoomClient };
  checkProse?: (prose: string) => Promise<void>;
  editor?: (part: ReplyDraftPart) => Promise<string>;
  onRelease?: (part: ReplyDraftPart, artifact: MuxArtifactDoc) => void | Promise<void>;
}
export function onSession<T>(host: DraftHost, work: (tx: Tx) => Promise<T>) {
  const { bind } = host.multiplex;
  if (!host.session.commit || !bind) throw problem("seat_forbidden",403);
  return host.session.commit(async tx => {
    await bind(tx, host.context);
    return work(tx);
  }, host.context);
}

type Action<A = MuxArtifactAction> = A extends MuxArtifactAction ? Omit<A, "artifactId" | "expectedRevision"> : never;
export function artifactWriter(host: DraftHost, artifactId: string, revision = 0) {
  async function write(action: Action) {
    const input = { ...action, artifactId, expectedRevision: revision };
    const result = host.rph ? await host.rph.client.mutateArtifact(input) : await onSession(host, tx => mutateMuxArtifact(tx,input));
    if (!result.ok || !result.artifact) throw Object.assign(problem("error" in result && result.error || "invalid_artifact", 409), { artifactId, result });
    revision = result.artifact.revision;
    return { ...result, artifact: result.artifact };
  }
  write.sync = (live: MuxArtifactDoc) => {
    if (live.locked) throw problem("head_seq_conflict",409);
    if (live.revision <= revision) return false;
    revision = live.revision;
    return true;
  };
  return write;
}

export async function lockOutline(host: DraftHost, id: string, outline: readonly string[]) {
  if (!outline.length) throw problem("missing_outline");
  const edit = artifactWriter(host, id);
  await edit({ action: "create", kind: "BeatOutline", membrane: { allowSeats: [host.author] } });
  for (const [index, content] of outline.entries())
    await edit({ action: "upsertPart", authorSeatId: host.author, partId: String(index), content });
  await edit({ action: "signOff", seatId: host.author });
  const { artifact } = await edit({ action: "lock", seatId: host.author });
  if (!requireLocked(artifact).ok || !requireSignOff(artifact, [host.author]).ok) throw problem("missing_outline");
  return artifact;
}

export interface DraftOptions {
  workflow: string;
  validSeatIds?:ReadonlySet<string>;
  publish?:(beat:DraftBeat,index:number)=>Promise<void>;
  finalize?:(beat:Beat,index:number,original:Beat)=>Promise<void>;
  pacing?: PacingPolicy | "stream_on_beat";
  cast?: readonly CastSpeaker[];
  prefix?: string;
  lineSeat?: string;
  verifyLine?: (prose: string) => Promise<boolean>;
  completed: DraftBeat[];
  recovering?: boolean;
  lockedRevision?: number;
}
export type DraftBeat = Beat & ReturnType<typeof extractProseArtifactsAndSpeakers> & { partRevision: number };

// The editor and the human revise the literal, which no longer contains the
// fences or speaker tags. Keep anchors on unchanged text and attach a card
// inside a replaced passage to the end of that passage (UTF-16 throughout).
export function carryProse(before:string, prior:readonly DiegeticArtifact[], spans:readonly SpeakerSpan[],
  next:ReturnType<typeof extractProseArtifactsAndSpeakers>) {
  const after=next.proseLiteral;
  let start=0,end=before.length,last=after.length;
  while (start<end && start<last && before[start]===after[start]) start++;
  while (end>start && last>start && before[end-1]===after[last-1]) {end--;last--;}
  const artifacts=prior.map(a=>({...a,offset:a.offset<=start ? a.offset :
    a.offset>=end ? a.offset+last-end : last})).concat(next.artifacts ?? []).sort((a,b)=>a.offset-b.offset);
  const tags=next.speakerSpans.filter(s=>s.source==="tag");
  let tag=0,index=0;
  const kept=spans.flatMap(s=>s.end<=start ? [s] : s.start>=end ?
    [{...s,start:s.start+last-end,end:s.end+last-end}] : []).filter(s=>{
    while (tag<tags.length && tags[tag].end<=s.start) tag++;
    return !tags[tag] || tags[tag].start>=s.end;
  });
  const fresh=next.speakerSpans.filter(s=>{
    while (index<kept.length && kept[index].end<=s.start) index++;
    return !kept[index] || kept[index].start>=s.end;
  });
  return {...next,artifacts,speakerSpans:kept.concat(fresh).sort((a,b)=>a.start-b.start)};
}

export async function composeDraft(host: DraftHost, id: string, beats: AsyncIterable<Beat> | readonly Beat[], opts: DraftOptions) {
  const streaming=!!(host.run?.movements.size && opts.publish && opts.pacing!=="full_table_before_release");
  const prior = opts.recovering && await host.session.snapshot(MuxArtifactDocFamily,id,host.context);
  const result = opts.completed;
  const movementIds=[...host.run?.movements.keys() ?? []];
  const parts: ReplyDraftPart[] = result.map((b,orderIndex) => ({
    placeId:b.placeId,movementIndex:streaming ? movementIds.indexOf(b.partName)+1 : undefined,
    partName:b.partName, orderIndex, authorSeatId:b.authorSeatId, beatIds:[b.beatId!], status:"ready",
    membraneAcl:beatAudience(b),sceneFocalizerActorId:b.sceneFocalizerActorId,playedBy:b.playedBy,revision:b.partRevision, prose:b.prose, speakerSpans:b.speakerSpans,artifacts:b.artifacts,
  }));
  // Restore the verified released prefix to the new live view without
  // repeating a room publication or granting an unreleased table beat.
  const released=prior ? prior.partOrder.indexOf(prior.releasedThroughPart ?? "")+1 : 0;
  if (released && prior && parts.slice(0,released).every((p,i)=>p.partName===prior.partOrder[i]))
    host.progress?.onReleasedPrefix?.(parts.slice(0,released).filter(p=>!streaming || host.run?.movements.has(p.partName)));
  if (opts.lockedRevision !== undefined) {
    if (!prior || !prior.locked || prior.revision !== opts.lockedRevision || !requireSignOff(prior,[host.author]).ok ||
      prior.partOrder.length !== opts.completed.length || prior.partOrder.some((p,i) => p !== opts.completed[i].partName))
      throw problem("head_seq_conflict",409);
    return { beats: opts.completed, artifact: prior };
  }
  const edit = artifactWriter(host, id, prior ? prior.revision : 0);
  const cast = opts.cast ?? [];
  const clean = (s: string) => extractProseArtifactsAndSpeakers(s, cast);
  if (!prior) await edit({ action: "create", kind: "ReplyDraft",
    membrane: { allowSeats: [host.author, host.keeper, host.clerk, ...(host.run && opts.workflow!=="line"?["editor"]:[]), ...(host.narrator ? [host.narrator] : []), ...(opts.workflow === "line" && opts.lineSeat ? [seatId(opts.lineSeat)] : [])] } });
  else if (prior.locked || parts.some((p,i) => prior.partOrder[i] !== p.partName)) throw problem("head_seq_conflict",409);
  const early = streaming || opts.pacing !== "full_table_before_release" && (!host.run || host.run.direct);
  const names = new Set(parts.map(p => p.partName));
  async function append(beat: Beat, authored?: Readonly<MuxArtifactPartDoc>) {
    host.context.abortSignal?.throwIfAborted();
    const { partName, authorSeatId } = beat;
    const replacing=host.run?.replacingPart(partName) && names.has(partName);
    const index=replacing ? parts.findIndex(p=>p.partName===partName):parts.length;
    if (!partName.trim() || names.has(partName) && !replacing) throw problem("duplicate_part");
    if (prior && prior.partOrder[index] && prior.partOrder[index] !== partName)
      throw problem("head_seq_conflict",409);
    if (opts.workflow === "line" && (parts.length || authorSeatId !== opts.lineSeat)) throw problem("invalid_workflow");
    names.add(partName);
    const prefill = !index && opts.prefix || "";
    const prefix = prefill && clean(prefill).proseLiteral;
    let literal = clean(prefill + beat.prose);
    if (!authored && (beat.artifacts?.length || beat.speakerSpans?.length)) {
      literal=carryProse(prefix+beat.prose,(beat.artifacts ?? []).map(a=>({...a,offset:a.offset+prefix.length})),
        (beat.speakerSpans ?? []).map(s=>({...s,start:s.start+prefix.length,end:s.end+prefix.length})),literal);
    }
    if (!literal.proseLiteral.trim() && !literal.artifacts?.length) throw problem("empty_part");
    const links = authored?.metadata?.beatIds;
    const beatIds = Array.isArray(links) && links.length && links.every((id): id is string => typeof id === "string" && !!id.trim())
      ? links : [beat.beatId ?? crypto.randomUUID()];
    let saved = authored ?? (await edit({ action: "upsertPart", partId: partName, authorSeatId: seatId(authorSeatId),
      content: literal.proseLiteral, metadata: { beatIds } })).part!;
    let part: ReplyDraftPart = { partName, orderIndex: index, authorSeatId, beatIds, status: "ready",
      membraneAcl:beatAudience(beat),sceneFocalizerActorId:beat.sceneFocalizerActorId,revision: saved.revision,
      prose:literal.proseLiteral,speakerSpans:literal.speakerSpans,artifacts:literal.artifacts };
    const review=host.editor && opts.workflow!=="line" && !beat.playerSeatId && !/^player-(action|speech)-/.test(partName);
    const next = review ? await host.editor!(part) : part.prose;
    // The Editor may have committed reply_edit through a separate client.
    // Compare its exact part, then keep the new artifact and part revisions.
    if (review && host.rph) {
      const after=await host.session.snapshot(MuxArtifactDocFamily,id,host.context);
      if (!after) throw problem("target_changed",409);
      if (edit.sync(after)) {
        const current=await host.session.snapshot(MuxArtifactPartDocFamily,id+":"+partName,host.context);
        if (!current || current.content!==next) throw problem("target_changed",409);
        saved=current;
        part={...part,revision:current.revision,status:"edited"};
      }
    }
    if (host.run?.superseded().some(m=>m.partId===partName)) {
      names.delete(partName);
      return;
    }
    // Recovery compares the checkpoint with the stored part, including any prefill or hygiene changes.
    if (next !== part.prose) literal=carryProse(part.prose,part.artifacts ?? [],part.speakerSpans,clean(next));
    if (next !== part.prose || saved.content !== part.prose) {
      if (!literal.proseLiteral.startsWith(prefix) || !literal.proseLiteral.trim() && !literal.artifacts?.length) throw problem("invalid_edit");
      const edited = await edit({ action: "editPart", partId: partName, expectedPartRevision: part.revision,
        content: literal.proseLiteral });
      part = { ...part, revision: edited.part!.revision, status: "edited", prose: literal.proseLiteral,
        speakerSpans:literal.speakerSpans,artifacts:literal.artifacts };
    }
    await host.checkProse?.(part.prose);
    if (opts.workflow === "line" && !host.run?.direct && !await opts.verifyLine?.(part.prose))
      throw problem("line_review_required",409);
    const final={...beat,...literal,prose:part.prose,beatId:beatIds[0],partRevision:part.revision};
    if (final.speakerSpans.some(s=>s.start<0 || s.start>=s.end || s.end>final.prose.length)) throw problem("schema_invalid");
    if (extractAndStripThoughtSpans(final.proseLiteral,opts.validSeatIds).malformed) throw problem("invalid_edit");
    await opts.finalize?.(final,index,beat);
    final.proseLiteral=final.prose;
    final.membraneAcl=beatAudience(final);
    const metadata={beatIds,membraneAcl:final.membraneAcl,speakerSpans:[...final.speakerSpans],
      artifacts:JSON.parse(JSON.stringify(final.artifacts ?? [])),
      ...(final.sceneFocalizerActorId && {sceneFocalizerActorId:final.sceneFocalizerActorId}),
      ...(final.playedBy && {playedBy:final.playedBy}),...final.inferredByUnderstudy && {inferredByUnderstudy:true}};
    const updated=await edit({action:"editPart",partId:partName,expectedPartRevision:part.revision,
      content:final.prose,metadata});
    final.partRevision=updated.part!.revision;
    part={...part,...metadata,prose:final.prose,revision:final.partRevision};
    part={...part,artifacts:final.artifacts ?? []};
    await host.run?.ready();
    if (host.run?.superseded().some(m=>m.partId===partName)) {
      names.delete(partName);
      return;
    }
    await host.run?.accept(partName);
    const release=async()=>{
      if (early && (!streaming || host.run!.movements.has(partName))) {
        if (streaming) {
          await host.run!.check("reply.release");
          await opts.publish!(final,index);
        }
        const {artifact}=await edit({action:"releaseThrough",partId:partName});
        result[index]=final;
        parts[index]=part;
        await host.onRelease?.({...part,placeId:final.placeId,movementIndex:streaming ? host.run!.lastReleasedBeatIndex+1 : undefined,status:"released"},artifact);
      } else {
        result[index]=final;
        parts[index]=part;
      }
    };
    if (streaming && host.run!.movements.has(partName)) await host.run!.publish(partName,release);
    else await release();
  }
  for await (const beat of beats) {
    try {
    // During play a seat can write several parts and return only a backstage handoff.
    const live = host.rph && await host.session.snapshot(MuxArtifactDocFamily,id,host.context);
    if (live && edit.sync(live)) {
      const authoredIds = live.partOrder.filter(p => !names.has(p) || p===beat.partName && host.run?.replacingPart(p));
      for (const partName of authoredIds) {
        const part = await host.session.snapshot(MuxArtifactPartDocFamily,id + ":" + partName,host.context);
        if (!part) throw problem("head_seq_conflict",409);
        if (host.run?.movements.size && beat.partName!==partName) throw problem("movement_not_ready",409);
        await append({ ...beat, partName, prose:part.content, authorSeatId:part.authorSeatId ? actorIdOf(part.authorSeatId) : beat.authorSeatId },part);
      }
      if (authoredIds.length) continue;
    }
    await append(beat);
    } catch (error) {
      if (!host.run?.atCutoff || host.context.abortSignal?.aborted) throw error;
    }
  }
  if (host.run?.atCutoff && host.rph) {
    const current=await host.session.snapshot(MuxArtifactDocFamily,id,host.context);
    if (!current || current.releasedThroughPart!==parts.at(-1)?.partName) throw problem("target_changed",409);
    edit.sync(current);
  }
  if (!parts.length) throw problem("empty_reply");
  if (prior && !host.run?.atCutoff && parts.length < prior.partOrder.length) throw problem("incomplete_reply");
  if (host.run && host.run.replyId===id && host.run.workflowId!=="auto") await host.run.fence();
  if (!early && released<parts.length) {
    await host.run?.ready();
    const { artifact } = await edit({ action: "releaseThrough", partId: parts.at(-1)!.partName });
    for (const part of parts.slice(released)) await host.onRelease?.({ ...part, status: "released" }, artifact);
  }
  await edit({ action: "signOff", seatId: host.author });
  const { artifact } = await edit({ action: "lock", seatId: host.author });
  if (!requireLocked(artifact).ok || !requireSignOff(artifact, [host.author]).ok) throw problem("draft_unapproved");
  return { beats: result, artifact };
}

export async function stageSettlement(host: DraftHost, ref: TakeRef) {
  const { worldId,branchId,turnSeq,takeId } = ref;
  const stages = [["post_release_b1", host.clerk], ["post_release_b2", host.keeper]] as const;
  if (host.rph) {
    await host.settlement?.();
    for (const [stage, to] of stages) await host.rph.room.postMessage({ actorId: host.author, to,
      delivery: "staged", stage, text: JSON.stringify({ worldId,branchId,turnSeq,takeId }) });
    return;
  }
  await onSession(host, async tx => {
    for (const [stage, recipient] of stages) {
      await postChannelMessage(tx, { channelId: host.company, fromSeatId: host.author,
        toSeatIds: [recipient], delivery: "staged", stage, payload: { worldId,branchId,turnSeq,takeId } });
    }
  });
}

export async function drainSettlement(host: DraftHost, stage: "post_release_b1" | "post_release_b2") {
  const seatIds = [stage === "post_release_b1" ? host.clerk : host.keeper];
  if (host.rph) {
    const batch = await host.rph.client.drainStage({ stage,seatIds });
    return batch.map(m => ({ ...m, payload: typeof m.payload === "string" ? JSON.parse(m.payload) as unknown : m.payload }));
  }
  return await onSession(host,tx => drainStage(tx,{ stage,seatIds }));
}
