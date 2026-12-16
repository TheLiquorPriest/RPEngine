// §5.5. Keep the accepted projection with its immutable evidence. Only ordinals
// and pointers go into ledger metadata, partitioned before numbering by reader.
import type { Database } from "bun:sqlite";
import type { Ref } from "rp-harness/contract";
import { ENSEMBLE_PREFIX, type Group, playsGroup } from "../../cast/ensemble";
import type { SceneEvent } from "../../shared/scene-events";
import type { EvidenceService, RevisionRecord } from "../evidence";
import { digest, requireEvidence, same, sequence, sources, validSequence } from "../evidence/scope";
import { project, type SceneContext, type SceneSource } from "./sources";

export interface SceneCut {
  evidence: EvidenceService;
  node: string;
  // Independently verify served path membership, including same-tail rebases.
  current(): boolean;
}

export interface SceneAdmission extends SceneCut {
  revision: RevisionRecord;
  context: SceneContext;
  source: SceneSource;
  // Resolved on the producer's exact served fold, never from a current roster.
  ensemble?: { group: Group; membershipRev: string };
  // Verify exact producer bytes, acceptance on this fold and all disclosed fields.
  accepted(source: SceneSource, event: SceneEvent, reader: string): boolean;
}

export interface SceneMark {
  feed: string;
  high: string;
}

export interface SceneRevision extends RevisionRecord {
  event: SceneEvent;
  node: string;
}

export function location(cut: SceneCut) {
  const { evidence: e, node } = cut;
  const { chat, path: { scene, turn, reality } } = e.scope;
  requireEvidence(node && chat && scene && turn && reality && cut.current() === true, "stale");
  requireEvidence(e.db.query(`SELECT 1 FROM turn t JOIN path_node n ON n.user=t.user AND n.turn=t.id
    JOIN chat c ON c.user=t.user AND c.id=t.chat
    WHERE t.user=? AND t.chat=? AND t.id=? AND n.key=? AND t.status<>'dropped' AND t.joined IS NULL AND c.deleted IS NULL`
  ).get(e.user, chat, turn, node), "stale");
  return { chat, scene, turn, node, path: e.path };
}

export function sceneFeed(at: ReturnType<typeof location>, recipient: string): string {
  return "scene:" + digest([at, recipient]);
}

export function links(event: SceneEvent): Ref[] {
  return [event.sourceRef, ...event.basis, event.roomRev, event.respondsTo, event.supersedes, event.changeRef]
    .filter((ref): ref is Ref => ref !== null);
}

export function ordinal(value: string): number {
  requireEvidence(validSequence(value) && Number.isSafeInteger(Number(value)));
  return Number(value);
}

export function ceiling(db: Database, user: string, turn: string, feed: string): number | undefined {
  const high = db.query<{ value: string }, string[]>(
    "SELECT value FROM turn_ledger_meta WHERE user=? AND turn=? AND kind=? AND key='high'"
  ).get(user, turn, feed);
  return high ? ordinal(high.value) : undefined;
}

function identity(source: SceneSource, ref: Ref, context: SceneContext, event: SceneEvent["kind"]) {
  if (context.changeRef && (event === "attempt" || event === "roll")) return ["change", context.changeRef.id, event];
  switch (source.type) {
    case "trace": return [source.type, source.record.generation, source.record.run, source.record.seq,
      source.record.event.kind === "tool_ended" ? source.operation ?? null : null];
    case "change": return [source.type, source.id, event];
    case "rehearsal": return [source.type, source.id, context.trial, source.call, source.row.ord, ref.rev];
    case "trial": return [source.type, source.id, source.action, ref.rev];
    default: return [source.type, ref];
  }
}

// The caller owns the write transaction. Publish returned marks only after commit.
export function appendScene(db: Database, admission: SceneAdmission): SceneMark[] {
  const { evidence: e, revision, context: c, source, node } = admission;
  e.write(db);
  const at = location(admission);
  const { scene, turn } = at;
  const { path, generation } = e.scope;
  const { source: sourceRef } = revision.material;
  requireEvidence(same(path, revision.basis.scope) && !revision.unavailable && revision.type !== "unknown");
  requireEvidence((c.stage !== "replacement" && c.stage !== "correction") || c.supersedes);
  requireEvidence(!c.playedBy || c.playedBy.definition && c.playedBy.key && c.playedBy.membershipRev);
  if (c.playedBy && playsGroup(c.playedBy)) {
    const resolved = admission.ensemble;
    requireEvidence(resolved && resolved.membershipRev === c.playedBy.membershipRev
      && c.playedBy.key === ENSEMBLE_PREFIX + resolved.group.key, "stale");
    const members = resolved.group.members;
    requireEvidence(members.length && members.length <= e.host.rows, "unavailable");
    requireEvidence(c.voice === null || members.some(m => m.character.id === c.voice), "forbidden");
  }
  requireEvidence(c.stage !== "rehearsal" || c.trial && !c.changeRef);
  const fact = project(e, source, c, revision);
  const id = digest([at, identity(source, sourceRef, c, fact.kind)]);
  const event: SceneEvent = {
    ...fact, id, seq: "0", scene, generation, take: path.take ?? null, beat: c.beat, trial: c.trial, clock: c.clock, stage: c.stage,
    actor: c.actor, playedBy: c.playedBy, voice: c.voice, understudy: c.understudy, audience: c.audience,
    respondsTo: c.respondsTo, parallelGroup: c.parallelGroup, basis: sources(revision.basis), sourceRef,
    changeRef: c.changeRef, supersedes: c.supersedes, roomRev: c.roomRev,
  };
  const record: SceneRevision = { ...revision, event, node };
  const refs = links(event);
  e.bounded(record, refs.length * revision.audience.length);
  requireEvidence(new Set(revision.audience).size === revision.audience.length);
  for (const reader of revision.audience) {
    requireEvidence(reader && refs.every(ref => e.visible(ref, reader)) && admission.accepted(source, event, reader) === true, "forbidden");
  }
  e.append(db, record, c.supersedes);
  const row = db.query<{ seq: number }, string[]>(
    "SELECT seq FROM evidence_revision WHERE user=? AND path=? AND origin=?"
  ).get(e.user, e.path, record.origin);
  requireEvidence(row, "unavailable");
  const pointer = sequence(row.seq);
  const marks: SceneMark[] = [];
  for (const reader of revision.audience) {
    const feed = sceneFeed(at, reader);
    const key = "id:" + id;
    const prior = db.query<{ value: string }, string[]>(
      "SELECT value FROM turn_ledger_meta WHERE user=? AND turn=? AND kind=? AND key=?"
    ).get(e.user, turn, feed, key);
    if (prior) {
      requireEvidence(prior.value === pointer, "conflict");
      continue;
    }
    const high = sequence((ceiling(db, e.user, turn, feed) ?? 0) + 1);
    db.run("INSERT INTO turn_ledger_meta(user,turn,kind,key,value,extra) VALUES(?,?,?,?,?,NULL),(?,?,?,?,?,?)",
      [e.user, turn, feed, key, pointer, e.user, turn, feed, "seq:" + high, pointer, digest([feed, high, record])]);
    db.run("INSERT OR REPLACE INTO turn_ledger_meta(user,turn,kind,key,value) VALUES(?,?,?,'high',?)", [e.user, turn, feed, high]);
    marks.push({ feed, high });
  }
  return marks;
}
