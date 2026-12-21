// CORE §5.1, API ch. 5. Walk the causal graph from the selected occurrence.
// A preview and its application use the identical branch-local projection.
import { documents, deletePrivateDeskDoc } from "../desk";
import { lineage, onBranch, recordChanges, type MindWrite, type MindSql, type Viewer } from "./access";
import { belief, beliefRows, commitBelief, omniscient, requireEditor } from "./beliefs";
import { episode, episodes } from "./episodes";
import { positions, saveSeat, storedSeat } from "./seat";
import { readCut } from "../../kernel/cow/read";

type Target = MindWrite & Partial<Viewer> & { episodeId: string };
const choices = ["keep","downgrade_confidence","clear","mark_disputed"] as const;
type Decision = typeof choices[number];
type Strike = Target & { beliefChoices?: Readonly<Record<string,Decision>>;
  cascadeEpisodeIds?: readonly string[]; removeNoteIds?: readonly string[] };

async function impact(sql: MindSql, q: Target, internal = false) {
  const [source] = await sql`WITH ${lineage(sql,q)} SELECT * FROM (${episodes(sql,q,q.actorId)}) e
    WHERE episode_id=${q.episodeId} LIMIT 1`;
  if (!source) throw new RangeError("Missing active episode");
  const target = episode(source);
  // Use the two reverse GIN indexes for discovery. A touched old revision
  // never wins over a more recent correction or a child's tombstone.
  const active = beliefRows(sql,sql`${q.actorId}`,sql`b.subject_kind=candidate.subject_kind
    AND b.subject_id=candidate.subject_id AND b.claim_facet=candidate.claim_facet`);
  const rows = await sql`WITH RECURSIVE ${lineage(sql,q)}, touched(id) AS (
      SELECT candidate.belief_rev_id FROM rpe_v5.rpe_cast_belief candidate
      JOIN lineage l ON candidate.world_id=l.wid AND candidate.branch_id=l.bid AND candidate.state_seq<=l.cap
      WHERE candidate.supporting_episode_ids @> ARRAY[${q.episodeId}]::uuid[] AND candidate.actor_id=${q.actorId}
        AND candidate.belief_rev_id=(SELECT belief_rev_id FROM (${active}) a LIMIT 1)
      UNION
      SELECT candidate.belief_rev_id FROM touched t JOIN rpe_v5.rpe_cast_belief candidate
        ON candidate.derived_from_belief_rev_ids @> ARRAY[t.id]
      JOIN lineage l ON candidate.world_id=l.wid AND candidate.branch_id=l.bid AND candidate.state_seq<=l.cap
      WHERE candidate.actor_id=${q.actorId} AND candidate.belief_rev_id=(SELECT belief_rev_id FROM (${active}) a LIMIT 1)
    )
    SELECT b.*,ARRAY(SELECT episode_id FROM (${episodes(sql,q,q.actorId)}) v
        WHERE episode_id=ANY(b.supporting_episode_ids) AND episode_id<>${q.episodeId}
        ORDER BY episode_id LIMIT cardinality(b.supporting_episode_ids)) AS others
    FROM touched t JOIN rpe_v5.rpe_cast_belief b ON b.belief_rev_id=t.id
    ORDER BY b.subject_kind,b.subject_id,b.claim_facet LIMIT (SELECT count(*) FROM touched)`;
  const solelySupportedBeliefs = [], multiSourceBeliefs = [];
  for (const row of rows) {
    const b = belief(row,q.branchId,internal || omniscient(q));
    if (!row.others.length && !b.derivedFromBeliefRevIds.length && b.epistemicMode !== "inferred"
      && b.supportingEpisodeIds.includes(q.episodeId)) solelySupportedBeliefs.push(b);
    else multiSourceBeliefs.push({ ...b, choices, activeOtherEpisodeIds: row.others as string[] });
  }
  const seat = await storedSeat(sql,q);
  const scarsAndDeskNotes: { id: string; kind: "scar" | "slot" | "desk"; text: string }[] = [];
  seat?.geologicalSelf.scarsAndTraumas.forEach((text,i) => {
    if (text.includes(q.episodeId) || text === target.summaryMd) scarsAndDeskNotes.push({ id: "scar:"+i, kind: "scar", text });
  });
  for (const slot of seat?.workingSlots ?? []) {
    if (slot.text.includes(q.episodeId) || slot.sourceBlueprintId === q.episodeId || slot.text === target.summaryMd)
      scarsAndDeskNotes.push({ id: "slot:"+slot.slotId, kind: "slot", text: slot.text });
  }
  let after = "";
  for (;;) {
    const docs = await sql`WITH ${lineage(sql,q)} SELECT doc_path FROM (${documents(sql,q,undefined,after)}) d
      WHERE position(${q.episodeId} in content_md)>0 OR position(${q.episodeId} in doc_path)>0 ORDER BY doc_path LIMIT 100`;
    for (const d of docs) scarsAndDeskNotes.push({ id: "desk:"+d.doc_path, kind: "desk", text: d.doc_path });
    if (docs.length<100) break;
    after = docs.at(-1)!.doc_path;
  }
  const peerHearsayEchoes = [];
  let cursor: string | undefined;
  for (;;) {
    const peers = await sql`WITH ${lineage(sql,q)} SELECT * FROM (${episodes(sql,q)}) peer
      WHERE peer.actor_id<>${q.actorId} AND (peer.source_episode_id=${q.episodeId}
        OR (peer.indexed_receipt_ids && ${target.sourceReceiptIds}::uuid[] AND peer.source_receipt_ids && ${target.sourceReceiptIds}::uuid[]))
        ${cursor ? sql`AND episode_id>${cursor}` : sql``} ORDER BY episode_id LIMIT 100`;
    peerHearsayEchoes.push(...peers.map(episode));
    if (peers.length<100) break;
    cursor = peers.at(-1)!.episode_id;
  }
  return { episode: target, solelySupportedBeliefs, multiSourceBeliefs, scarsAndDeskNotes, peerHearsayEchoes };
}

export async function previewEpisodeStrike(sql: MindSql, input: Target) {
  requireEditor(input);
  const cut = await readCut(sql,input);
  return { stateSeq: cut.seq, ...await impact(sql,{ ...input, realityId: cut.realityId, asOfStateSeq: cut.seq }) };
}

export async function strikeEpisode(sql: MindSql, input: Strike) {
  requireEditor(input);
  return onBranch(sql,input,async (tx,head) => {
    const cascades = new Set(input.cascadeEpisodeIds), remove = new Set(input.removeNoteIds);
    const decisions = new Map(Object.entries(input.beliefChoices ?? {}));
    const queue: Target[] = [input];
    const struck = new Set<string>();
    for (const q of queue) {
      if (struck.has(q.episodeId)) continue;
      const view = await impact(tx,q,true);
      struck.add(q.episodeId);
      const { actorId, episodeId } = q;
      for (const peer of view.peerHearsayEchoes) {
        if (cascades.delete(peer.episodeId)) queue.push({ ...q, actorId: peer.actorId, episodeId: peer.episodeId });
      }
      for (const prior of [...view.solelySupportedBeliefs.map(b => ({ ...b, choices: undefined, activeOtherEpisodeIds: [] })),
        ...view.multiSourceBeliefs]) {
        const multi = !!prior.choices;
        const decision = multi ? decisions.get(prior.beliefRevId) ?? "keep" : "clear";
        if (!choices.includes(decision)) throw new RangeError("Invalid belief choice");
        if (multi) decisions.delete(prior.beliefRevId);
        const { choices: _, activeOtherEpisodeIds, ...previous } = prior;
        await commitBelief(tx,q,previous,{ ...previous, beliefRevId: Bun.randomUUIDv7(), stateSeq: head,
          literaryTurnSeq: input.literaryTurnSeq ?? null, supportingEpisodeIds: activeOtherEpisodeIds,
          derivedFromBeliefRevIds: previous.derivedFromBeliefRevIds.filter(id =>
            !view.solelySupportedBeliefs.some(b => b.beliefRevId === id)),
          deleted: decision === "clear", stance: decision === "mark_disputed" ? "doubts" : previous.stance,
          confidenceBps: decision === "downgrade_confidence" ? Math.floor(previous.confidenceBps/2) : previous.confidenceBps });
      }
      if (q === input && remove.size) {
        const selected = view.scarsAndDeskNotes.filter(n => remove.has(n.id));
        if (selected.length !== remove.size) throw new RangeError("Unknown review item");
        for (const note of selected) if (note.kind === "desk")
          await deletePrivateDeskDoc(tx,{ ...q, callerRole: "Author", veilState: "open", docPath: note.text });
        const old = await storedSeat(tx,q);
        if (old && selected.some(n => n.kind !== "desk")) await saveSeat(tx,q,head,old,{
          geologicalSelf: { ...old.geologicalSelf, scarsAndTraumas: old.geologicalSelf.scarsAndTraumas.filter((_,i) => !remove.has("scar:"+i)) },
          workingSlots: positions(old.workingSlots).filter(s => !remove.has("slot:"+s.slotId)),
        });
      }
      await recordChanges(tx,q,"memory",head,[{ id: episodeId, actorId, previous: { struck: false },
        next: { struck: true, struckAtStateSeq: head } }]);
    }
    if (cascades.size || decisions.size) throw new RangeError("Strike choices no longer match active evidence");
    return { stateSeq: head, struckEpisodeIds: [...struck] };
  });
}
