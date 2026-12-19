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

// The shelf tables have just one head per key. Use those heads only for the live branch.
// An ancestor is read at its fork receipt, so later trunk edits cannot reconfigure a fork.
function shelf(sql: Db, s: WikiScope, kind: "collection" | "module") {
  const table = kind === "collection" ? sql`rpe_v5.rpe_wiki_collection` : sql`rpe_v5.rpe_branch_module`;
  const key = kind === "collection" ? sql`collection_id` : sql`module_id`;
  return sql`select distinct on (${key}) item.* from (
    select c.*,l.hop,l.cap as seq from lineage l join ${table} c using(branch_id)
    where c.world_id=${s.worldId} and c.branch_id=${s.branchId}
      and l.cap=(select head_seq from branches where branch_id=${s.branchId})
    union all
    select c.*,l.hop,r.turn_seq as seq from lineage l join rpe_v5.rpe_kernel_receipt r
      on r.branch_id=l.branch_id and r.turn_seq<=l.cap
    cross join lateral jsonb_populate_record(null::${table},r.after_slice->'record') c
    where r.world_id=${s.worldId} and r.op_kind=${"wiki." + kind}
      and (r.branch_id<>${s.branchId} or l.cap<(select head_seq from branches where branch_id=${s.branchId}))
  ) item order by ${key},hop desc,seq desc`;
}
export function collectionView(sql: Db, s: WikiScope) { return shelf(sql, s, "collection"); }

async function saveCollection(tx: TransactionSql, s: WikiScope, c: WikiCollection, at: Stamp) {
  if (c.activationRule) validateRule(c.activationRule);
  const [record] = await tx`insert into rpe_v5.rpe_wiki_collection (world_id,branch_id,collection_id,title,enabled,activation_rule,updated_at)
    values (${s.worldId},${s.branchId},${c.collectionId},${c.title},${c.enabled},
      ${JSON.stringify(c.activationRule ?? null)}::text::jsonb,${Date.now()})
    on conflict(world_id,branch_id,collection_id) do update set title=excluded.title,enabled=excluded.enabled,
      activation_rule=excluded.activation_rule,updated_at=excluded.updated_at returning *`;
  await receipt(tx, s, at, "wiki.collection", null, { record });
}
export async function upsertWikiCollection(sql: Db, s: WikiScope, c: WikiCollection & Edit) {
  return atomic(sql, async tx => {
    const at = await advance(tx, s, c);
    await saveCollection(tx, s, c, at);
    return at.seq;
  });
}
export async function listWikiCollections(sql: Db, s: WikiScope, after = "", limit = 50) {
  return sql<WikiCollection[]>`with ${lineage(sql, s, requireOwner(s))}
    select distinct on (collection_id) collection_id "collectionId",title,enabled,activation_rule "activationRule"
    from (${collectionView(sql, s)}) c
    where collection_id>${after} order by collection_id,hop desc limit ${pageSize(limit)}`;
}

export async function upsertBranchModule(sql: Db, s: WikiScope, m: BranchModule & Edit) {
  return atomic(sql, async tx => {
    const at = await advance(tx, s, m);
    if (!m.moduleId || !m.collectionId || !m.label ||
      m.sovereigntyPreset && !kernelValidators.sovereigntyProfile.check(m.sovereigntyPreset)) invalid("Invalid branch module.");
    const result = await tx`insert into rpe_v5.rpe_branch_module
      (world_id,branch_id,module_id,label,enabled,collection_id,tone_overlay,blueprint_activation,sovereignty_preset,updated_at)
      values (${s.worldId},${s.branchId},${m.moduleId},${m.label},false,${m.collectionId},
        ${JSON.stringify(m.toneOverlay)}::text::jsonb,${JSON.stringify(m.blueprintActivation) ?? null}::text::jsonb,
        ${JSON.stringify(m.sovereigntyPreset) ?? null}::text::jsonb,${at.now})
      on conflict(world_id,branch_id,module_id) do update set label=excluded.label,collection_id=excluded.collection_id,
        tone_overlay=excluded.tone_overlay,blueprint_activation=excluded.blueprint_activation,
        sovereignty_preset=excluded.sovereignty_preset,updated_at=excluded.updated_at
      where not rpe_branch_module.enabled returning *`;
    if (!result.count) invalid("Disable this module before replacing its definition.");
    const [collection] = await tx`with ${lineage(tx, s, requireOwner(s))}
      select 1 from (${collectionView(tx, s)}) c
      where c.world_id=${s.worldId} and c.collection_id=${m.collectionId} limit 1`;
    if (!collection) await saveCollection(tx, s, { collectionId: m.collectionId, title: m.label, enabled: false }, at);
    await receipt(tx, s, at, "wiki.module", null, { record: result[0] });
    return at.seq;
  });
}

export async function listBranchModules(sql: Db, s: WikiScope, after = "", limit = 50) {
  return sql<(BranchModule & { enabled: boolean; estimatedTokens: number })[]>`with ${lineage(sql, s, requireOwner(s))},
    current as (${revisions(sql, s)}),
    modules as (
      select m.* from (${shelf(sql, s, "module")}) m
      where m.world_id=${s.worldId} and module_id>${after} order by module_id,hop desc limit ${pageSize(limit)}
    )
    select module_id "moduleId",label,enabled,collection_id "collectionId",tone_overlay "toneOverlay",
      blueprint_activation "blueprintActivation",sovereignty_preset "sovereigntyPreset",
      ceil((octet_length(tone_overlay::text)+coalesce((select sum(octet_length(doc->>'markdownTemplate'))
        from current where doc->>'collectionId'=collection_id and not (doc->>'deleted')::boolean),0))/4.0)::int "estimatedTokens"
    from modules order by module_id limit ${limit}`;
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
      (world_id,branch_id,module_id,label,enabled,collection_id,tone_overlay,blueprint_activation,sovereignty_preset,updated_at)
      values (${s.worldId},${s.branchId},${m.module_id},${m.label},${enabled},${m.collection_id},
        ${JSON.stringify(m.tone_overlay)}::text::jsonb,${JSON.stringify(m.blueprint_activation) ?? null}::text::jsonb,
        ${m.sovereignty_preset ? JSON.stringify(m.sovereignty_preset) : null}::text::jsonb,${at.now})
      on conflict(world_id,branch_id,module_id) do update set enabled=excluded.enabled,updated_at=excluded.updated_at
      returning *`;
    await receipt(tx, s, at, "wiki.module", { enabled: m.enabled }, { record });
    const [other] = await tx`with ${lineage(tx, s, requireOwner(s))}
      select 1 from (${shelf(tx, s, "module")}) m where collection_id=${m.collection_id} and enabled limit 1`;
    await saveCollection(tx, s, { collectionId: c.collection_id, title: c.title, activationRule: c.activation_rule, enabled: !!other }, at);
    // Preserve the pre-pack profile even when several presets are active and removed out of order.
    let base = at.sovereignty;
    let profile = at.sovereignty;
    if (m.sovereignty_preset) {
      const [prior] = await tx`with ${lineage(tx, s, requireOwner(s))}
        select after_slice from lineage l join rpe_v5.rpe_kernel_receipt r on r.branch_id=l.branch_id and r.turn_seq<=l.cap
        where world_id=${s.worldId} and op_kind='wiki.toggle'
          and after_slice->'presetActive'='true'::jsonb and after_slice->'profile'=${JSON.stringify(profile)}::text::jsonb
        order by turn_seq desc limit 1`;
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
