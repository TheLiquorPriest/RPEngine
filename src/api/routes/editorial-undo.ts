// API §§12.2, 13.3. Kernel Undo restores typed entity, graph and Blueprint
// deltas. Rebuild the editorial projections on the very same undo cut.
import type { TransactionSql } from "postgres";
import { undoWikiSettings } from "./wiki-settings";
import { undoPromise } from "./promises";
import { undoLivedTime } from "../../kernel/realities";
import { readCut } from "../../kernel/cow/read";
import { undoArtifacts, undoMind, undoRevealWitnesses } from "../../minds/undo";
import { writeArticle } from "../../wiki/compiler/articles";
import { lineage, receipt, requireOwner } from "../../wiki/search/scope";
import { collectionView } from "../../wiki/modules";
import { restoreSupplement } from "../system/files";
import { scope } from "../server/template";
import { conflict, head, ref, type Context } from "../server/wire";

export async function undoEditorial(tx:TransactionSql,c:Context,receiptId:string,undoId:string) {
  const [parent]=await tx`select state_seq,op_kind,before_slice,after_slice,reality_id from rpe_v5.rpe_kernel_receipt
    where world_id=${c.w} and branch_id=${c.b} and receipt_id=${receiptId}
    and op_kind in ('wiki.settings','promise.edit','reality.clock','cast.merge','artifacts.upsert_artifact','artifacts.reveal_artifact','wiki.batch_triage','mcp.change') limit 1`;
  if (!parent) return;
  const h=await head(c,{realityId:parent.reality_id},tx),cut=await readCut(tx,{...ref(c),realityId:h.r});
  const s=scope(c,h),at={seq:h.n,now:Date.now(),take:undoId,clock:h.clock,sovereignty:cut.sovereigntyProfile};
  if (parent.op_kind==="wiki.settings") return undoWikiSettings(tx,c,parent.before_slice.wikiSettings,parent.after_slice.wikiSettings);
  if (parent.op_kind==="promise.edit") return undoPromise(tx,cut,parent.before_slice.promise,Number(parent.state_seq));
  if (parent.op_kind==="reality.clock") return undoLivedTime(tx,cut,Number(parent.state_seq),parent.after_slice.livedDeltaMs);
  if (parent.before_slice.artifacts) await undoArtifacts(tx,cut,Number(parent.state_seq),parent.before_slice.artifacts);
  if (parent.op_kind==="artifacts.reveal_artifact") await undoRevealWitnesses(tx,cut,Number(parent.state_seq),receiptId);
  const start=parent.before_slice.startSeq ?? parent.state_seq;
  if (parent.before_slice.activePov) {
    const changed=await tx`update rpe_v5.rpe_branch set active_pov_entity_id=${parent.before_slice.activePov}
      where world_id=${c.w} and branch_id=${c.b} and active_pov_entity_id=${parent.after_slice.activePov} returning branch_id`;
    if (!changed.length) conflict();
  }
  const inverse=parent.before_slice.undo;
  if (inverse?.path==="/guidance/artifacts/content")
    return restoreSupplement(tx,c,inverse.method,inverse.body,h.n,parent.before_slice.name);
  let cursor:string|undefined,canon=false;
  for (;;) {
    const rows:import("postgres").Row[]=await tx`select r.receipt_id,r.state_seq,r.op_kind,r.before_slice,r.after_slice,
      exists(select from rpe_v5.rpe_kernel_receipt later where later.world_id=r.world_id and later.branch_id=r.branch_id
        and later.state_seq>${parent.state_seq} and later.state_seq<${h.n} and later.op_kind=r.op_kind
        and later.superseded_by_receipt_id is null
        and case r.op_kind when 'wiki.article' then later.after_slice->>'slug'=r.after_slice->>'slug'
          when 'wiki.collection' then later.after_slice#>>'{record,collection_id}'=r.after_slice#>>'{record,collection_id}'
          else later.target_entity_ids && r.target_entity_ids end) changed
      from rpe_v5.rpe_kernel_receipt r where r.world_id=${c.w} and r.branch_id=${c.b}
      and r.state_seq between ${start} and ${parent.state_seq} and r.reality_id=${h.r}
      and r.op_kind in ('mind.seat','mind.belief','mind.memory','mind.desk','mind.growth','mind.objection',
        'wiki.article','wiki.collection') ${cursor?tx`and r.receipt_id>${cursor}`:tx``}
      order by r.receipt_id limit 32`;
    for (const row of rows) {
      if (row.changed) conflict();
      cursor=row.receipt_id;
      if (row.op_kind==="wiki.article") {
        const doc=row.before_slice ?? row.after_slice;
        await writeArticle(tx,s,at,doc,!row.before_slice,false,"undo");
        canon ||= doc.layer===1;
      } else if (row.op_kind==="wiki.collection") {
        const current=row.after_slice.record;
        const [old]=await tx`with ${lineage(tx,s,requireOwner(s),Number(row.state_seq)-1)}
          select * from (${collectionView(tx,s)}) b where collection_id=${current.collection_id} limit 1`;
        const value=old ?? current;
        const [restored]=await tx`insert into rpe_v5.rpe_wiki_collection
          (world_id,branch_id,state_seq,collection_id,title,enabled,activation_rule,updated_at,deleted)
          values(${c.w},${c.b},${h.n},${value.collection_id},${value.title},${value.enabled},
            ${JSON.stringify(value.activation_rule)}::text::jsonb,${at.now},${!old}) returning *`;
        await receipt(tx,s,at,"wiki.collection",{record:current},{record:restored});
      } else await undoMind(tx,cut,row);
    }
    if (rows.length<32) break;
  }
  if (canon && c.b===c.w+":main")
    await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now} where world_id=${c.w}`;
}
