// CORE §15.6.4 and API §13.3. Every projection shares the same locked cut.
// Preview executes the identical change inside a discarded savepoint.
import type { TransactionSql } from "postgres";
import { atomic, effective, readState, realityAt, type Cut, type Database, type EntityState } from "../kernel/cow/read";
import { mutate, revision, type WriteRequest } from "../kernel/cow/write";
import { blueprintRows, captureBlueprintDeltas, checkBlueprintUniqueKeys, type BlueprintDelta, type Delta } from "../kernel/cow/projections";
import { relationsAt } from "../kernel/entities/relations";
import type { KernelRelation, EraAlias } from "../kernel/types";
import { readBlueprintMounts } from "../blueprints";
import { lookupPath } from "../blueprints/forge/validate";
import { recordConflict, recordDelta, recordEditKey, RecordSession, recordValidator, retainLiveRefs } from "../blueprints/sdk/records";
import { lineage, requireOwner, type WikiScope, type Stamp } from "../wiki/search/scope";
import { revisions, writeArticle, type StoredArticle } from "../wiki/compiler/articles";
import { redirectArtifacts } from "../kernel/artifacts";
import { isHumanActor, mergeMemory } from "./merge-memory";

type Track=(value:unknown)=>void;
const singular=["entityId","ownerEntityId","holderEntityId","presumedHolderEntityId","heldInTrustForEntityId",
  "collectiveEntityId","actorEntityId","subjectEntityId","targetEntityId","fromEntityId","senderEntityId"];
const plural=["recipientEntityIds","visibleToEntityIds","signatoryEntityIds","memberEntityIds",
  "partyEntityIds","signedPartyEntityIds","collaboratorEntityIds","heardByEntityIds","knownByEntityIds",
  "witnessedByEntityIds","observerEntityIds","participantEntityIds","subjectEntityIds","scopeEntityIds","paydayEntityIds"];
function redirect(id:string,source:string,target:string) {
  return id===source?target:id;
}
function replaceIds(ids:readonly string[],source:string,target:string) {
  return [...new Set(ids.map(id=>redirect(id,source,target)))];
}

async function records(tx:TransactionSql,c:Cut,source:string,target:string,track:Track) {
  const mounts=await readBlueprintMounts(tx,{worldId:c.worldId,branchId:c.branchId,asOfStateSeq:c.seq});
  const tags=new Map(["trust_beneficiary:","interest:"].map(prefix=>[prefix+source,prefix+target]));
  function redirectList(record:Record<string,unknown>,field:string) {
    const ids=record[field];
    if (Array.isArray(ids) && ids.includes(source)) record[field]=replaceIds(ids,source,target);
  }
  // A custom reference path belongs only to the table that declared it.
  const bindings=mounts.flatMap(m=>(m.bundle?.tables ?? []).map(table=>{
    const fields=[table.indexMap?.ownerEntityId,table.indexMap?.targetEntityId,
      ...(table.refs ?? []).filter(r=>r.targetKind==="entity").map(r=>r.field)];
    const paths=[...new Set(fields.filter((field):field is string=>!!field))];
    return {blueprintId:m.blueprintId,table,paths,tableValidator:recordValidator(table)};
  }));
  const tables=new Map(bindings.map(b=>[JSON.stringify([b.blueprintId,b.table.tableId]),b] as const));
  const declarations=bindings.map(({blueprintId,table,paths})=>({bp:blueprintId,tbl:table.tableId,paths}));
  const redirects:BlueprintDelta<"record">[]=[];
  let last=["","",""];
  for (;;) {
    const rows=await tx`select blueprint_id,table_id,record_id,data_jsonb from (${blueprintRows(tx,c,"record")}) r
      join jsonb_to_recordset(${tx.json(declarations)}) t(bp text,tbl text,paths text[])
        on t.bp=r.blueprint_id and t.tbl=r.table_id
      where (r.owner_entity_id=${source} or r.target_entity_id=${source}
        or exists(select from unnest(t.paths) f(path) where data_jsonb #>> string_to_array(f.path,'.')=${source})
        or exists(select from unnest(${singular}::text[]) k where data_jsonb->>k=${source})
        or exists(select from unnest(${plural}::text[]) k where (data_jsonb->k) ? ${source})
        or data_jsonb->'tags' ?| ${[...tags.keys()]}::text[]
        or data_jsonb#>>'{geometry,entityId}'=${source}
        or data_jsonb#>'{geometry,visibleToEntityIds}' ? ${source}
        or data_jsonb#>'{geometry,lastKnownBy}' ? ${source}
        or data_jsonb#>'{initialSighting,visibleToEntityIds}' ? ${source}
        or data_jsonb->'authorityGrants' @> ${tx.json([{scopeEntityIds:[source]}])}
        or data_jsonb->'accessGrants' @> jsonb_build_array(jsonb_build_object('entityId',${source}::text))
        or data_jsonb->'accessGrants' @> jsonb_build_array(jsonb_build_object('actorEntityId',${source}::text)))
      and (blueprint_id,table_id,record_id)>(${last[0]},${last[1]},${last[2]})
      order by blueprint_id,table_id,record_id limit 100`;
    const partial:BlueprintDelta<"record">[]=[];
    for (const row of rows) {
      const {blueprint_id:blueprintId,table_id:tableId,record_id:recordId}=row;
      last=[blueprintId,tableId,recordId];
      const {table,paths,tableValidator}=tables.get(JSON.stringify([blueprintId,tableId]))!;
      track(row);
      const strict=tableValidator(row.data_jsonb);
      const data=structuredClone(row.data_jsonb);
      for (const field of [...singular,...paths]) {
        const keys=field.split("."),key=keys.pop()!;
        const parent=lookupPath(data,keys.join("."));
        if (parent && typeof parent==="object" && Object.hasOwn(parent,key) && Reflect.get(parent,key)===source)
          Reflect.set(parent,key,target);
      }
      for (const field of plural) redirectList(data,field);
      if (Array.isArray(data.tags) && data.tags.some((tag:string)=>tags.has(tag)))
        data.tags=[...new Set(data.tags.map((tag:string)=>tags.get(tag) ?? tag))];
      const geometry=data.geometry;
      if (geometry) {
        if (geometry.entityId===source) geometry.entityId=target;
        redirectList(geometry,"visibleToEntityIds");
        redirectList(geometry,"lastKnownBy");
        // An overlay can also store a separate last sighting per viewer.
        const known=geometry.lastKnownBy;
        if (known && typeof known==="object" && !Array.isArray(known) && Object.hasOwn(known,source)) {
          if (!Object.hasOwn(known,target)) geometry.lastKnownBy={...known,[target]:known[source]};
          delete geometry.lastKnownBy[source];
        }
      }
      if (data.initialSighting) redirectList(data.initialSighting,"visibleToEntityIds");
      if (Array.isArray(data.authorityGrants)) for (const grant of data.authorityGrants)
        if (grant && typeof grant==="object") redirectList(grant,"scopeEntityIds");
      if (Array.isArray(data.accessGrants)) {
        const grants=data.accessGrants.map((g:Record<string,unknown>)=>({...g,
          ...g.entityId===source && {entityId:target},...g.actorEntityId===source && {actorEntityId:target}}));
        data.accessGrants=[...new Map(grants.map((g:object)=>[JSON.stringify(g),g])).values()];
      }
      const d=recordDelta(c,{blueprintId,tableId,recordId},table,data,{strict});
      if (!strict && d.value?.refs_jsonb?.length) partial.push(d);
      redirects.push(d);
    }
    if (partial.length) await retainLiveRefs(tx,c,partial);
    if (rows.length<100) break;
  }
  // An untouched owner wins, then the first redirect in record order. Exclude
  // every staged identity from the live side, including rows vacating a key.
  let changes:BlueprintDelta[]=redirects;
  const staged=redirects.map(({key,value},i)=>({...key,i,unique_key:value?.deleted ? null : value?.unique_key ?? null}));
  if (staged.some(r=>r.unique_key!=null)) {
    const live=c.parentBranchId ? blueprintRows(tx,c,"record") : tx`select * from rpe_v5.rpe_blueprint_head_ptr
      where world_id=${c.worldId} and branch_id=${c.branchId} and reality_id=${c.realityId} and not deleted`;
    const collisions=await tx<{i:number;rev_id:string|null;restricted:boolean|null}[]>`with live as (${live}), proposed as (
        select * from jsonb_to_recordset(${tx.json(staged)})
          s(i int,reality_id text,blueprint_id text,table_id text,record_id text,unique_key text)
      ), ranked as (
        select *,row_number() over (partition by reality_id,blueprint_id,table_id,unique_key order by i) n
        from proposed where unique_key is not null
      ), untouched as (
        select * from live v where unique_key is not null and not exists (select from proposed p where
          (p.reality_id,p.blueprint_id,p.table_id,p.record_id)=(v.reality_id,v.blueprint_id,v.table_id,v.record_id))
      ), links as (
        select to_ns,to_id,on_delete from rpe_v5.rpe_blueprint_ref_edge where world_id=${c.worldId}
          and branch_id=${c.branchId} and reality_id=${c.realityId} and not deleted
        ${c.parentBranchId ? tx`union all select coalesce(f->>'toNs',f->>'to_ns'),coalesce(f->>'toId',f->>'to_id'),
          coalesce(f->>'onDelete',f->>'on_delete') from live r cross join lateral jsonb_array_elements(r.refs_jsonb) f
          where r.branch_id<>${c.branchId}` : tx``}
      ) select d.i,v.rev_id,bool_or(e.on_delete='restrict') restricted
        from ranked d left join untouched v using(reality_id,blueprint_id,table_id,unique_key)
        left join links e on e.to_ns=d.blueprint_id||':'||d.table_id and e.to_id=d.record_id
        where v.rev_id is not null or d.n>1 group by d.i,v.rev_id
        order by d.i limit ${staged.length}`;
    // Leave restricted collisions intact for the live-key check or the
    // unique index at publication. No earlier cascade may mask a restriction.
    if (collisions.length && !collisions.some(row=>row.restricted)) {
      track(collisions);
      const session=new RecordSession(tx,c,mounts);
      for (const d of redirects) session.edits.set(recordEditKey(d),d);
      for (const {i,restricted} of collisions) {
        const d=redirects[i],k=d.key;
        // Null means no incoming links. Let the SDK apply cascade/set_null
        // against the staged redirects in the same reversible receipt.
        if (restricted===false) await session.unlink(k.blueprint_id+":"+k.table_id,k.record_id);
        session.edits.set(recordEditKey(d),{...d,value:{deleted:true,data_jsonb:null,refs_jsonb:[]}});
      }
      changes=[...session.edits.values()];
    }
  }
  await checkBlueprintUniqueKeys(tx,c,changes);
  const captured=await captureBlueprintDeltas(tx,c,changes);
  if (changes.length>redirects.length) track(captured.local.slice(redirects.length));
  return captured;
}

async function articles(tx:TransactionSql,s:WikiScope,at:Stamp,source:string,target:string,track:Track) {
  let cursor="",count=0,canon=false;
  const keys=[source,...["character","player","ensemble","understudy"].map(prefix=>prefix+":"+source)];
  const seats=(ids?:readonly string[])=>ids && [...new Set(ids.map(id=>keys.includes(id)?
    id.slice(0,id.length-source.length)+target:id))];
  for (;;) {
    const rows=await tx<{doc:StoredArticle}[]>`with ${lineage(tx,s,requireOwner(s),at.seq)}
      select doc from (${revisions(tx,s,tx`a.slug>${cursor}`)}) a where not deleted and (
        entity_id=${source} or native_activation->'boundEntityIds' ? ${source}
        or doc#>'{membraneAcl,knownSeatIds}' ?| ${keys}::text[] or doc#>'{membraneAcl,hiddenFromSeatIds}' ?| ${keys}::text[])
      order by slug limit 32`;
    for (const {doc} of rows) {
      track(doc);
      cursor=doc.slug;
      const acl=doc.membraneAcl;
      await writeArticle(tx,s,at,{...doc,entityId:doc.entityId===source?target:doc.entityId,
        nativeActivation:{...doc.nativeActivation,boundEntityIds:replaceIds(doc.nativeActivation.boundEntityIds,source,target)},
        membraneAcl:acl && {...acl,knownSeatIds:seats(acl.knownSeatIds),hiddenFromSeatIds:seats(acl.hiddenFromSeatIds)}});
      count++;
      canon ||= doc.layer===1;
    }
    if (rows.length<32) break;
  }
  if (canon && s.branchId===s.worldId+":main")
    await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now} where world_id=${s.worldId}`;
  return count;
}

async function edges(tx:TransactionSql,c:Cut,source:string,target:string,track:Track) {
  const touched:KernelRelation[]=[],seen=new Set<string>();
  // Keep the target edge even when the duplicate first learned it later.
  const key=({relationId,validFromClockMs,...edge}:KernelRelation)=>JSON.stringify(edge,(_,value)=>
    value && typeof value==="object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])) : value);
  let cursor="";
  for (;;) {
    const page=await relationsAt(tx,c,{rootEntityIds:[source,target],cursor,limit:200},true);
    for (const e of page) {
      track(e);
      cursor=e.relationId;
      if (e.fromEntityId===source || e.toEntityId===source) touched.push(e);
      else seen.add(key(e));
    }
    if (page.length<200) break;
  }
  const before:NonNullable<Delta["relations"]>=[],after:NonNullable<Delta["relations"]>=[];
  for (const e of touched) {
    before.push(e);
    after.push({...e,deleted:true});
    const next={...e,relationId:crypto.randomUUID(),fromEntityId:redirect(e.fromEntityId,source,target),
      toEntityId:redirect(e.toEntityId,source,target)};
    if (next.fromEntityId===next.toEntityId || seen.has(key(next))) continue;
    seen.add(key(next));
    before.push({...next,deleted:true});
    after.push(next);
  }
  return {before,after,count:touched.length};
}

function aliases(from:EntityState,to:EntityState) {
  const values:EraAlias[]=[...to.aliases];
  const seen=new Set([to.canonicalName,...values.map(a=>a.alias)].map(s=>s.trim().toLowerCase()));
  function include(a:EraAlias) {
    const key=a.alias.trim().toLowerCase();
    if (key && !seen.has(key)) { values.push(a);seen.add(key); }
  }
  from.aliases.forEach(include);
  for (const alias of [from.canonicalName,from.attributes?.knownName,from.attributes?.known_name,
    to.attributes?.knownName,to.attributes?.known_name]) {
    if (typeof alias==="string") include({alias,kind:"chosen_name",knownByScope:"public"});
  }
  return values;
}

export async function mergeActor(sql:Database,q:WriteRequest & {source:string;target:string;dryRun?:boolean},s:WikiScope) {
  const {source,target}=q;
  if (source===target) throw Object.assign(new Error("Choose two different characters."),{code:"schema_invalid",details:{badRequest:true}});
  const digest=new Bun.CryptoHasher("sha256");
  const track=(v:unknown)=>{digest.update(JSON.stringify(v));};
  let summary!: {counts:Record<string,number>;collisionNotes:string[];wordedPreview:string;binding:string;
    beforeAfterDiff:{fieldLabel:string;before:unknown;after:unknown}[]};
  return atomic(sql,async tx=>{
    const result=await mutate(tx,q,"cast.merge",async(db,c,receiptId)=>{
      const from=await readState(db,c,source),to=await readState(db,c,target);
      if (from?.kind!=="person" || to?.kind!=="person" || from.standing==="retired" || to.standing==="retired")
        throw Object.assign(new Error("Choose two active characters."),{code:"not_found"});
      const human=(person:EntityState)=>person.attributes?.playing==="user" || person.attributes?.pov===true ||
        isHumanActor(db,c,person.entityId);
      const targetHuman=await human(to);
      if (!targetHuman && await human(from))
        throw Object.assign(new Error("A player character cannot be merged into a non-player character."),
          {code:"player_agency_violation",status:403,details:{merge:true}});
      track([from,to]);
      let cursor="",items=0;
      const revisions=[revision(c,{...to,aliases:aliases(from,to)}),
        revision(c,{...from,standing:"retired",presence:"away",physicalParent:undefined,mergedIntoEntityId:target,
          attributes:{...from.attributes,mergedIntoEntityId:target,mergedIntoActorId:target}})];
      for (;;) {
        const children=await db<{state_json:EntityState}[]>`select state_json from (${effective(db,c)}) e
          where parent_entity_id=${source} and not deleted and entity_id>${cursor} order by entity_id limit 100`;
        track(children);
        items+=children.length;
        for (const {state_json:child} of children) {
          cursor=child.entityId;
          const edge=child.physicalParent;
          if (!edge || edge.mode==="at_place" || child.entityId===target)
            throw Object.assign(new Error("Move the destination character out of the duplicate’s belongings first."),{code:"head_seq_conflict"});
          revisions.push(revision(c,{...child,physicalParent:edge.mode==="inside"?{...edge,parentEntityId:target}:
            edge.mode==="upon"?{...edge,surfaceEntityId:target}:{...edge,hostEntityId:target}}));
        }
        if (children.length<100) break;
      }
      const relations=await edges(db,c,source,target,track);
      const memory=await mergeMemory(db,c,source,target,track,targetHuman);
      const artifacts=await redirectArtifacts(db,c,source,target,track);
      const wiki=await articles(db,s,{seq:c.seq,now:Date.now(),take:receiptId,sovereignty:c.sovereigntyProfile,
        clock:(await realityAt(db,c))!.clockEpochMs},source,target,track);
      const bp=await records(db,c,source,target,track);
      const pov=await db`update rpe_v5.rpe_branch set active_pov_entity_id=${target} where world_id=${c.worldId}
        and branch_id=${c.branchId} and active_pov_entity_id=${source} returning branch_id`;
      track(pov.length);
      const counts={...memory.counts,items,relations:relations.count,articles:wiki,
        artifacts:artifacts.after.length,blueprintRecords:bp.after.length,activePov:pov.length};
      const labels:Record<keyof typeof counts,string>={
        memories:"Memories",beliefs:"Beliefs",tier1:"Working memory slots",desk:"Private desk notes",
        growth:"Growth proposals",objections:"Objections",items:"Carried items",relations:"Relationships",
        artifacts:"Artifacts",articles:"World Book entries",blueprintRecords:"Blueprint records",activePov:"Active point of view",
      };
      const wordedPreview="Merge "+from.canonicalName+" into "+to.canonicalName+" and retire the duplicate.";
      summary={counts,wordedPreview,collisionNotes:memory.collisionNotes,binding:digest.digest("hex"),
        beforeAfterDiff:[{fieldLabel:"Cast",before:[from.canonicalName,to.canonicalName],after:to.canonicalName},
          ...(Object.keys(counts) as (keyof typeof counts)[]).map(key=>({fieldLabel:labels[key],
            before:counts[key],after:counts[key]?"Linked to "+to.canonicalName:"Unchanged"}))]};
      const before={artifacts:artifacts.before,relations:relations.before,blueprints:bp.local,...pov.length && {activePov:source}};
      const after={artifacts:artifacts.after,revisions,relations:relations.after,blueprints:bp.after,counts:summary.counts,collisionNotes:summary.collisionNotes,...pov.length && {activePov:target}};
      return {before,after,wordedSummary:wordedPreview};
    });
    if (q.dryRun) {
      await tx.rollback();
      // The discarded mutation advanced the locked branch by exactly one.
      return {...summary,dryRun:true,headSeq:result.headSeq-1,realityId:result.realityId};
    }
    return {...summary,...result,dryRun:false,wordedSummary:summary.wordedPreview};
  }).catch(error=>{throw recordConflict(error);});
}
