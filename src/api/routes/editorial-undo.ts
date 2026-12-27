// API §§12.2, 13.3. Kernel Undo restores typed entity, graph and Blueprint
// deltas. Rebuild the editorial projections on the very same undo cut.
import type { TransactionSql } from "postgres";
import { undoWikiSettings } from "./wiki-settings";
import { undoPromise } from "./promises";
import { undoLivedTime } from "../../kernel/realities";
import { reverseWitnessChanges, undoArtifacts, undoMind, undoRevealWitnesses } from "../../minds/undo";
import { writeArticle } from "../../wiki/compiler/articles";
import { lineage, receipt, requireOwner } from "../../wiki/search/scope";
import { collectionView } from "../../wiki/modules";
import { restoreSupplement } from "../system/files";
import { scope } from "../server/template";
import { conflict, head, type Context } from "../server/wire";

export async function undoEditorial(tx:TransactionSql,c:Context,receiptId:string,undoId:string,group?:string) {
  const [parent]=await tx`select state_seq,op_kind,before_slice,after_slice,reality_id from rpe_v5.rpe_kernel_receipt
    where world_id=${c.w} and branch_id=${c.b} and receipt_id=${receiptId}
    and op_kind in ('wiki.settings','promise.edit','reality.clock','cast.merge','artifacts.upsert_artifact','artifacts.reveal_artifact','wiki.batch_triage','mcp.change','undo') limit 1`;
  if (!parent) return;
  // Kernel Undo exchanges the two slices. Use their images in either
  // direction and reverse only the child receipts written by this parent.
  const {before_slice:before,after_slice:after}=parent;
  const clock=before.livedDeltaMs!=null || after.livedDeltaMs!=null;
  if (parent.op_kind==="undo" && !clock && !before.wikiSettings && !before.promise &&
      !before.artifacts && !before.slugs && !before.name) return;
  const h=await head(c,{realityId:parent.reality_id},tx),{cut}=h;
  const s=scope(c,h),at={seq:h.n,now:Date.now(),take:undoId,clock:h.clock,sovereignty:cut.sovereigntyProfile};
  if (before.wikiSettings) return undoWikiSettings(tx,c,before.wikiSettings,after.wikiSettings);
  if (before.promise) return undoPromise(tx,cut,before.promise,Number(parent.state_seq),group);
  if (clock) return undoLivedTime(tx,cut,Number(parent.state_seq),group);
  if (parent.op_kind==="artifacts.reveal_artifact") await undoRevealWitnesses(tx,cut,Number(parent.state_seq),receiptId);
  if (before.artifacts) await undoArtifacts(tx,cut,Number(parent.state_seq),before.artifacts,group);
  if (parent.op_kind.startsWith("artifacts.")) return;
  const start=parent.op_kind==="undo" ? parent.state_seq : before.startSeq ?? parent.state_seq;
  if (before.activePov) {
    const changed=await tx`update rpe_v5.rpe_branch set active_pov_entity_id=${before.activePov}
      where world_id=${c.w} and branch_id=${c.b} and active_pov_entity_id=${after.activePov} returning branch_id`;
    if (!changed.length) conflict();
  }
  const inverse=before.undo;
  if (inverse?.path==="/guidance/artifacts/content")
    return restoreSupplement(tx,c,inverse.method,inverse.body,h.n,before.name);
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
    if (rows.some(r=>r.changed)) conflict();
    cursor=rows.at(-1)?.receipt_id;
    // A merge has entity revisions and its own Mind changes. A standalone
    // artifact edit can have only the witness changes of a reveal.
    if (parent.op_kind==="undo" && before.artifacts && !before.revisions)
      await reverseWitnessChanges(tx,cut,rows);
    else for (const row of rows) {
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
      } else await undoMind(tx,cut,row,group);
    }
    if (rows.length<32) break;
  }
  if (canon && c.b===c.w+":main")
    await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now} where world_id=${c.w}`;
}
