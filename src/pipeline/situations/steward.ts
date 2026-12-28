// CORE §17.2, API §15.1. Both admission and the visible Chronicle page use
// the same frozen lineage. A settlement can finish after a younger turn.
import type { Fragment } from "postgres";
import { RPE_TABLE_LIFECYCLE_REGISTRY } from "../../kernel/ddl/registry";
import { lineage } from "../../minds/tiers/access";
import { problem, visibleTurn, type DB, type TurnRef } from "../phase-a/store";

export interface StewardEdits {
  hasPostTurnStewardEdits:boolean;
  postTurnStewardEditCount:number;
}

// One descending seek per source and slice. Count the suffix once per
// distinct boundary, even when the page contains a hundred older turns.
export function stewardWindows(sql:DB,targets:Fragment) {
  const latest=(table:string,column:Fragment,turn:string)=>sql`(
    select ${column} from ${sql.identifier("rpe_v5",table)} x
    where x.world_id=l.wid and x.branch_id=l.bid and x.${sql(turn)}>=t.turn_seq
      and ${column}<=l.cap order by ${column} desc limit 1)`;
  const tables=new Set(["rpe_kernel_receipt","rpe_guidance_artifact","rpe_workspace_artifact",
    "rpe_blueprint_record_rev","rpe_wiki_article","rpe_entity_rev","rpe_cast_seat_config",
    "rpe_cast_belief","rpe_cast_private_desk","rpe_diegetic_artifact","rpe_relation_rev","rpe_cast_episode",
    "rpe_growth_proposal","rpe_blueprint_mount","rpe_branch_staged_adjustment"]);
  const revision=(name:string,literary?:string)=>sql`
      select x.state_seq,${literary ? sql`coalesce(x.${sql(literary)},0)` : sql`0`} literary from lineage l join ${sql.identifier("rpe_v5",name)} x
        on x.world_id=l.wid and x.branch_id=l.bid and x.state_seq>(select min(stop) from ends) and x.state_seq<=l.cap
      ${name==="rpe_kernel_receipt" ? sql`where x.superseded_by_receipt_id is null
        and x.op_kind not in ('turn.delete','turn.restore','turn.afresh')` : sql``}`;
  const revisions=RPE_TABLE_LIFECYCLE_REGISTRY.filter(t=>tables.has(t.tableName))
    .map(t=>sql`${revision(t.tableName,t.turnSeqCol)}`);
  return sql`with ends as materialized (
    select t.turn_seq,max(greatest(
      ${latest("rpe_chronicle_turn",sql`x.committed_state_seq`,"turn_seq")},
      ${latest("rpe_chronicle_take",sql`x.post_turn_state_seq`,"turn_seq")},
      ${latest("rpe_chronicle_take",sql`(x.provenance->>'settledStateSeq')::bigint`,"turn_seq")},
      ${latest("rpe_kernel_receipt",sql`x.state_seq`,"literary_turn_seq")}
    )) stop from (${targets}) t cross join lineage l group by t.turn_seq
  ), edits as materialized (
    select state_seq,min(literary) literary from (
      ${revisions.reduce((a,b)=>sql`${a} union all ${b}`)}
    ) commits group by state_seq
  ) select turn_seq,stop,(select count(*)::int from edits where state_seq>stop and literary<turn_seq) edits from ends`;
}

export async function turnWindow(sql:DB,ref:TurnRef) {
  const [row]=await sql`with ${lineage(sql,ref)}, first_turn as materialized (
    select p.* from lineage l cross join lateral (
      select c.turn_seq,c.branch_id,c.active_take_id,c.prior_committed_state_seq,c.committed_state_seq
      from rpe_v5.rpe_chronicle_turn c where ${visibleTurn(sql)} and c.turn_seq>=${ref.turnSeq}
      order by c.turn_seq limit 1
    ) p order by p.turn_seq,l.hop desc limit 1
  ) select t.*,a.pre_turn_state_seq,a.post_turn_state_seq,s.stop,s.edits
    from first_turn t join rpe_v5.rpe_chronicle_take a on a.world_id=${ref.worldId}
      and a.branch_id=t.branch_id and a.turn_seq=t.turn_seq and a.take_id=t.active_take_id
    cross join (${stewardWindows(sql,sql`select ${ref.turnSeq}::bigint turn_seq`)}) s limit 1`;
  if (!row) throw problem("not_found",404);
  const turnStartSeq=Number(row.post_turn_state_seq)>0 || Number(row.pre_turn_state_seq)>0
    ? Number(row.pre_turn_state_seq) : Number(row.prior_committed_state_seq ?? Number(row.committed_state_seq)-1);
  return {turnStartSeq,turnEndStateSeq:Number(row.stop),firstTurnSeq:Number(row.turn_seq),
    firstBranchId:String(row.branch_id),firstTakeId:String(row.active_take_id),
    hasPostTurnStewardEdits:row.edits>0,postTurnStewardEditCount:Number(row.edits)};
}
export type TurnWindow=Awaited<ReturnType<typeof turnWindow>>;
