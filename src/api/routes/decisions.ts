// API §§3, 12.1. The owner inbox and its live count share a branch and reality cut.
import { lineage, transition } from "../../minds/tiers/access";
import { blueprintRows } from "../../kernel/cow/projections";
import { effective, type Database, type Cut } from "../../kernel/cow/read";

// Look up the winning CoW row before filtering. A reviewed deviation stays
// landed otherwise for the DAG and forensics, but leaves the open inbox.
export function reviewable(sql:Database,cut:Cut,id?:string) {
  return sql`select p.* from (select distinct on (p.promise_id) p.*
    from lineage l join rpe_v5.rpe_promise_ledger p on p.world_id=l.wid and p.branch_id=l.bid and p.state_seq<=l.cap
    ${id ? sql`where p.promise_id=${id}` : sql``} order by p.promise_id,l.hop desc,p.state_seq desc) p
    where not p.deleted and p.status='landed_otherwise' and p.reality_id=${cut.realityId}
      and p.landed_otherwise_jsonb->>'review' is distinct from 'reviewed'
      and exists(select from (select t.active_take_id,t.path_epoch from lineage l join rpe_v5.rpe_chronicle_turn t
        on t.world_id=l.wid and t.branch_id=l.bid and t.committed_state_seq<=l.cap
        where t.turn_seq=p.literary_turn_seq order by l.hop desc limit 1) t
        where t.active_take_id=p.take_id and t.path_epoch=p.path_epoch)`;
}

export function motionProviders(sql:Database,cut:Cut) {
  return sql`select blueprint_id from (${blueprintRows(sql,cut,"mount")}) m
    where enabled and granularity<>'off' and bundle_jsonb->'tables' @> '[{"tableId":"motions"}]'::jsonb
      and bundle_jsonb->'verbs' @> '[{"name":"castVote"}]'::jsonb`;
}

export function pendingDecisions(sql:Database,cut:Cut) {
  const c={w:cut.worldId,b:cut.branchId},h={cut,at:cut.seq,r:cut.realityId};
  return sql`with ${lineage(sql,{worldId:c.w,branchId:c.b,asOfStateSeq:h.at,realityId:h.r})}
    select 'unconfirmed_mention' as kind,entity_id as id,canonical_name as title,jsonb_build_object('entityKind',kind) detail
    from (${effective(sql,h.cut)}) e where not deleted and standing='provisional'
    union all
    select 'wiki_proposal',proposal_id::text,coalesce(after_slice#>>'{article,title}',after_slice#>>'{entity,canonical_name}','Canon proposal'),
      jsonb_build_object('expectedCanonRev',expected_canon_rev)
    from rpe_v5.rpe_canon_proposal where world_id=${c.w} and branch_id=${c.b} and state_seq<=${h.at}
      and status='pending' and after_slice->>'realityId'=${h.r}
    union all
    select 'collective_motion',record_id,data_jsonb->>'title',jsonb_build_object('voters',(
      select jsonb_agg(jsonb_build_object('actorEntityId',v->>'actorEntityId','label',v->>'label'))
      from jsonb_array_elements(data_jsonb->'electorate') v where data_jsonb->'needsDecisionActorIds' ? (v->>'actorEntityId')))
    from (${blueprintRows(sql,h.cut,"record",{componentId:"motions"})}) m
      where blueprint_id in (${motionProviders(sql,cut)}) and status_key='open' and jsonb_array_length(data_jsonb->'needsDecisionActorIds')>0
    union all
    select 'cast_growth',p.proposal_id::text,p.proposed_text,jsonb_build_object('actorId',p.actor_id,'field',p.target_pillar)
    from lineage l join rpe_v5.rpe_growth_proposal p on p.world_id=l.wid and p.branch_id=l.bid and p.state_seq<=l.cap
    ${transition(sql,"growth",sql`p.proposal_id`,sql`p.actor_id`)}
    where coalesce(revision.state->>'status',p.status)='pending'
    union all
    select 'landed_otherwise',promise_id,public_title,jsonb_build_object('turnSeq',literary_turn_seq,
      'takeId',take_id,'stateSeq',state_seq,'landedOtherwise',landed_otherwise_jsonb)
    from (${reviewable(sql,cut)}) deviations
    union all
    select 'external_request',request_id::text,action_name,jsonb_build_object(
      'requestId',request_id,'sourceProtocol',source_protocol,'toolName',action_name,'status',status,
      'scopeSummary',coalesce(presentation->>'scopeSummary',presentation->>'wordedPreview',
        args_preview->>'scopeSummary',args_preview->>'wordedPreview',source_label))
    from rpe_v5.rpe_pending_external_request where world_id=${c.w} and branch_id=${c.b} and status='pending'
      and coalesce(args_preview->>'realityId',presentation->>'realityId',${h.r})=${h.r}`;
}
