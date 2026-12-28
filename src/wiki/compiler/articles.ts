// CORE §§2.1, 4.4, 8.2–8.4. Immutable editorial receipts and their disposable current projections.
import type { Fragment as SqlFragment, TransactionSql } from "postgres";
import { kernelValidators, type CanonActivationRule, type WikiEpistemicTier, type Tier3SharedBeliefScope,
  type NativeCanonActivation, type LegacyTriggerFacetReadOnly, type RetconFence } from "../../kernel/types";
import { resolve } from "node:path";
import { readCut } from "../../kernel/cow/read";
import { resolveArtifact, shipped } from "../../guidance/artifacts";
import { isDeepStrictEqual } from "node:util";
import { importedTriggers, nativeRule, hasOutlets, prepareRegex, rejectTimers, type ImportedRule } from "../activation/rules";
import { claimWords, fenceRows, containsClaim, dirtyDigests, mintFence, type FenceInput } from "./fences";
import { writeChunks } from "../search";
import {
  visibleTier, tier2Subfacets, type Tier2BackstageSubfacet, advance, allowed, atomic, effectiveTwinAcl, invalid, lineage, noHiddenTwin, receipt, requireOwner, WikiError,
  type Db, type Edit, type MembraneAcl, type Stamp, type Viewer, type WikiScope
} from "../search/scope";
import { projectedTwins } from "./projection";
import { digest, literal, parseMarkup, publicAcl } from "./markup";

export interface Article {
  slug: string;
  title: string;
  markdownTemplate: string;
  humanHandle?: string;
  entityId?: string;
  collectionId?: string;
  publicTitle?: string;
  publicSlug?: string;
  epistemicTier?: Exclude<WikiEpistemicTier,"character_perspective">;
  tier2Subfacet?: Tier2BackstageSubfacet;
  nativeActivation?: NativeCanonActivation;
  legacyTriggerFacet?: LegacyTriggerFacetReadOnly;
  retconFence?: RetconFence | FenceInput | null;
  tier3Scope?: Tier3SharedBeliefScope;
  needsPublicReview?: boolean;
  activationRule?: ImportedRule;
  membraneAcl?: MembraneAcl;
  layer?: 1 | 2;
}
export const publicLayers=["company","gm","narrator","public_cast"] as const;
export const manualRule: CanonActivationRule = {
  mode: "manual", caseSensitive: false, wholeWord: false, scanDepthTurns: 4, probability: 1,
  vectorSemanticEnabled: false, persistence: { kind: "none" }, promptSlot: "ACTIVE_CANON",
  recursion: { maxDepth: 4, noCascadeIn: false, noCascadeOut: false, cascadeOnly: false },
  audienceLayers: publicLayers,
};

export function validateRule(rule: CanonActivationRule) {
  if (!kernelValidators.canonActivationRule.check(rule) ||
    rule.inclusionGroup && rule.inclusionGroup.weight < 0 ||
    (["turns", "clock_duration"].includes(rule.persistence.kind) && !(Number(rule.persistence.value) > 0))) {
    invalid("Invalid activation rule.");
  }
}

// Only metadata from the exact editorial receipt may augment the winning v51 row.
export function revisions(sql: Db, s: WikiScope, predicate: SqlFragment = sql`true`, limit?:number) {
  const winners=sql`select distinct on (a.slug) a.*,l.hop from lineage l
      join rpe_v5.rpe_wiki_article a on a.branch_id=l.branch_id and a.world_id=${s.worldId} and a.state_seq<=l.cap
      where ${predicate} order by a.slug,l.hop desc,a.state_seq desc
      ${limit===undefined ? sql`` : sql`limit ${limit}`}`;
  const articles=sql`select w.*,r.receipt_id,r.literary_turn_seq,
    jsonb_strip_nulls(jsonb_build_object(
      'slug',w.slug,'title',w.title,'markdownTemplate',w.markdown_template,'nativeActivation',w.native_activation,
      'publicTitle',w.public_title,'publicSlug',w.public_slug,'epistemicTier',w.epistemic_tier,
      'tier2Subfacet',w.tier2_subfacet,'legacyTriggerFacet',w.legacy_trigger_facet,'retconFence',w.retcon_fence,'tier3Scope',w.tier3_scope,
      'needsPublicReview',w.needs_public_review,'entityId',w.entity_id,'collectionId',w.collection_id,
      'humanHandle',w.human_handle,'deleted',w.deleted,'layer',coalesce((r.after_slice->>'layer')::int,2),
      'parts',r.after_slice->'parts','membraneAcl',coalesce(r.after_slice->'membraneAcl',
        case when w.native_activation->'audienceLayers' ? 'public_cast' then '{"visibility":"public"}'::jsonb
        else '{"visibility":"secret"}'::jsonb end))) doc
    from winners w left join lateral (
      select receipt_id,after_slice,literary_turn_seq,reality_id,superseded_by_receipt_id from rpe_v5.rpe_kernel_receipt k
      where k.world_id=w.world_id and k.branch_id=w.branch_id
        and k.op_kind='wiki.article' and k.state_seq=w.state_seq
        and (k.after_slice->>'slug')=w.slug
      order by k.beat_index desc,k.receipt_id desc limit 1
    ) r on true where r.receipt_id is null or (r.reality_id=${s.realityId} and r.superseded_by_receipt_id is null)`;
  if (limit===undefined) return sql`with winners as (${winners}) ${articles}`;
  // The keyset advances over raw winners. A whole page can belong to
  // another reality or to disabled books. Never expose their contents.
  return sql`with winners as materialized (${winners})
    select k.slug as page_slug,a.* from winners k left join (${articles}) a on a.slug=k.slug`;
}

export function visibleText(sql: Db, v: Viewer) {
  return sql`case when doc ? 'parts' then (select coalesce(string_agg(f->>'text','' order by n),'')
    from jsonb_array_elements(doc->'parts') with ordinality p(f,n)
    where ${allowed(sql,effectiveTwinAcl(sql,sql`f->'acl'`,sql`f->>'twinHash'`),v)}
    and ${noHiddenTwin(sql, sql`f->'digests'`, v)}) else doc->>'markdownTemplate' end`;
}

export function names(sql:Db,v:Viewer) {
  return v.omniscient ? sql`slug,title,human_handle as handle` :
    sql`coalesce(public_slug,slug) as slug,coalesce(public_title,title) as title,
      case when public_slug is null and public_title is null then human_handle end as handle`;
}

// Also cover a title that became secret after the article was published.
export function safeNames(sql:Db, fields:SqlFragment) {
  return sql`not exists (select 1 from unnest(${fields}) field
    cross join lateral (values (field),(regexp_replace(field,'[-_]+',' ','g'))) n(name)
    where name is not null and (
    exists(select from twins h where h.norm_sha256=encode(sha256(convert_to(
      regexp_replace(regexp_replace(lower(name),'[[:space:]]+',' ','g'),'^[[:punct:] ]+|[[:punct:] ]+$','','g'),'UTF8')),'hex'))
    or exists(select from active_locks u,unnest(u.forbidden_resolution_claims) claim
      where claim<>'' and strpos(lower(name),lower(claim))>0)))`;
}
export function visibleDoc(sql: Db, v: Viewer) {
  return sql`not deleted and epistemic_tier<>'character_perspective' and ${visibleTier(sql,v)} and ${allowed(sql, sql`(doc->'membraneAcl')`, v)}
    ${v.omniscient ? sql`` : sql`and epistemic_tier<>'meta_secret' and not needs_public_review
      and native_activation->'audienceLayers' ? 'public_cast'
      and ${safeNames(sql,sql`array[coalesce(public_slug,slug),coalesce(public_title,title),
        case when public_title is null and public_slug is null then human_handle end]`)}`}`;
}

// CORE §8.3. A pause controls delivery, independently of the book switch,
// presence policy and editorial visibility. Older entries start unpaused.
export function entryEnabled(sql:Db) {
  return sql`(native_activation->>'paused' is distinct from 'true')`;
}

export type StoredArticle = Article & { nativeActivation:NativeCanonActivation; retconFence?:RetconFence };
export async function currentArticle(tx: Db, s: WikiScope, slug: string): Promise<StoredArticle | undefined> {
  const [row] = await tx`with ${lineage(tx, s, requireOwner(s, true))},
    latest as (${revisions(tx, s, tx`a.slug=${slug}`)})
    select doc - 'parts' as article from latest where not deleted limit 1`;
  return row?.article;
}

function validateTier(tier:string,scope?:Tier3SharedBeliefScope) {
  if (tier!=="shared_belief") {
    if (scope || !["objective_truth","meta_secret"].includes(tier)) invalid("Invalid Wiki tier or scope.");
    return;
  }
  if (!scope || !kernelValidators.tier3SharedBeliefScope.check(scope)) invalid("Choose the social origin of this belief.");
  for (const [axis,ids] of [["place",scope.placeIds],["collective",scope.collectiveIds],["origin_lens",scope.originLensIds]] as const)
    if ((scope.scopeKind===axis)!==!!ids?.length) invalid("Choose one social axis.");
}

async function syncArticleEdges(tx:TransactionSql,s:WikiScope,at:Stamp,slug:string,
  {parts,secrets}: Awaited<ReturnType<typeof parseMarkup>>) {
  const ref = "wiki:"+slug;
  const cut = lineage(tx,s,requireOwner(s,true),at.seq);
  const links = parts.flatMap(p=>p.links);
  await tx`with ${cut}, previous as (
    select distinct on (to_slug,section_anchor) to_slug,section_anchor,deleted
    from lineage l join rpe_v5.rpe_wiki_backlink b using(branch_id)
    where b.world_id=${s.worldId} and b.from_slug=${slug} and b.state_seq<=l.cap
    order by to_slug,section_anchor,l.hop desc,b.state_seq desc
  ), incoming as (
    select distinct target as to_slug,section as section_anchor
    from jsonb_to_recordset(${JSON.stringify(links)}::text::jsonb) x(target text,section text)
  )
  insert into rpe_v5.rpe_wiki_backlink(world_id,branch_id,from_slug,to_slug,section_anchor,state_seq,deleted)
    select ${s.worldId},${s.branchId},${slug},to_slug,section_anchor,${at.seq},n.to_slug is null
    from previous p full join incoming n using(to_slug,section_anchor) where n.to_slug is not null or not p.deleted
    on conflict(world_id,branch_id,from_slug,to_slug,section_anchor,state_seq) do update set deleted=excluded.deleted`;
  const records=secrets.map(({hash,acl})=>({hash,known:acl.knownSeatIds ?? [],
    hidden:acl.visibility==="public" || acl.knownSeatIds?.length ? acl.hiddenFromSeatIds ?? [] : []}));
  await tx`with ${cut}, incoming as (
    select hash as norm_sha256,known,hidden from jsonb_to_recordset(${JSON.stringify(records)}::text::jsonb)
      x(hash text,known text[],hidden text[])
  ) insert into rpe_v5.rpe_secret_twin_hash
    (world_id,branch_id,norm_sha256,state_seq,known_seat_ids,hidden_from_seat_ids,source_ref,deleted)
    select ${s.worldId},${s.branchId},norm_sha256,${at.seq},coalesce(known,'{}'),coalesce(hidden,'{}'),${ref},n.norm_sha256 is null
    from (select norm_sha256 from twin_sources where source_ref=${ref}) p full join incoming n using(norm_sha256)
    on conflict(world_id,branch_id,norm_sha256,source_ref,state_seq) do update set deleted=excluded.deleted,
      known_seat_ids=excluded.known_seat_ids,hidden_from_seat_ids=excluded.hidden_from_seat_ids`;
}

async function checkTitles(tx:TransactionSql,s:WikiScope,at:Stamp,a:Article,parsed:Awaited<ReturnType<typeof parseMarkup>>) {
  const fields=[a.title,a.slug,a.humanHandle,a.publicTitle,a.publicSlug];
  const candidates=new Map<string,string>();
  for (const name of fields) if (name) for (const value of [name,name.replace(/[-_]+/g," ")]) candidates.set(digest(value),value);
  const twins=await projectedTwins(tx,s,requireOwner(s,true),at.seq,candidates);
  const hashes=new Set(parsed.secrets.map(t=>t.hash));
  const values=[...candidates.values(),a.markdownTemplate];
  const locked=await tx`with ${lineage(tx,s,requireOwner(s,true),at.seq)}
    select value from unnest(${values}::text[]) value where exists (
      select 1 from active_locks u,unnest(u.forbidden_resolution_claims) claim
      where claim<>'' and strpos(lower(value),lower(claim))>0) limit ${values.length}`;
  const forbidden=new Set(locked.map(r=>r.value));
  if (forbidden.has(a.markdownTemplate))
    throw new WikiError(409,"protected_unknown_locked","Release the protected mystery first.");
  const unsafe=(name?:string)=>!!name && [name,name.replace(/[-_]+/g," ")].some(value=>
    hashes.has(digest(value)) || !twins.matches(value).next().done || forbidden.has(value));
  if (unsafe(a.publicTitle) || unsafe(a.publicSlug) || unsafe(a.humanHandle) ||
    unsafe(a.title) && !a.publicTitle || unsafe(a.slug) && !a.publicSlug)
    invalid("Choose a spoiler-safe public title, slug and handle.");
  const keys=[a.slug,a.humanHandle,a.publicSlug].filter((k):k is string=>!!k);
  const [collision]=await tx`with ${lineage(tx,s,requireOwner(s,true))},
    latest as (${revisions(tx,s,tx`a.slug<>${a.slug} and a.slug in (select slug from rpe_v5.rpe_wiki_article
      where world_id=${s.worldId} and array[slug,human_handle,public_slug] && ${keys}::text[])`)})
    select 1 from latest where not deleted and array[slug,human_handle,public_slug] && ${keys}::text[] limit 1`;
  if (collision) invalid("Handle already in use.");
}

export function bareSecret(acl?:MembraneAcl) {
  return acl?.visibility==="secret" && !acl.knownSeatIds?.length && !acl.hiddenFromSeatIds?.length;
}

// Stored articles carry the quarantine marker through unrelated edits.
export function validateReviewFacet(needsReview:boolean,facet?:Tier2BackstageSubfacet) {
  if (facet!==undefined && !tier2Subfacets.includes(facet)) invalid("Invalid Tier 2 subfacet.");
  if (needsReview && facet!==undefined && facet!=="unreviewed_import_quarantine")
    invalid("Complete public review before choosing a backstage category.");
}

// CORE §15.6. Never widen a migrated entry with unresolved publication directives.
export function reviewedText(title:string,text:string,retire:boolean) {
  const result=retire ? text.replace(/\{\{\s*outlet\s*::[^{}]+\}\}/gi,"")
    .replace(/<wi-exclude\b[^>]*>(?:(?!<\/?wi-exclude\b)[\s\S])*?<\/wi-exclude\s*>/gi,"") : text;
  if (/\{\{\s*outlet\s*::|<\/?wi-exclude\b/i.test(result))
    throw Object.assign(new Error("Remove or retire the legacy markup in “"+title+"” before clearing its review."),
      {code:"schema_invalid",status:400,details:{badRequest:true}});
  return result;
}

export async function writeArticle(tx: TransactionSql, s: WikiScope, at: Stamp, a: Article, deleted = false,
  createOnly = false, migrationAction?: "bind"|"retire"|"promote"|"undo") {
  rejectTimers(a);
  const before = await currentArticle(tx,s,a.slug);
  if (createOnly && before) throw new WikiError(409,"head_seq_conflict","Article already exists.");
  const undo=migrationAction==="undo";
  if (!undo && !deleted && (migrationAction==="retire" || migrationAction==="bind" && a.legacyTriggerFacet?.retired ||
    before?.needsPublicReview && a.needsPublicReview===false)) {
    const retire=!!migrationAction && !!a.legacyTriggerFacet?.retired;
    a={...a,markdownTemplate:reviewedText(a.title,a.markdownTemplate,retire)};
  }
  const tier=a.epistemicTier ?? "objective_truth";
  validateTier(tier,a.tier3Scope);
  if (!a.title.trim() || [a.slug,a.publicSlug,a.humanHandle].some(name=>name!=null &&
      (!name.trim() || name.startsWith("receipt:") || /[\n\[\]#|]/.test(name))) ||
      a.publicTitle!=null && !a.publicTitle.trim()) invalid("Invalid article name or handle.");
  if (!migrationAction && a.legacyTriggerFacet && !isDeepStrictEqual(a.legacyTriggerFacet,before?.legacyTriggerFacet))
    throw new TypeError("Invalid native authoring of legacy triggers.");
  const imported=createOnly && a.layer===1 && a.activationRule && !a.nativeActivation
    ? importedTriggers(a.activationRule) : undefined;
  const legacyTriggerFacet=undo?a.legacyTriggerFacet:imported?.legacyTriggerFacet ?? a.legacyTriggerFacet ?? before?.legacyTriggerFacet;
  if (legacyTriggerFacet && !kernelValidators.legacyTriggerFacetReadOnly.check(legacyTriggerFacet))
    throw new TypeError("Invalid migration facet.");
  if (!undo && (!legacyTriggerFacet || legacyTriggerFacet.retired && !imported && before?.markdownTemplate!==a.markdownTemplate) &&
    (hasOutlets(a.markdownTemplate) || /<wi-exclude\b/i.test(a.markdownTemplate)))
    throw new TypeError("Invalid legacy directive in native article.");
  if (a.nativeActivation?.customKeywordRule) await prepareRegex();
  const needsReview=a.needsPublicReview ?? before?.needsPublicReview ?? false;
  if (!undo) validateReviewFacet(needsReview,a.tier2Subfacet);
  const tier2Subfacet=undo ? a.tier2Subfacet : needsReview ? "unreviewed_import_quarantine" : tier==="meta_secret"
    ? a.tier2Subfacet ?? before?.tier2Subfacet ?? (imported ? "unreviewed_import_quarantine" : "locked_mystery_twist")
    : undefined;
  let nativeActivation=imported?.nativeActivation ?? nativeRule(a);
  if (!undo && nativeActivation.paused==null && before?.nativeActivation.paused)
    nativeActivation={...nativeActivation,paused:true};
  let acl=a.membraneAcl ?? before?.membraneAcl ?? publicAcl;
  if (undo && a.nativeActivation) {
    nativeActivation=a.nativeActivation;
  } else if (tier==="meta_secret" || needsReview) {
    const layers=nativeActivation.audienceLayers.filter(layer=>layer!=="public_cast");
    nativeActivation={...nativeActivation,audienceLayers:layers.includes("gm") && layers.includes("narrator")
      ? layers : ["company","gm","narrator"]};
    acl={visibility:"secret",knownSeatIds:acl.knownSeatIds ?? [],hiddenFromSeatIds:acl.hiddenFromSeatIds ?? []};
  } else {
    const widening=!before || before.epistemicTier==="meta_secret" || before.needsPublicReview ||
      !before.nativeActivation.audienceLayers.includes("public_cast");
    const requested=(a.nativeActivation ?? a.activationRule)?.audienceLayers;
    if (widening || !requested || publicLayers.every(layer=>requested.includes(layer)))
      nativeActivation={...nativeActivation,audienceLayers:publicLayers};
    if (nativeActivation.audienceLayers.includes("public_cast") && bareSecret(acl)) acl=publicAcl;
  }
  const old=before?.retconFence;
  const retract=deleted || a.retconFence===null;
  const retconFence=undo ? a.retconFence as RetconFence|undefined : retract && old ? {...old,retracted:true,revId:"retracted"} :
    !a.retconFence ? old : isDeepStrictEqual(old,a.retconFence) ? old : mintFence(a.retconFence,old);
  if (retconFence && tier!=="objective_truth") invalid("Only objective truth can carry a continuity change.");
  const markdownTemplate=deleted ? "" : a.markdownTemplate;
  const parsed=await parseMarkup(tx,s,at.seq,markdownTemplate,acl);
  await tx`select pg_advisory_xact_lock_shared(2,hashtext(${s.worldId}))`;
  await syncArticleEdges(tx,s,at,a.slug,parsed);
  if (!deleted) await checkTitles(tx,s,at,a,parsed);
  const layer=a.layer ?? (s.branchId==="main" || s.branchId===s.worldId+":main" ? 1 : 2);
  const doc={slug:a.slug,title:a.title,publicSlug:a.publicSlug,publicTitle:a.publicTitle,entityId:a.entityId,
    humanHandle:a.humanHandle,collectionId:a.collectionId,epistemicTier:tier,tier2Subfacet,tier3Scope:a.tier3Scope,
    needsPublicReview:needsReview,nativeActivation,legacyTriggerFacet,retconFence,
    markdownTemplate,layer,membraneAcl:acl,...parsed,deleted};
  const receiptId=await receipt(tx,s,at,"wiki.article",before ?? null,doc,a.entityId ? [a.entityId] : []);
  const [written]=await tx`insert into rpe_v5.rpe_wiki_article(world_id,branch_id,slug,state_seq,collection_id,epistemic_tier,title,
    public_title,public_slug,entity_id,human_handle,markdown_template,retcon_fence,tier3_scope,native_activation,
    legacy_trigger_facet,needs_public_review,tier2_subfacet,deleted,updated_at)
    values (${s.worldId},${s.branchId},${a.slug},${at.seq},${a.collectionId ?? null},${tier},${a.title},
      ${a.publicTitle ?? null},${a.publicSlug ?? null},${a.entityId ?? null},${a.humanHandle ?? null},${markdownTemplate},
      ${JSON.stringify(retconFence) ?? null}::text::jsonb,${JSON.stringify(a.tier3Scope) ?? null}::text::jsonb,
      ${JSON.stringify(nativeActivation)}::text::jsonb,${JSON.stringify(legacyTriggerFacet) ?? null}::text::jsonb,
      ${doc.needsPublicReview},${tier2Subfacet ?? null},${deleted},${at.now})
    on conflict(world_id,branch_id,slug,state_seq) do update set collection_id=excluded.collection_id,
      epistemic_tier=excluded.epistemic_tier,tier2_subfacet=excluded.tier2_subfacet,title=excluded.title,public_title=excluded.public_title,public_slug=excluded.public_slug,
      entity_id=excluded.entity_id,human_handle=excluded.human_handle,markdown_template=excluded.markdown_template,
      retcon_fence=excluded.retcon_fence,tier3_scope=excluded.tier3_scope,native_activation=excluded.native_activation,
      legacy_trigger_facet=excluded.legacy_trigger_facet,needs_public_review=excluded.needs_public_review,
      deleted=excluded.deleted,updated_at=excluded.updated_at
    returning (select head_turn_seq from rpe_v5.rpe_branch
      where world_id=${s.worldId} and branch_id=${s.branchId}) as head_turn_seq`;
  if (retconFence && retconFence.revId!==old?.revId) {
    await dirtyDigests(tx,s,at,retconFence);
    if (old && old.effectiveTurnSeq>retconFence.effectiveTurnSeq) await dirtyDigests(tx,s,at,old);
  }
  if (!deleted) {
    const rows=parsed.parts.length ? parsed.parts : [{acl,text:"",digests:[],twinHash:undefined}];
    const twins=await projectedTwins(tx,s,requireOwner(s,true),at.seq,new Map(rows.map(p=>[digest(p.text),p.text])));
    const publicName=a.publicTitle ?? a.title;
    await writeChunks(tx,rows.map((p,i)=>({
      chunkId:i ? undefined : receiptId,worldId:s.worldId,branchId:s.branchId,realityId:s.realityId,
      stateSeq:at.seq,literaryTurnSeq:Number(written.head_turn_seq),worldClockMs:at.clock,layer,sourceKind:"wiki",sourceId:a.slug,
      entityIds:a.entityId ? [a.entityId] : [],membraneAcl:{
        ...(tier==="meta_secret" || doc.needsPublicReview ? {visibility:"secret" as const,knownSeatIds:[]} : p.acl),
        ...(p.twinHash && {twinHash:p.twinHash}),
        digests:[...new Set([...p.digests,...Array.from(twins.matches(p.text),m=>m.record.normSha256)])],
      },
      titleOrHandle:publicName,bodyText:literal(p.text,false),
    })));
  }
  const lintWarnings=retconFence && !retconFence.retracted && containsClaim(markdownTemplate,retconFence.supersededClaim)
    ? ["The article still mentions the superseded claim."] : [];
  return { slug:a.slug,humanHandle:a.humanHandle,stateSeq:at.seq,turnSeq:at.seq,receiptId,retconFence,lintWarnings };
}
export async function upsertWikiArticle(sql: Db, s: WikiScope, a: Article & Edit) {
  return atomic(sql, async tx => {
    const at = await advance(tx, s, a);
    const result = await writeArticle(tx, s, at, a);
    if ((s.branchId === "main" || s.branchId === s.worldId + ":main") && a.layer !== 2) {
      await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now} where world_id=${s.worldId}`;
    }
    return result;
  });
}
export async function deleteWikiArticle(sql: Db, s: WikiScope, a: Edit & { slug: string }) {
  return atomic(sql, async tx => {
    const at = await advance(tx, s, a);
    const current = await currentArticle(tx, s, a.slug);
    if (!current) invalid("Unknown article.");
    if ((s.branchId === "main" || s.branchId === s.worldId + ":main") && current.layer === 1) {
      await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now} where world_id=${s.worldId}`;
    }
    return writeArticle(tx, s, at, current, true);
  });
}

export function unboundLegacy(native?:NativeCanonActivation,facet?:LegacyTriggerFacetReadOnly) {
  return !!facet?.readOnlyMigrationFacet && !facet.retired && !!native && !native.boundEntityIds.length &&
    native.presencePolicy==="when_connected_to_scene";
}
export async function worldBookDisclaimer(sql:Db,s:WikiScope,seq:number) {
  const path=".prompts/world-book-disclaimer.md";
  const base=await shipped(resolve(import.meta.dir,import.meta.url.endsWith(".ts") ? "../../../guidance" : "guidance"),path);
  const cut=await readCut(sql,{...s,asOfStateSeq:seq});
  const stamp=await resolveArtifact(sql,s.worldId,cut,path,base);
  if (stamp?.off || !stamp?.content.trim()) throw Error("Required World Book disclaimer unavailable");
  return stamp.content.trim();
}

// Apply the rank-zero gate at the winning cut, even to a public lens. Only
// the Boolean decision may leave SQL for a Cast caller.
export function suppressedLegacy(sql:Db,s:WikiScope) {
  return sql`(legacy_trigger_facet->>'readOnlyMigrationFacet'='true'
    and legacy_trigger_facet->>'retired' is distinct from 'true'
    and native_activation->>'presencePolicy'='when_connected_to_scene'
    and jsonb_array_length(native_activation->'boundEntityIds')=0
    and exists(select from (${fenceRows(sql,s)}) fence
      where nullif(fence.retcon_fence->>'supersededClaim','') is not null
        and strpos(${claimWords(sql,sql`latest.title||' '||latest.markdown_template||' '||
          coalesce(latest.legacy_trigger_facet->>'primaryKeys','')`)},
          ${claimWords(sql,sql`fence.retcon_fence->>'supersededClaim'`)})>0))`;
}
