// CORE §§3.1, 8.4.2 and API chs. 2, 6. Resolve the supplement shelf on the branch,
// applying the entire collection, voice, blueprint and sovereignty change under one branch lock.
import type { TransactionSql } from "postgres";
import { kernelValidators, type CanonActivationRule, type SovereigntyProfile } from "../../kernel/types";
import { revisions, validateRule } from "../compiler/articles";
import {
  advance, atomic, invalid, lineage, missing, pageSize, receipt, requireOwner,
  type Db, type Edit, type Stamp, type WikiScope
} from "../search/scope";

export interface WikiCollection {
  collectionId: string;
  title: string;
  enabled: boolean;
  activationRule?: CanonActivationRule;
}
export interface BranchModule {
  moduleId: string;
  label: string;
  collectionId: string;
  toneOverlay: Record<string, string>;
  blueprintActivation?: Record<string, boolean>;
  sovereigntyPreset?: SovereigntyProfile;
}

// Pick the winning CoW revision before testing deletion or enablement.
export function shelf(sql: Db, s: WikiScope, kind: "collection" | "module" | "template", includeDeleted = false) {
  const table = sql.identifier("rpe_v5", kind === "module" ? "rpe_branch_module" : "rpe_wiki_" + kind);
  const key = sql(kind + "_id");
  return sql`select * from (
    select distinct on (c.${key}) c.*,l.hop from lineage l join ${table} c using(branch_id)
    where c.world_id=${s.worldId} and c.state_seq<=l.cap
    order by c.${key},l.hop desc,c.state_seq desc
  ) latest where ${includeDeleted} or not deleted`;
}
export function collectionView(sql: Db, s: WikiScope) { return shelf(sql, s, "collection"); }

export async function saveCollection(tx: TransactionSql, s: WikiScope, c: WikiCollection, at: Stamp, deleted = false) {
  const rule=c.activationRule && typeof c.activationRule==="object" && !("mode" in c.activationRule)
    ? undefined : c.activationRule;
  if (!deleted && rule) validateRule(rule);
  const [record] = await tx`insert into rpe_v5.rpe_wiki_collection (world_id,branch_id,collection_id,title,enabled,activation_rule,updated_at,state_seq,deleted)
    values (${s.worldId},${s.branchId},${c.collectionId},${c.title},${c.enabled},
      ${JSON.stringify(rule ?? null)}::text::jsonb,${at.now},${at.seq},${deleted}) returning *`;
  await receipt(tx, s, at, "wiki.collection", null, { record });
}
export async function upsertWikiCollection(sql: Db, s: WikiScope, c: WikiCollection & Edit) {
  return atomic(sql, async tx => {
    const at = await advance(tx, s, c);
    await saveCollection(tx, s, c, at);
    return at.seq;
  });
}
export function deleteWikiCollection(sql: Db, s: WikiScope, input: Edit & { collectionId: string }) {
  return atomic(sql, async tx => {
    const at = await advance(tx, s, input);
    const [old] = await tx`with ${lineage(tx,s,requireOwner(s))} select * from (${collectionView(tx,s)}) c
      where collection_id=${input.collectionId} limit 1`;
    if (!old) missing();
    await saveCollection(tx,s,{collectionId:old.collection_id,title:old.title,enabled:false,
      activationRule:old.activation_rule ?? undefined},at,true);
    return { collectionId:input.collectionId, deleted:true, headSeq:at.seq };
  });
}
// Both callers resolve the shelf (including tombstones) and article revisions
// first. One live membership suffices, and a shared entry counts only once.
export function inEnabledCollection(sql:Db) {
  return sql`(latest.collection_id is null or
    (not exists(select 1 from collections c where c.collection_id=latest.collection_id)
      and jsonb_array_length(coalesce(latest.legacy_trigger_facet->'memberCollectionIds','[]'::jsonb))=0)
    or exists(select 1 from collections c where c.enabled and not c.deleted and
      (c.collection_id=latest.collection_id or
        coalesce(latest.legacy_trigger_facet->'memberCollectionIds','[]'::jsonb) ? c.collection_id)))`;
}
export function reviewCounts(sql:Db,s:WikiScope) {
  return sql`with collections as (${shelf(sql,s,"collection",true)})
    select collection_id,count(*)::int n from (${revisions(sql,s)}) latest
    where not deleted and needs_public_review and ${inEnabledCollection(sql)} group by collection_id`;
}
export async function listWikiCollections(sql:Db,s:WikiScope,after="",limit=50,q="",at?:number) {
  const rows=await sql`with ${lineage(sql,s,requireOwner(s),at)}, counts as materialized (${reviewCounts(sql,s)}),
    page as (select collection_id,title,enabled,activation_rule from (${collectionView(sql,s)}) c
      where collection_id>${after} ${q ? sql`and strpos(lower(title),lower(${q}))>0` : sql``}
      order by collection_id limit ${pageSize(limit)+1})
    select p.*,coalesce(n,0) as reviews,total from (select coalesce(sum(n),0)::int total from counts) t
      left join page p on true left join counts using(collection_id) order by collection_id limit ${limit+1}`;
  const items=rows.slice(0,limit).filter(r=>r.collection_id!=null).map(r=>({collectionId:r.collection_id,
    title:r.title,enabled:r.enabled,activationRule:r.activation_rule,needsPublicReviewCount:Number(r.reviews)}));
  return {items,nextCursor:rows.length>limit ? items.at(-1)!.collectionId : null,needsPublicReviewCount:Number(rows[0].total)};
}

export async function upsertBranchModule(sql: Db, s: WikiScope, m: BranchModule & Edit) {
  return atomic(sql, async tx => {
    const at = await advance(tx, s, m);
    if (!m.moduleId || !m.collectionId || !m.label ||
      m.sovereigntyPreset && !kernelValidators.sovereigntyProfile.check(m.sovereigntyPreset)) invalid("Invalid branch module.");
    const [active] = await tx`with ${lineage(tx,s,requireOwner(s))} select 1 from (${shelf(tx,s,"module")}) m
      where module_id=${m.moduleId} and enabled limit 1`;
    if (active) invalid("Disable this module before replacing its definition.");
    const result = await tx`insert into rpe_v5.rpe_branch_module
      (world_id,branch_id,module_id,label,enabled,collection_id,tone_overlay,blueprint_activation,sovereignty_preset,updated_at,state_seq)
      values (${s.worldId},${s.branchId},${m.moduleId},${m.label},false,${m.collectionId},
        ${JSON.stringify(m.toneOverlay)}::text::jsonb,${JSON.stringify(m.blueprintActivation) ?? null}::text::jsonb,
        ${JSON.stringify(m.sovereigntyPreset) ?? null}::text::jsonb,${at.now},${at.seq}) returning *`;
    if (!result.count) invalid("Disable this module before replacing its definition.");
    const [collection] = await tx`with ${lineage(tx, s, requireOwner(s))}
      select 1 from (${collectionView(tx, s)}) c
      where c.world_id=${s.worldId} and c.collection_id=${m.collectionId} limit 1`;
    if (!collection) await saveCollection(tx, s, { collectionId: m.collectionId, title: m.label, enabled: false }, at);
    await receipt(tx, s, at, "wiki.module", null, { record: result[0] });
    return at.seq;
  });
}

export async function listBranchModules(sql: Db, s: WikiScope, after = "", limit = 50,q="",at?:number) {
  const rows=await sql<(BranchModule & { enabled: boolean; estimatedTokens: number })[]>`with ${lineage(sql, s, requireOwner(s),at)},
    current as (${revisions(sql, s)}),
    modules as (
      select m.* from (${shelf(sql, s, "module")}) m
      where m.world_id=${s.worldId} and module_id>${after} ${q ? sql`and strpos(lower(label),lower(${q}))>0` : sql``}
        order by module_id,hop desc limit ${pageSize(limit)+1}
    )
    select module_id "moduleId",label,enabled,collection_id "collectionId",tone_overlay "toneOverlay",
      blueprint_activation "blueprintActivation",sovereignty_preset "sovereigntyPreset",
      ceil((octet_length(tone_overlay::text)+coalesce((select sum(octet_length(doc->>'markdownTemplate'))
        from current where current.collection_id=modules.collection_id and not current.deleted),0))/4.0)::int "estimatedTokens"
    from modules order by module_id limit ${limit+1}`;
  return {items:rows.slice(0,limit),nextCursor:rows.length>limit ? rows[limit-1].moduleId : null};
}

export function toggleBranchModule(sql: Db, s: WikiScope, input: Edit & { moduleId: string; enabled: boolean }) {
  return atomic(sql, async tx => {
    const at = await advance(tx, s, input);
    const [m] = await tx`with ${lineage(tx, s, requireOwner(s))}
      select m.* from (${shelf(tx, s, "module")}) m
      where m.world_id=${s.worldId} and m.module_id=${input.moduleId} order by hop desc limit 1`;
    if (!m) missing();
    const [c] = await tx`with ${lineage(tx, s, requireOwner(s))}
      select c.* from (${collectionView(tx, s)}) c
      where c.world_id=${s.worldId} and c.collection_id=${m.collection_id} order by hop desc limit 1`;
    if (!c) missing();
    const { enabled } = input;
    const [record] = await tx`insert into rpe_v5.rpe_branch_module
      (world_id,branch_id,module_id,label,enabled,collection_id,tone_overlay,blueprint_activation,sovereignty_preset,updated_at,state_seq)
      values (${s.worldId},${s.branchId},${m.module_id},${m.label},${enabled},${m.collection_id},
        ${JSON.stringify(m.tone_overlay)}::text::jsonb,${JSON.stringify(m.blueprint_activation) ?? null}::text::jsonb,
        ${m.sovereignty_preset ? JSON.stringify(m.sovereignty_preset) : null}::text::jsonb,${at.now},${at.seq}) returning *`;
    await receipt(tx, s, at, "wiki.module", { enabled: m.enabled }, { record });
    const [other] = await tx`with ${lineage(tx, s, requireOwner(s))}
      select 1 from (${shelf(tx, s, "module")}) m where collection_id=${m.collection_id} and enabled limit 1`;
    await saveCollection(tx, s, { collectionId: c.collection_id, title: c.title, activationRule: c.activation_rule ?? undefined, enabled: !!other }, at);
    // Preserve the pre-pack profile even when several presets are active and removed out of order.
    let base = at.sovereignty;
    let profile = at.sovereignty;
    if (m.sovereignty_preset) {
      const [prior] = await tx`with ${lineage(tx, s, requireOwner(s))}
        select after_slice from lineage l join rpe_v5.rpe_kernel_receipt r on r.branch_id=l.branch_id and r.state_seq<=l.cap
        where world_id=${s.worldId} and op_kind='wiki.toggle'
          and after_slice->'presetActive'='true'::jsonb and after_slice->'profile'=${JSON.stringify(profile)}::text::jsonb
        order by l.hop desc,state_seq desc limit 1`;
      base = prior?.after_slice.base ?? base;
      const [top] = await tx`with ${lineage(tx, s, requireOwner(s))}
        select sovereignty_preset from (${shelf(tx, s, "module")}) m where enabled and sovereignty_preset is not null
        order by updated_at desc,module_id limit 1`;
      profile = top?.sovereignty_preset ?? base;
      await tx`update rpe_v5.rpe_branch set sovereignty_profile=${JSON.stringify(profile)}::text::jsonb
        where world_id=${s.worldId} and branch_id=${s.branchId}`;
    }
    const after = {
      moduleId: input.moduleId, enabled, base, profile, presetActive: !!m.sovereignty_preset && profile !== base,
      toneOverlay: enabled ? m.tone_overlay : null, blueprintActivation: enabled ? m.blueprint_activation : null
    };
    await receipt(tx, s, at, "wiki.toggle", { enabled: m.enabled, profile: at.sovereignty }, after);
    return { ...after, turnSeq: at.seq };
  });
}
