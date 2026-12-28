// CORE §10.2 and API ch. 2. Atomically settle a take without leaking its private history.
import type { TransactionSql } from "postgres";
import { kernelValidators, type NativeCanonActivation, type CanonActivationRule } from "../types";
import { branchTables, pruneSearchVectors } from "../ddl/registry";
import { flightLog } from "../log";
import { atomic, branch, json, realityAt, effective, hydrateEntity, lineage, readCut, type Cut, type EntityState, type Database, type BranchHeader } from "./read";
import { advance, commitKernelMutation, HeadSeqConflictError, lockBranch, type WriteRequest } from "./write";
import { checkProtectedUnknowns, ProtectedUnknownLockedError } from "../entities/locks";

type Exit = WriteRequest & { expectedParentHeadSeq: number };
type Discoveries = Exit & {
  promoteReferencedEntityIds?:string[];
  layer1Truths: { slug: string; title: string; markdownTemplate: string; entityId?: string; nativeActivation?: NativeCanonActivation; activationRule?: CanonActivationRule }[];
  layer4Horizons: { horizonId: string; title: string; kind: "arc" | "thread" | "horizon" | "quest";
    payload: Record<string, unknown>; dueClockMs?: number }[];
};

async function rehearsal(tx: TransactionSql, q: WriteRequest) {
  await lockBranch(tx, q);
  const h = await branch(tx, q);
  if (h.disposition !== "rehearsal" || !h.parentBranchId) throw new Error("Not a rehearsal");
  if (h.headSeq !== q.expectedHeadSeq) throw new HeadSeqConflictError(q.expectedHeadSeq);
  return { ...h, parentBranchId: h.parentBranchId };
}

// The lifecycle registry is the sole authority on branch ownership. Overwrite
// by primary key before reparenting every pointer, including tombstones.
async function settle(tx: TransactionSql, h: BranchHeader, parentId?: string) {
  const { tables, vectors } = await branchTables(tx);
  if (!parentId) await pruneSearchVectors(tx, vectors, h.worldId, h.branchId);
  for (const t of tables) {
    const name = tx.identifier("rpe_v5",t.tableName);
    const own = tx`branch_id=${h.branchId} ${t.hasWorldId ? tx`AND world_id=${h.worldId}` : tx``}`;
    if (!parentId || t.scope === "branch_ephemeral") {
      await tx`DELETE FROM ${name} WHERE ${own}`;
      continue;
    }
    if (t.scope === "branch_head_ptr" || (!t.stateSeqCol && t.pkCols.includes("branch_id"))) {
      const equal = t.pkCols.filter(k=>k !== "branch_id")
        .map(k=>tx`p.${tx(k)}=c.${tx(k)}`).reduce((a,b)=>tx`${a} AND ${b}`);
      await tx`DELETE FROM ${name} p USING ${name} c WHERE p.branch_id=${parentId}
        AND c.branch_id=${h.branchId} AND ${equal}`;
    }
    await tx`UPDATE ${name} SET branch_id=${parentId} WHERE ${own}`;
  }
  await tx`UPDATE rpe_v5.rpe_branch SET disposition=${parentId ? "promoted" : "discarded"},
    base_snapshot_id=NULL,ancestry='[]',updated_at=${Date.now()} WHERE world_id=${h.worldId} AND branch_id=${h.branchId}`;
  return { branchId: h.branchId, disposition: parentId ? "promoted" : "discarded" };
}

export function discardRehearsal(sql: Database, q: WriteRequest) {
  return atomic(sql, async tx => settle(tx, await rehearsal(tx, q)));
}
export function promoteRehearsalToCanon(sql: Database, q: Exit) {
  return atomic(sql, async tx => {
    const h = await rehearsal(tx, q);
    const parent = { worldId: h.worldId, branchId: h.parentBranchId };
    await lockBranch(tx, parent);
    const archivedParentRphSessionId = (await branch(tx,parent)).rphSessionId;
    const [updated] = await tx`UPDATE rpe_v5.rpe_branch SET head_seq=${h.headSeq},head_turn_seq=${h.headTurnSeq},
      rph_session_id=${h.rphSessionId},sovereignty_profile=${json(tx,h.sovereigntyProfile)},
      scene_focalizer_actor_id=${h.sceneFocalizerActorId},vtt_turn_mode=${h.vttTurnMode},
      context_horizon_turn_seq=${h.contextHorizonTurnSeq},
      active_reality_id=${h.activeRealityId},updated_at=${Date.now()} WHERE world_id=${h.worldId}
      AND branch_id=${h.parentBranchId} AND disposition='live' AND head_seq=${q.expectedParentHeadSeq}
      AND head_seq=${h.forkStateSeq} RETURNING head_seq`;
    if (!updated) throw new HeadSeqConflictError(q.expectedParentHeadSeq,{options:["promote_as_branch","rebase","archive_swap"]});
    const result = await settle(tx, h, h.parentBranchId);
    await tx`UPDATE rpe_v5.rpe_branch SET rph_session_id=${archivedParentRphSessionId}
      WHERE world_id=${h.worldId} AND branch_id=${h.branchId}`;
    flightLog.info({...parent,area:"turn",event:"rehearsal.promoted",message:"Rehearsal promoted",data:{headSeq:h.headSeq}});
    return { ...result, archivedParentRphSessionId, headTurnSeq: h.headTurnSeq, parentBranchId: h.parentBranchId, headSeq: Number(updated.head_seq) };
  });
}
function closureFault(handles:string[]):never {
  throw Object.assign(new Error("Unresolved discovery links"),{code:"referential_closure_conflict",status:409,
    details:{unresolved:handles}});
}

async function referenced(tx:TransactionSql,q:Discoveries,parent:Cut,child:Cut) {
  const entities=new Set<string>(),relations=new Set<string>(),wiki=new Set<string>();
  const requested=new Set(q.promoteReferencedEntityIds);
  const supplied=new Set(q.layer1Truths.map(t=>t.slug));
  const unresolved=new Set<string>();
  function visit(value:unknown,field="") {
    if (Array.isArray(value)) {for (const v of value) visit(v,field);return;}
    if (value && typeof value==="object") {
      for (const [k,v] of Object.entries(value)) visit(v,k);
      return;
    }
    if (typeof value!=="string" || !value) return;
    if (/(?:entity|actor|place|owner|subject|target|person|item|vehicle|container)Ids?$/i.test(field)) entities.add(value);
    if (/relationIds?$/i.test(field)) relations.add(value);
    if (/(?:wiki|article)Slugs?$/i.test(field)) wiki.add(value);
    for (const match of value.matchAll(/(?:^|[\s([{])(entity|relation|wiki):([\w@:.-]+)/gu))
      (match[1]==="wiki" ? wiki : match[1]==="relation" ? relations : entities).add(match[2].replace(/\.$/,""));
    for (const match of value.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/gu)) {
      const key=match[1].trim();
      if (!/^(?:entity|relation|wiki):/.test(key)) wiki.add(key);
    }
    for (const match of value.matchAll(/\{\{\s*(?:entity|name|place)\s*\(\s*["']([^"']+)["']/gu)) entities.add(match[1]);
    // Character paths and pronoun calls can name a discovery without a separate entityId.
    // The self and POV lenses resolve at reading time.
    const character=(ref:string)=>{ if (ref!=="self" && ref!=="pov") entities.add(ref); };
    for (const match of value.matchAll(/\{\{\s*([A-Za-z_][\w-]*)\.(?:gender|pronouns)\b/gu)) character(match[1]);
    for (const match of value.matchAll(/\{\{\s*pronoun\s*\(\s*(?:entity\s*=\s*)?(?:["']([^"']+)["']|([\w@:.-]+))\s*,/gu))
      character(match[1] ?? match[2]);
  }
  visit(q.layer1Truths);
  visit(q.layer4Horizons);
  const promoted:EntityState[]=[];
  const seen=new Set<string>();
  // Walk the approved subgraph in breadth-first batches. Never pull unrelated
  // entities or allow an approval to overwrite a live parent identity.
  while (entities.size) {
    const ids=[...entities].filter(id=>!seen.has(id));
    entities.clear();
    if (!ids.length) break;
    const existing=await tx`select entity_id,deleted from (${effective(tx,parent)}) e
      where entity_id=any(${ids}::text[]) limit ${ids.length}`;
    const known=new Set(existing.map(e=>e.entity_id));
    for (const e of existing) if (e.deleted) unresolved.add("entity:"+e.entity_id);
    const missing=ids.filter(id=>!known.has(id));
    const selected=missing.filter(id=>requested.has(id));
    const rows=selected.length ? await tx`select entity_id,state_json from (${effective(tx,child)}) e
      where entity_id=any(${selected}::text[]) and not deleted limit ${selected.length}` : [];
    for (const id of ids) seen.add(id);
    for (const row of rows) {
      const e=hydrateEntity(row.state_json);
      visit(e);
      known.add(e.entityId);
      promoted.push(e);
    }
    for (const id of missing) if (!known.has(id)) unresolved.add("entity:"+id);
  }
  for (const id of requested) if (!promoted.some(e=>e.entityId===id)) unresolved.add("entity:"+id);
  if (relations.size) {
    const rows=await tx`select distinct on (relation_id) relation_id,deleted from (${lineage(tx,parent)}) l
      join rpe_v5.rpe_relation_rev r using(branch_id) where r.world_id=${parent.worldId}
      and r.reality_id=${parent.realityId} and r.state_seq<=l.max_seq and relation_id=any(${[...relations]}::text[])
      order by relation_id,l.ord desc,r.state_seq desc limit ${relations.size}`;
    for (const row of rows) if (!row.deleted) relations.delete(row.relation_id);
    for (const id of relations) unresolved.add("relation:"+id);
  }
  if (wiki.size) {
    const rows=await tx`select distinct on (slug) slug,deleted from (${lineage(tx,parent)}) l
      join rpe_v5.rpe_wiki_article a using(branch_id) where a.world_id=${parent.worldId} and a.state_seq<=l.max_seq
        and slug=any(${[...wiki]}::text[]) order by slug,l.ord desc,a.state_seq desc limit ${wiki.size}`;
    for (const row of rows) if (!row.deleted) wiki.delete(row.slug);
    for (const slug of wiki) if (!supplied.has(slug)) unresolved.add("wiki:"+slug);
  }
  if (unresolved.size) closureFault([...unresolved]);
  return promoted;
}

export function keepDiscoveriesAndDiscardTake(sql: Database, q: Discoveries) {
  return atomic(sql, async tx => {
    const h = await rehearsal(tx, q);
    if (!q.layer1Truths.length && !q.layer4Horizons.length) throw new Error("Select a discovery");
    const request={...q,branchId:h.parentBranchId,expectedHeadSeq:q.expectedParentHeadSeq};
    await lockBranch(tx,request);
    const parent=await readCut(tx,request);
    if (parent.headSeq!==q.expectedParentHeadSeq || parent.disposition!=="live")
      throw new HeadSeqConflictError(q.expectedParentHeadSeq);
    const entities=await referenced(tx,q,parent,await readCut(tx,q));
    if (entities.length) {
      const committed=await commitKernelMutation(tx,{...request,opKind:"rehearsal.discovery",entities});
      request.expectedHeadSeq=committed.headSeq;
    }
    const p=await advance(tx,request);
    if (!await realityAt(tx, p)) throw new Error("Parent reality not found");
    const truths = q.layer1Truths.map(t => {
      const a = t.activationRule;
      const nativeActivation: NativeCanonActivation | undefined = t.nativeActivation ?? (a && {
        presencePolicy:a.mode==="always_on" ? "always_active" : a.mode==="manual" ? "reference_only" : "when_connected_to_scene",
        boundEntityIds:a.boundEntityIds ?? [], vectorSemanticEnabled:a.vectorSemanticEnabled, audienceLayers:a.audienceLayers,
        ...(a.primaryKeys?.length && {customKeywordRule:{ terms:a.primaryKeys, matchMode:"any" as const,
          wholeWord:a.wholeWord, caseSensitive:a.caseSensitive }}),
      });
      if (!kernelValidators.nativeCanonActivation.check(nativeActivation)) throw new Error("Invalid activation rule");
      return { ...t,nativeActivation };
    });
    await tx`SELECT pg_advisory_xact_lock_shared(2,hashtext(${p.worldId}))`;
    const hit = await checkProtectedUnknowns(tx, { ...p, claimSummary: JSON.stringify([q.layer1Truths,q.layer4Horizons]) });
    if (hit.verdict === "LOCKED_UNKNOWN") throw new ProtectedUnknownLockedError(hit.lockId);
    if (q.layer1Truths.length) {
      await tx`INSERT INTO rpe_v5.rpe_wiki_article(world_id,branch_id,slug,title,entity_id,markdown_template,
        native_activation,state_seq,updated_at) SELECT ${p.worldId},${p.branchId},t->>'slug',t->>'title',t->>'entityId',
        t->>'markdownTemplate',t->'nativeActivation',${p.headSeq},${Date.now()}
        FROM jsonb_array_elements(${json(tx, truths)}) t`;
      await tx`UPDATE rpe_v5.rpe_world SET canon_rev=canon_rev+1,updated_at=${Date.now()} WHERE world_id=${p.worldId}`;
    }
    await tx`INSERT INTO rpe_v5.rpe_story_horizon(world_id,branch_id,reality_id,horizon_id,state_seq,literary_turn_seq,kind,title,
      payload_jsonb,due_clock_ms) SELECT ${p.worldId},${p.branchId},${p.realityId},t->>'horizonId',${p.headSeq},${p.literaryTurnSeq},
        t->>'kind',t->>'title',t->'payload',(t->>'dueClockMs')::float8 FROM jsonb_array_elements(${json(tx, q.layer4Horizons)}) t`;
    return { ...await settle(tx, h), parentBranchId: p.branchId, headSeq: p.headSeq };
  });
}
