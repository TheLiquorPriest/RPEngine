// CORE §3.3 primitives 3–5 and API ch. 4. Containment is a forest independent of legal relations.
import type { Row, TransactionSql } from "postgres";
import type { PhysicalParentEdge } from "../types";
import { effective, json, realityAt, lineage, pageSize, readCut, readState, type Cut, type Database, type Scope } from "../cow/read";
import { mutate, revision, type WriteRequest } from "../cow/write";
import type { Custody, Revision } from "../cow/projections";
import { relationsAt } from "../entities/relations";
import { arrivalPose, checkFootprint, validatePlaces } from "../spatial";

// Parent and place checks need no revision payload on the main timeline.
function pointers(sql: Database, c: Cut) {
  return c.parentBranchId ? effective(sql, c) : sql`SELECT * FROM rpe_v5.rpe_kernel_head_ptr
    WHERE world_id=${c.worldId} AND branch_id=${c.branchId} AND reality_id=${c.realityId}`;
}

function ancestors(sql: Database, ids: string[], depth?: number) {
  return sql`SELECT e.entity_id AS root,e.entity_id,e.parent_entity_id,e.place_id,ARRAY[e.entity_id] AS path,false AS cycle
    FROM e WHERE e.entity_id=ANY(${ids}::text[]) AND NOT e.deleted
    UNION ALL SELECT a.root,p.entity_id,p.parent_entity_id,p.place_id,a.path||p.entity_id,p.entity_id=ANY(a.path)
      FROM ancestors a JOIN e p ON p.entity_id=a.parent_entity_id WHERE NOT a.cycle AND NOT p.deleted
      ${depth ? sql`AND cardinality(a.path)<${depth}` : sql``}`;
}
function loads(sql: Database) {
  return sql`contents AS (
      SELECT root,root AS id,0 AS depth FROM containers
      UNION ALL SELECT c.root,e.entity_id,c.depth+1 FROM contents c JOIN e ON e.parent_entity_id=c.id
        WHERE NOT e.deleted AND c.depth<=32
    ), totals AS (
      SELECT c.root,count(*)::int AS item_count,coalesce(sum((e.state_json#>>'{physical,massKg}')::float8 *
          (e.state_json#>>'{physical,quantity}')::float8),0) AS mass,
        coalesce(sum((e.state_json#>>'{physical,volumeL}')::float8 *
          (e.state_json#>>'{physical,quantity}')::float8),0) AS volume
        FROM contents c JOIN e ON e.entity_id=c.id WHERE c.root<>c.id GROUP BY c.root
    )`;
}

// First project all changed edges, then check the resulting graph (including
// multi-entity swaps). Any fault unwinds the enclosing receipt transaction.
export async function projectPhysicalChanges(tx: TransactionSql, cut: Cut, revisions: Revision[], receiptId: string) {
  await tx`WITH inserted AS (
    INSERT INTO rpe_v5.rpe_entity_rev(world_id,branch_id,reality_id,entity_id,state_seq,literary_turn_seq,receipt_id,kind,canonical_name,
      human_handle,standing,speaker_color,alive_or_intact,is_public_baseline,state_json,physical_parent,deleted)
    SELECT ${cut.worldId},${cut.branchId},v->>'realityId',e->>'entityId',${cut.headSeq},${cut.literaryTurnSeq},${receiptId},e->>'kind',
      e->>'canonicalName',e->>'humanHandle',e->>'standing',e->>'speakerColor',(e->>'aliveOrIntact')::boolean,
      coalesce((e->>'isPublicBaseline')::boolean,false),e,e->'physicalParent',
      coalesce((e->>'deleted')::boolean,false)
    FROM jsonb_array_elements(${json(tx, revisions)}) v CROSS JOIN LATERAL (SELECT v->'entity' AS e) s
    RETURNING *
  ) INSERT INTO rpe_v5.rpe_kernel_head_ptr(world_id,branch_id,reality_id,entity_id,state_seq,literary_turn_seq,receipt_id,kind,
    canonical_name,human_handle,standing,place_id,parent_entity_id,parent_mode,alive_or_intact,deleted)
    SELECT world_id,branch_id,reality_id,entity_id,state_seq,literary_turn_seq,receipt_id,kind,canonical_name,human_handle,standing,
      physical_parent#>>'{pose,placeId}',coalesce(physical_parent->>'parentEntityId',physical_parent->>'surfaceEntityId',
      physical_parent->>'hostEntityId'),physical_parent->>'mode',alive_or_intact,deleted FROM inserted
    ON CONFLICT(branch_id,reality_id,entity_id) DO UPDATE SET state_seq=excluded.state_seq,literary_turn_seq=excluded.literary_turn_seq,
      receipt_id=excluded.receipt_id,alive_or_intact=excluded.alive_or_intact,
      kind=excluded.kind,canonical_name=excluded.canonical_name,human_handle=excluded.human_handle,standing=excluded.standing,
      place_id=excluded.place_id,parent_entity_id=excluded.parent_entity_id,parent_mode=excluded.parent_mode,deleted=excluded.deleted
    WHERE rpe_kernel_head_ptr.world_id=excluded.world_id`;

  for (const [realityId, changes] of Object.entries(Object.groupBy(revisions, v => v.realityId))) {
    const c = { ...cut, realityId }, states = changes!.map(v => v.entity), ids = states.map(v => v.entityId);
    if (states.some(s => s.kind === "place" || s.kind === "vehicle")) await validatePlaces(tx, c, ids);
    const [fault] = await tx`WITH RECURSIVE e AS (${pointers(tx, c)}), ancestors AS (${ancestors(tx, ids)})
      SELECT 'Containment cycle' AS reason FROM ancestors WHERE cycle
      UNION ALL SELECT 'Containment exceeds depth 32' FROM ancestors WHERE cardinality(path)>33
      UNION ALL SELECT 'Invalid physical parent' FROM e child LEFT JOIN e p ON p.entity_id=child.parent_entity_id
        WHERE NOT child.deleted AND child.parent_entity_id IS NOT NULL
          AND (child.entity_id=ANY(${ids}::text[]) OR child.parent_entity_id=ANY(${ids}::text[]))
          AND (p.entity_id IS NULL OR p.deleted OR p.kind NOT IN ('person','item','container','vehicle'))
      UNION ALL SELECT 'Invalid physical place' FROM e child LEFT JOIN e p ON p.entity_id=child.place_id
        WHERE NOT child.deleted AND child.parent_mode='at_place'
          AND (child.entity_id=ANY(${ids}::text[]) OR child.place_id=ANY(${ids}::text[]))
          AND (p.entity_id IS NULL OR p.deleted OR p.kind<>'place') LIMIT 1`;
    if (fault) throw new Error(fault.reason);
    const [full] = await tx`WITH RECURSIVE e AS (${effective(tx, c)}), ancestors AS (${ancestors(tx, ids)}),
      containers AS (SELECT DISTINCT a.entity_id AS root FROM ancestors a JOIN e USING(entity_id)
        WHERE e.state_json ? 'capacity' OR a.parent_entity_id IS NULL), ${loads(tx)}
      SELECT root FROM contents WHERE depth>32 UNION ALL SELECT root FROM totals JOIN e ON e.entity_id=root
        WHERE mass>(state_json#>>'{capacity,massKg}')::float8 OR volume>(state_json#>>'{capacity,volumeL}')::float8 LIMIT 1`;
    if (full) throw new Error("Container capacity exceeded");

    // Keep immutable revision keys on untouched children. Only a moved
    // subtree gets local pointer overrides, even if its root was inherited.
    await tx`WITH RECURSIVE e AS (${pointers(tx, c)}), ancestors AS (${ancestors(tx, ids)}),
      moved AS (
        SELECT root AS id,place_id FROM ancestors WHERE parent_entity_id IS NULL
        UNION SELECT e.entity_id,m.place_id FROM moved m JOIN e ON e.parent_entity_id=m.id WHERE NOT e.deleted
      ) INSERT INTO rpe_v5.rpe_kernel_head_ptr(world_id,branch_id,reality_id,entity_id,state_seq,literary_turn_seq,receipt_id,kind,
        canonical_name,human_handle,standing,place_id,parent_entity_id,parent_mode,alive_or_intact,deleted)
        SELECT ${c.worldId},${c.branchId},${realityId},e.entity_id,e.state_seq,e.literary_turn_seq,e.receipt_id,e.kind,e.canonical_name,
          e.human_handle,e.standing,m.place_id,e.parent_entity_id,e.parent_mode,e.alive_or_intact,false
        FROM moved m JOIN e ON e.entity_id=m.id WHERE e.place_id IS DISTINCT FROM m.place_id
        ON CONFLICT(branch_id,reality_id,entity_id) DO UPDATE SET place_id=excluded.place_id
        WHERE rpe_kernel_head_ptr.world_id=excluded.world_id`;
  }
}


type Transfer = WriteRequest & {
  entityId: string; physicalParent: PhysicalParentEdge | null; portalId?: string;
  witnessActorIds?: readonly string[]; actorEntityId?: string;
};

// A carried bag has a physical holder. An uncarried chest can instead have an
// off-stage legal owner. No perception rows are allocated just for possession.
async function priorHolder(tx: TransactionSql, c: Cut, edge: Extract<PhysicalParentEdge,{mode:"inside"}>) {
  const path = await tx`WITH RECURSIVE e AS (${effective(tx,c)}),
    ancestors AS (${ancestors(tx,[edge.parentEntityId],33)})
    SELECT a.entity_id,e.kind,e.physical_parent->>'slot' AS slot,a.place_id FROM ancestors a JOIN e USING(entity_id)
    ORDER BY cardinality(a.path) LIMIT 33`;
  const holder = path.find(v => v.kind === "person");
  const stowed = edge.slot === "stowed" || path.some(v => v.slot === "stowed");
  if (holder) return stowed ? String(holder.entity_id) : undefined;
  const containers = path.filter(v=>v.kind === "container").map(v=>String(v.entity_id));
  if (!containers.length) return;
  const place = path.at(-1)?.place_id;
  let cursor: string | undefined;
  for (;;) {
    const edges = await relationsAt(tx,c,{rootEntityIds:containers,types:["legal_owner","presumed_owner"],limit:200,cursor});
    const owners = edges.filter(v=>containers.includes(v.toEntityId)).map(v=>v.fromEntityId);
    if (owners.length) {
      const [owner] = await tx`WITH RECURSIVE e AS (${effective(tx,c)}),
        ancestors AS (${ancestors(tx,owners,33)})
        SELECT a.root FROM ancestors a JOIN e ON e.entity_id=a.root WHERE e.kind='person' AND a.parent_entity_id IS NULL
          AND (${stowed} OR a.place_id IS NULL OR a.place_id IS DISTINCT FROM ${place ?? null})
        ORDER BY array_position(${owners}::text[],a.root) LIMIT 1`;
      if (owner) return String(owner.root);
    }
    if (edges.length < 200) return;
    cursor = edges.at(-1)!.relationId;
  }
}

function custodyAt(sql: Database, c: Cut, actorId?: string, itemId?: string) {
  return sql`SELECT * FROM (SELECT DISTINCT ON (actor_id,subject_id) actor_id,subject_id,stance,claim_md,
      state_seq,deleted,retcon_fence_id,retcon_disposition FROM (${lineage(sql,c)}) l JOIN rpe_v5.rpe_cast_belief v USING(branch_id)
      WHERE v.world_id=${c.worldId} AND reality_id=${c.realityId} AND state_seq<=l.max_seq
        AND subject_kind='item' AND claim_facet='custody'
        ${actorId ? sql`AND actor_id=${actorId}` : sql``} ${itemId ? sql`AND subject_id=${itemId}` : sql``}
      ORDER BY actor_id,subject_id,l.ord DESC,state_seq DESC,belief_rev_id DESC) b
      WHERE NOT deleted AND retcon_disposition IS DISTINCT FROM 'excised'
        AND (retcon_fence_id IS NULL OR retcon_disposition='permitted_character_error')
        AND stance='deceived' AND claim_md IS JSON OBJECT`;
}

type DiscoveryAction = "reach" | "draw" | "use" | "inspect";
type Discovery = { actorId: string } & (
  { action: "enter"; placeId: string } | { action: DiscoveryAction; targetId: string }
);

// The movement / interaction already holds the branch CAS. Journal each
// discovery at that same cut, with an independent reversible custody delta.
// Only containers whose chain ends at this place without a holder qualify.
export async function discoverCustody(tx: TransactionSql, c: Cut, q: WriteRequest, source: string, event: Discovery) {
  const { actorId,action } = event;
  const room = event.action === "enter" ? event.placeId : undefined;
  const target = event.action === "enter" ? undefined : event.targetId;
  const clock = await realityAt(tx,c);
  if (!clock) throw new Error("Unknown reality");
  const rows = await tx`WITH RECURSIVE suspects AS (
      SELECT b.subject_id,b.claim_md::jsonb AS claim,b.claim_md::jsonb->>'lastContainerEntityId' AS container
      FROM (${custodyAt(tx,c,actorId)}) b
      LEFT JOIN (${effective(tx,c)}) o ON o.entity_id=b.subject_id AND NOT o.deleted
      WHERE b.claim_md::jsonb ? 'lastContainerEntityId'
        ${target ? tx`AND (b.subject_id=${target} OR b.claim_md::jsonb->>'lastContainerEntityId'=${target})` : tx``}
        AND (coalesce((b.claim_md::jsonb->>'unawarePlanted')::boolean,false) <>
          (o.parent_entity_id IS DISTINCT FROM b.claim_md::jsonb->>'lastContainerEntityId'
            OR o.physical_parent->>'slot' IS DISTINCT FROM b.claim_md::jsonb->>'lastSlot'))
    ), e AS NOT MATERIALIZED (${pointers(tx,c)}), path AS (
      SELECT s.subject_id,p.parent_entity_id,p.place_id,1 AS depth FROM suspects s
      JOIN e p ON p.entity_id=s.container AND p.kind='container' AND NOT p.deleted
      UNION ALL SELECT a.subject_id,p.parent_entity_id,p.place_id,a.depth+1 FROM path a
      JOIN e p ON p.entity_id=a.parent_entity_id AND p.kind<>'person' AND NOT p.deleted WHERE a.depth<33
    ), alerts AS (
      SELECT gen_random_uuid() AS id,s.*,case when s.claim @> '{"unawarePlanted":true}' then 'surprise_planted' else 'surprise_missing' end as surprise,jsonb_build_object('actorId',${actorId}::text,'itemId',s.subject_id,
        'stance','deceived','claim',s.claim) AS prior FROM suspects s
      ${room ? tx`WHERE EXISTS (SELECT FROM path p WHERE p.subject_id=s.subject_id AND p.parent_entity_id IS NULL
        AND p.place_id=${room})` : tx``}
    ), journal AS (
      INSERT INTO rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,
        beat_index,world_clock_ms,actor_seat,op_kind,target_entity_ids,target_place_id,before_slice,after_slice,
        worded_summary,sovereignty_snapshot,created_at,conservation_group_id,write_version_vector)
      SELECT id,${c.worldId},${c.branchId},${c.realityId},${c.headSeq},${c.literaryTurnSeq},${q.takeId ?? null},
        ${q.beatIndex ?? 0},${clock.clockEpochMs},${q.actorSeat},surprise,ARRAY[${actorId},subject_id,container],
        ${room ?? null},jsonb_build_object('custody',prior),jsonb_build_object('sourceReceiptIds',jsonb_build_array(${source}::uuid),
          'custody',prior||jsonb_build_object('stance','certain','claim',claim||jsonb_build_object(
            'missing',surprise='surprise_missing','unawarePlanted',false,'lastCheckedTurnSeq',${c.literaryTurnSeq ?? c.headTurnSeq}::bigint))),
        surprise,${json(tx,c.sovereigntyProfile)},${Date.now()},${q.conservationGroupId ?? source}::uuid,
        jsonb_build_object('custody:'||${actorId}::text||':'||subject_id,${c.seq}::bigint) FROM alerts
      RETURNING receipt_id,op_kind,after_slice->'custody' AS custody
    ), corrected AS (
      INSERT INTO rpe_v5.rpe_cast_belief(belief_rev_id,world_id,branch_id,reality_id,actor_id,subject_kind,subject_id,
        claim_facet,state_seq,literary_turn_seq,stance,claim_md,confidence_bps,epistemic_mode)
      SELECT gen_random_uuid(),${c.worldId},${c.branchId},${c.realityId},${actorId},'item',custody->>'itemId',
        'custody',${c.headSeq},${c.literaryTurnSeq},'certain',custody->>'claim',10000,'firsthand' FROM journal
    )
    INSERT INTO rpe_v5.rpe_cast_sensory_inbox(sensory_id,world_id,branch_id,reality_id,actor_id,state_seq,literary_turn_seq,
      beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
    SELECT gen_random_uuid(),${c.worldId},${c.branchId},${c.realityId},${actorId},${c.headSeq},${c.literaryTurnSeq ?? c.headTurnSeq},
      ${q.beatIndex ?? 0},receipt_id,'clear',jsonb_build_object('kind',op_kind,'itemId',custody->>'itemId',
        'containerEntityId',custody#>>'{claim,lastContainerEntityId}','action',${action}::text)::text,'heard_waiting'
    FROM journal`;
  return rows.count;
}

export function transferPhysicalEntity(sql: Database, q: Transfer) {
  return mutate(sql, q, "physical.transfer", async (tx, c, receiptId) => {
    const state = await readState(tx, c, q.entityId);
    if (!state || state.presence === "away" || !["person","container","vehicle","item"].includes(state.kind)) {
      throw new Error("Not a physical entity");
    }
    const edge = q.physicalParent, prior = state.physicalParent;
    const physicalParent = edge?.mode === "at_place"
      ? { ...edge, pose: await arrivalPose(tx, c, state, edge.pose, q.portalId, q.actorEntityId) } : edge ?? undefined;
    const updated = { ...state, presence: "present" as const, physicalParent };
    await checkFootprint(tx, c, updated);
    if (state.kind === "person" && physicalParent?.mode === "at_place" &&
      (prior?.mode !== "at_place" || prior.pose.placeId !== physicalParent.pose.placeId)) {
      await discoverCustody(tx,c,q,receiptId,{ actorId:state.entityId,action:"enter",placeId:physicalParent.pose.placeId });
    }
    const before:Custody[]=[],after:Custody[]=[];
    if (state.kind==="item" && (edge?.mode!=="inside" || prior?.mode!=="inside" ||
        prior.parentEntityId!==edge.parentEntityId || prior.slot!==edge.slot)) {
      const from=prior?.mode==="inside" ? await priorHolder(tx,c,prior) : undefined;
      const to=edge?.mode==="inside" ? await priorHolder(tx,c,edge) : undefined;
      const turn=c.literaryTurnSeq ?? c.headTurnSeq;
      const [row]=await tx`select literary_turn_seq from (${effective(tx,c,false,state.entityId)}) e limit 1`;
      const known=Number(row?.literary_turn_seq ?? state.createdAtTurnSeq);
      for (const actorId of new Set([from,to,...q.witnessActorIds ?? []])) {
        if (!actorId) continue;
        const [old]=await tx`select claim_md::jsonb claim from (${custodyAt(tx,c,actorId,state.entityId)}) x limit 1`;
        const observed=q.actorEntityId===actorId || q.witnessActorIds?.includes(actorId);
        if (!old && observed) continue;
        let next:Custody|undefined;
        if (!observed && actorId===from && prior?.mode==="inside" && !old?.claim.unawarePlanted) {
          next={actorId,itemId:state.entityId,stance:"deceived",claim:old?.claim ?? {
            lastContainerEntityId:prior.parentEntityId,lastSlot:prior.slot ?? null,
            lastKnownTurnSeq:known,lastCheckedTurnSeq:known,takenAtTurnSeq:turn}};
        } else if (!observed && actorId===to && edge?.mode==="inside") {
          if (old && !old.claim.unawarePlanted && (old.claim.lastContainerEntityId!==edge.parentEntityId ||
              old.claim.lastSlot!==(edge.slot ?? null))) continue;
          if (!old || old.claim.unawarePlanted) next={actorId,itemId:state.entityId,stance:"deceived",claim:{
            unawarePlanted:true,plantedAtTurnSeq:turn,lastKnownTurnSeq:known,lastCheckedTurnSeq:known,
            lastContainerEntityId:edge.parentEntityId,lastSlot:edge.slot ?? null}};
        }
        if (!old && !next) continue;
        const previous:Custody=old ? {actorId,itemId:state.entityId,stance:"deceived",claim:old.claim} : {...next!,deleted:true};
        before.push(previous);
        after.push(next ?? {...previous,stance:"certain",deleted:true});
      }
    }
    return {before:{custodies:before},after:{revisions:[revision(c,updated)],custodies:after},
      targetPlaceId: edge?.mode === "at_place" ? edge.pose.placeId : undefined };
  });
}

type Inspection = Scope & { entityId: string; viewerLens?: "veil_down" | "veil_open";
  viewerActorId?: string; cursor?: string; limit?: number };

type Interaction = WriteRequest & { entityId:string; viewerActorId:string; action:DiscoveryAction };

export function inspectBelongings(sql: Database, q: Interaction): ReturnType<typeof interactWithBelongings>;
export function inspectBelongings(sql: Database, q: Inspection): ReturnType<typeof inspect>;
export function inspectBelongings(sql: Database, q: Inspection | Interaction) {
  if ("action" in q) {
    if ("asOfStateSeq" in q || "asOfTurnSeq" in q) throw new RangeError("Invalid historical interaction");
    return interactWithBelongings(sql,q);
  }
  return "savepoint" in sql ? inspect(sql, q) : sql.begin("isolation level repeatable read read only", tx => inspect(tx, q));
}
export function inspectConservation(sql: Database, q: Inspection) {
  return inspectBelongings(sql,q);
}

// Project the last observed revision before computing the tree. Otherwise a
// changed breadcrumb, mass, or list cursor would give away a theft.
export function belongings(sql: Database,c: Cut,q: Pick<Inspection,"entityId" | "viewerLens" | "viewerActorId">) {
  const truth = effective(sql,c);
  if (!q.viewerLens) return sql`SELECT entity_id,canonical_name,state_json,physical_parent,parent_entity_id,
    place_id,deleted,literary_turn_seq,NULL::jsonb AS discrepancy FROM (${truth}) e`;
  if (q.viewerLens === "veil_down" && !q.viewerActorId) throw new Error("A viewer is required for perceived inventory");
  const down = q.viewerLens === "veil_down";
  return sql`WITH objective AS NOT MATERIALIZED (${truth}), missing AS (
    SELECT DISTINCT ON (b.subject_id) b.subject_id,b.actor_id,b.state_seq,b.claim_md::jsonb AS claim
    FROM (${custodyAt(sql,c,q.viewerActorId)}) b LEFT JOIN objective o ON o.entity_id=b.subject_id
    WHERE b.claim_md::jsonb @> '{"unawarePlanted":true}' OR o.deleted OR o.parent_entity_id IS DISTINCT FROM b.claim_md::jsonb->>'lastContainerEntityId'
      OR o.physical_parent->>'slot' IS DISTINCT FROM b.claim_md::jsonb->>'lastSlot'
    ORDER BY b.subject_id,b.state_seq DESC,b.actor_id
  ) SELECT e.entity_id,e.canonical_name,e.state_json,e.physical_parent,e.parent_entity_id,e.place_id,e.deleted,e.literary_turn_seq,
      ${down ? sql`NULL::jsonb` : sql`CASE WHEN m.actor_id IS NOT NULL THEN jsonb_build_object(
        'takenAtTurnSeq',m.claim->'takenAtTurnSeq','plantedAtTurnSeq',m.claim->'plantedAtTurnSeq',
        'unawarePlanted',m.claim->'unawarePlanted','unawareActorId',m.actor_id) END`} AS discrepancy
    FROM objective e LEFT JOIN missing m ON m.subject_id=e.entity_id
    ${down ? sql`WHERE m.subject_id IS NULL UNION ALL
      SELECT r.entity_id,r.canonical_name,r.state_json,r.physical_parent,m.claim->>'lastContainerEntityId',NULL,false,
        (m.claim->>'lastKnownTurnSeq')::bigint,NULL::jsonb FROM missing m JOIN LATERAL (
          SELECT v.* FROM (${lineage(sql,c)}) l JOIN rpe_v5.rpe_entity_rev v USING(branch_id)
          WHERE v.world_id=${c.worldId} AND v.reality_id=${c.realityId} AND v.entity_id=m.subject_id
            AND v.state_seq<=l.max_seq AND v.state_seq<m.state_seq AND NOT v.deleted
            AND v.physical_parent->>'parentEntityId'=m.claim->>'lastContainerEntityId'
          ORDER BY l.ord DESC,v.state_seq DESC LIMIT 1
        ) r ON true where not (m.claim @> '{"unawarePlanted":true}')` : sql``}`;
}

// Resolve the requested root on the viewer’s perceived tree. An ownership
// edge may grant access to an uncarried chest, never to another actor's pack.
export async function mayInspectBelongings(sql: Database, c: Cut, actorId: string, entityId: string, clockMs: number) {
  if (entityId === actorId) return true;
  const [row] = await sql`WITH RECURSIVE e AS NOT MATERIALIZED (${belongings(sql,c,{ entityId,viewerLens:"veil_down",viewerActorId:actorId })}),
    ancestors AS (${ancestors(sql,[entityId],33)})
    SELECT a.entity_id,e.state_json->>'kind' AS kind,a.path FROM ancestors a JOIN e USING(entity_id)
    WHERE a.parent_entity_id IS NULL LIMIT 1`;
  if (!row || row.kind === "person") return row?.entity_id === actorId;
  const [edge] = await sql`WITH l AS (${lineage(sql,c)}), latest AS (
      SELECT DISTINCT ON (r.relation_id) r.* FROM rpe_v5.rpe_relation_rev r JOIN l USING(branch_id)
      WHERE r.world_id=${c.worldId} AND r.reality_id=${c.realityId} AND r.state_seq<=l.max_seq
        AND r.relation_id IN (SELECT v.relation_id FROM rpe_v5.rpe_relation_rev v JOIN l s USING(branch_id)
          WHERE v.world_id=${c.worldId} AND v.reality_id=${c.realityId} AND v.state_seq<=s.max_seq
            AND v.from_entity_id=${actorId} AND v.to_entity_id=ANY(${row.path}::text[]))
      ORDER BY r.relation_id,l.ord DESC,r.state_seq DESC)
    SELECT 1 FROM latest WHERE NOT deleted AND from_entity_id=${actorId} AND to_entity_id=ANY(${row.path}::text[])
      AND relation_type IN ('legal_owner','presumed_owner','held_in_trust_for','granted_use','leased_to')
      AND valid_from_clock_ms<=${clockMs} AND (valid_until_clock_ms IS NULL OR valid_until_clock_ms>${clockMs}) LIMIT 1`;
  return !!edge;
}

function perceived(row: Row) {
  return { lastCheckedTurnSeq:Number(row.literary_turn_seq ?? row.created_at_turn_seq ?? 0),
    ...(row.discrepancy && {perceivedDiscrepancy:row.discrepancy as { takenAtTurnSeq?:number; plantedAtTurnSeq?:number; unawarePlanted?:boolean; unawareActorId:string }}) };
}

async function inspect(sql: TransactionSql, q: Inspection) {
  const c = await readCut(sql, q);
  // The last parent is the next key. Bound the recursion before computing
  // rollups, and keep the same cut through the final place and legal edges.
  const size = 200, rows: Row[] = [];
  let next: string | null = q.entityId;
  do {
    const page: Row[] = await sql`WITH RECURSIVE e AS NOT MATERIALIZED (${belongings(sql, c, q)}), ancestors AS (${ancestors(sql, [next], size)}),
      containers AS (SELECT entity_id AS root FROM ancestors), ${loads(sql)}
      SELECT a.entity_id,a.parent_entity_id,e.canonical_name,e.physical_parent,e.state_json->'capacity' AS capacity,
        e.literary_turn_seq,e.state_json->>'createdAtTurnSeq' AS created_at_turn_seq,e.discrepancy,
        coalesce(t.item_count,0) as item_count,coalesce(t.mass,0) AS mass,coalesce(t.volume,0) AS volume,p.canonical_name AS place_name,a.place_id
        FROM ancestors a JOIN e USING(entity_id) LEFT JOIN totals t ON t.root=a.entity_id
        LEFT JOIN e p ON p.entity_id=a.place_id AND a.parent_entity_id IS NULL ORDER BY cardinality(a.path) LIMIT ${size}`;
    if (!page.length) throw new Error("Entity not found");
    rows.push(...page);
    next = page.at(-1)!.parent_entity_id;
  } while (next !== null);
  const last = rows.at(-1)!;
  const breadcrumb = rows.slice(1).map(x => ({ entityId: x.entity_id as string, name: x.canonical_name as string }));
  if (last.place_id) breadcrumb.push({ entityId: last.place_id, name: last.place_name });
  const rollups = rows.map(x => ({ entityId: String(x.entity_id), massKg: Number(x.mass),
    volumeL: Number(x.volume), itemCount:Number(x.item_count), capacity: x.capacity ?? undefined }));
  const legalRelations = await relationsAt(sql, c, { rootEntityIds: [q.entityId],
    publicOnly:q.viewerLens === "veil_down",
    types: ["legal_owner", "presumed_owner", "held_in_trust_for", "leased_to", "granted_use", "home_place", "borrowed_from"] });
  const limit = pageSize(q.limit);
  const contents = await sql`SELECT entity_id,canonical_name,physical_parent,literary_turn_seq,discrepancy,
      state_json->>'createdAtTurnSeq' AS created_at_turn_seq FROM (${belongings(sql,c,q)}) e
    WHERE parent_entity_id=${q.entityId} AND NOT deleted AND entity_id>${q.cursor ?? ""}
    ORDER BY entity_id LIMIT ${limit+1}`;
  const items = contents.slice(0,limit).map(r => ({ entityId:String(r.entity_id), canonicalName:String(r.canonical_name),
    physicalParent:r.physical_parent as PhysicalParentEdge, ...perceived(r) }));
  return { ...perceived(rows[0]), items, nextCursor:contents.length > limit ? items.at(-1)!.entityId : null,
    asOfStateSeq:c.seq, asOfTurnSeq:c.asOfTurnSeq, realityId:c.realityId, breadcrumb, rollups, legalRelations, physicalParent: rows[0].physical_parent as PhysicalParentEdge | null,
    pose: (last.physical_parent as Extract<PhysicalParentEdge, { mode: "at_place" }> | null)?.pose };
}

// GET is always passive. Only an explicit in-world interaction may reveal
// the absence. Return the action receipt without exposing the item's new home.
async function interactWithBelongings(sql: Database, q: Interaction) {
  let discoveries = 0;
  const result = await mutate(sql,q,"belongings."+q.action,async (tx,c,receiptId) => {
    if (!["reach","draw","use","inspect"].includes(q.action) || !q.entityId ||
        (await readState(tx,c,q.viewerActorId))?.kind !== "person") throw new Error("Invalid discovery");
    discoveries = await discoverCustody(tx,c,q,receiptId,{ actorId:q.viewerActorId,action:q.action,targetId:q.entityId });
    if (!discoveries && !await readState(tx,c,q.entityId)) throw new Error("Entity not found");
    return { after:{},targetEntityIds:[q.viewerActorId,q.entityId] };
  });
  return { ...result,discoveries };
}

export function discoverMissingItem(sql: Database, q: WriteRequest & {
  actorId: string; action?: "reach" | "draw" | "use" | "inspect";
} & ({ itemId: string } | { entityId: string } | { containerEntityId: string })) {
  return mutate(sql,q,"surprise_missing",async (tx,c,receiptId) => {
    if (!q.actorId || q.action && !["reach","draw","use","inspect"].includes(q.action)) throw new Error("Invalid discovery");
    const item = "itemId" in q ? q.itemId : "entityId" in q ? q.entityId : undefined;
    const container = "containerEntityId" in q ? q.containerEntityId : undefined;
    const [belief] = await tx`SELECT b.subject_id,b.claim_md FROM (${custodyAt(tx,c,q.actorId,item)}) b
      LEFT JOIN (${effective(tx,c,false,item)}) o ON o.entity_id=b.subject_id AND NOT o.deleted
      WHERE not (b.claim_md::jsonb @> '{"unawarePlanted":true}') and ${container ? tx`b.claim_md::jsonb->>'lastContainerEntityId'=${container}` : tx`true`}
        AND (o.parent_entity_id IS DISTINCT FROM b.claim_md::jsonb->>'lastContainerEntityId'
          OR o.physical_parent->>'slot' IS DISTINCT FROM b.claim_md::jsonb->>'lastSlot')
      ORDER BY b.subject_id LIMIT 1`;
    if (!belief) throw new Error("No unobserved missing item");
    const itemId = String(belief.subject_id), claim = JSON.parse(belief.claim_md) as Custody["claim"];
    const prior: Custody = { actorId:q.actorId,itemId,claim,stance:"deceived" };
    await tx`INSERT INTO rpe_v5.rpe_cast_sensory_inbox(sensory_id,world_id,branch_id,reality_id,actor_id,
        state_seq,literary_turn_seq,beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
      VALUES(gen_random_uuid(),${c.worldId},${c.branchId},${c.realityId},${q.actorId},${c.headSeq},${c.literaryTurnSeq ?? c.headTurnSeq},
        ${q.beatIndex ?? 0},${receiptId},'clear',${q.wordedSummary ?? JSON.stringify({kind:"surprise_missing",itemId,
          containerEntityId:claim.lastContainerEntityId,action:q.action})},'heard_waiting')`;
    return { before:{custody:prior}, after:{custody:{ ...prior,stance:"certain",claim:{ ...claim,missing:true } }},
      targetEntityIds:[q.actorId,itemId,claim.lastContainerEntityId] };
  });
}
