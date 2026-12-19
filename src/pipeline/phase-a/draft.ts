// CORE §6.2, RPH §§2.2, 8.2. Each released prefix is observable in its own durable Pi commit.
import type { Context } from "@earendil-works/chord/context";
import type { Session, Tx } from "@earendil-works/pi-durable";
import { drainStage, mutateMuxArtifact, postChannelMessage, requireLocked, requireSignOff, MuxArtifactDocFamily,
  type MuxArtifactAction, type MuxArtifactDoc } from "pi-multiplex";
import { seatId, type Multiplex } from "rp-harness";
import type { PacingPolicy, ReplyDraftPart, TurnWorkflowKind } from "../../kernel/types";
import { sanitizeProseAndExtractSpeakers, type CastSpeaker } from "../prose";
import { problem, type Beat, type TakeRef } from "./store";

export interface DraftHost {
  session: Pick<Session, "commit" | "snapshot">;
  context: Context;
  multiplex: Pick<Multiplex, "id" | "bind">;
  author: string;
  clerk: string;
  keeper: string;
  company: string;
  editor?: (part: ReplyDraftPart) => Promise<string>;
  onRelease?: (part: ReplyDraftPart, artifact: MuxArtifactDoc) => void | Promise<void>;
}
export function onSession<T>(host: DraftHost, work: (tx: Tx) => Promise<T>) {
  return host.session.commit(async tx => {
    await host.multiplex.bind(tx, host.context);
    return work(tx);
  }, host.context);
}

type Action<A = MuxArtifactAction> = A extends MuxArtifactAction ? Omit<A, "artifactId" | "expectedRevision"> : never;
export function artifactWriter(host: DraftHost, artifactId: string, revision = 0) {
  return async (action: Action) => {
    const result = await onSession(host, tx => mutateMuxArtifact(tx, { ...action, artifactId, expectedRevision: revision }));
    if (!result.ok) throw Object.assign(problem(result.error, 409), { artifactId, result });
    revision = result.artifact.revision;
    return result;
  };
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
  workflow: TurnWorkflowKind;
  pacing?: PacingPolicy;
  cast?: readonly CastSpeaker[];
  prefix?: string;
  lineSeat?: string;
  verifyLine?: (prose: string) => Promise<boolean>;
  completed: DraftBeat[];
  recovering?: boolean;
  lockedRevision?: number;
}
export type DraftBeat = Beat & ReturnType<typeof sanitizeProseAndExtractSpeakers> & { partRevision: number };

export async function composeDraft(host: DraftHost, id: string, beats: AsyncIterable<Beat> | readonly Beat[], opts: DraftOptions) {
  const prior = opts.recovering && await host.session.snapshot(MuxArtifactDocFamily,id,host.context);
  if (opts.lockedRevision !== undefined) {
    if (!prior || !prior.locked || prior.revision !== opts.lockedRevision || !requireSignOff(prior,[host.author]).ok ||
      prior.partOrder.length !== opts.completed.length || prior.partOrder.some((p,i) => p !== opts.completed[i].partName))
      throw problem("head_seq_conflict",409);
    return { beats: opts.completed, artifact: prior };
  }
  const edit = artifactWriter(host, id, prior ? prior.revision : 0);
  const result = opts.completed;
  const parts: ReplyDraftPart[] = result.map((b,orderIndex) => ({
    partName:b.partName, orderIndex, authorSeatId:b.authorSeatId, beatIds:[b.beatId!], status:"ready",
    revision:b.partRevision, prose:b.prose, speakerSpans:b.speakerSpans,
  }));
  const cast = opts.cast ?? [];
  const clean = (s: string) => sanitizeProseAndExtractSpeakers(s, cast);
  if (!prior) await edit({ action: "create", kind: "ReplyDraft",
    membrane: { allowSeats: [host.author, host.keeper, host.clerk, ...(opts.workflow === "line" && opts.lineSeat ? [seatId(opts.lineSeat)] : [])] } });
  else if (prior.locked || parts.some((p,i) => prior.partOrder[i] !== p.partName)) throw problem("head_seq_conflict",409);
  const early = opts.pacing !== "full_table_before_release";
  const names = new Set(parts.map(p => p.partName));
  for await (const beat of beats) {
    host.context.abortSignal?.throwIfAborted();
    const { partName, authorSeatId } = beat;
    if (!partName.trim() || names.has(partName)) throw problem("duplicate_part");
    if (prior && prior.partOrder[parts.length] && prior.partOrder[parts.length] !== partName)
      throw problem("head_seq_conflict",409);
    if ((opts.workflow === "scene" && parts.length >= 2) ||
      (opts.workflow === "line" && (parts.length || authorSeatId !== opts.lineSeat))) throw problem("invalid_workflow");
    names.add(partName);
    const prefix = !parts.length && opts.prefix ? clean(opts.prefix).proseLiteral : "";
    let literal = clean(prefix + beat.prose);
    if (!literal.proseLiteral.trim()) throw problem("empty_part");
    const beatIds = [beat.beatId ?? crypto.randomUUID()];
    const saved = await edit({ action: "upsertPart", partId: partName, authorSeatId: seatId(authorSeatId),
      content: literal.proseLiteral, metadata: { beatIds } });
    let part: ReplyDraftPart = { partName, orderIndex: parts.length, authorSeatId, beatIds, status: "ready",
      revision: saved.part!.revision, prose: literal.proseLiteral, speakerSpans: literal.speakerSpans };
    if (host.editor && opts.workflow !== "line") {
      const next = await host.editor(part);
      if (next !== part.prose) {
        literal = clean(next);
        if (!literal.proseLiteral.startsWith(prefix) || !literal.proseLiteral.trim()) throw problem("invalid_edit");
        const edited = await edit({ action: "editPart", partId: partName, expectedPartRevision: part.revision,
          content: literal.proseLiteral });
        part = { ...part, revision: edited.part!.revision, status: "edited", prose: literal.proseLiteral,
          speakerSpans: literal.speakerSpans };
      }
    }
    if (opts.workflow === "line" && !await opts.verifyLine?.(part.prose)) throw problem("line_review_required");
    result.push({ ...beat, ...literal, prose: part.prose, beatId: beatIds[0], partRevision: part.revision });
    parts.push(part);
    if (early) {
      const { artifact } = await edit({ action: "releaseThrough", partId: partName });
      await host.onRelease?.({ ...part, status: "released" }, artifact);
    }
  }
  if (!parts.length) throw problem("empty_reply");
  if (prior && parts.length < prior.partOrder.length) throw problem("incomplete_reply");
  if (!early) {
    const { artifact } = await edit({ action: "releaseThrough", partId: parts.at(-1)!.partName });
    for (const part of parts) await host.onRelease?.({ ...part, status: "released" }, artifact);
  }
  await edit({ action: "signOff", seatId: host.author });
  const { artifact } = await edit({ action: "lock", seatId: host.author });
  if (!requireLocked(artifact).ok || !requireSignOff(artifact, [host.author]).ok) throw problem("draft_unapproved");
  return { beats: result, artifact };
}

export async function stageSettlement(host: DraftHost, ref: TakeRef) {
  const { worldId,branchId,turnSeq,takeId } = ref;
  await onSession(host, async tx => {
    for (const [stage, recipient] of [["post_release_b1", host.clerk], ["post_release_b2", host.keeper]]) {
      await postChannelMessage(tx, { channelId: host.company, fromSeatId: host.author,
        toSeatIds: [recipient], delivery: "staged", stage, payload: { worldId,branchId,turnSeq,takeId } });
    }
  });
}

export function drainSettlement(host: DraftHost, stage: "post_release_b1" | "post_release_b2") {
  return onSession(host, tx => drainStage(tx, { stage, seatIds: [stage === "post_release_b1" ? host.clerk : host.keeper] }));
}
