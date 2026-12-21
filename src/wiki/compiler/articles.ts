// CORE §§2.1, 4.4, 8.2–8.4. Immutable editorial receipts and their disposable current projections.
import type { Fragment as SqlFragment, TransactionSql } from "postgres";
import { kernelValidators, type CanonActivationRule } from "../../kernel/types";
import { writeChunks } from "../search";
import {
  advance, allowed, atomic, invalid, lineage, noHiddenTwin, receipt, requireOwner, WikiError,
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
  activationRule?: CanonActivationRule;
  membraneAcl?: MembraneAcl;
  layer?: 1 | 2;
}
export const manualRule: CanonActivationRule = {
  mode: "manual", caseSensitive: false, wholeWord: false, scanDepthTurns: 4, probability: 1,
  vectorSemanticEnabled: false, persistence: { kind: "none" }, promptSlot: "ACTIVE_CANON",
  recursion: { maxDepth: 4, noCascadeIn: false, noCascadeOut: false, cascadeOnly: false },
  audienceLayers: ["company", "gm", "narrator", "public_cast"],
};

export function validateRule(rule: CanonActivationRule) {
  if (!kernelValidators.canonActivationRule.check(rule) ||
    rule.inclusionGroup && rule.inclusionGroup.weight < 0 ||
    (["turns", "clock_duration"].includes(rule.persistence.kind) && !(Number(rule.persistence.value) > 0))) {
    invalid("Invalid activation rule.");
  }
}

// Select the latest article at each frozen state cut before applying the
// membrane. Only an exact editorial receipt may supply parts and grants.
export function revisions(sql: Db, s: WikiScope, predicate: SqlFragment = sql`true`) {
  return sql`select w.slug,w.branch_id,r.receipt_id,w.state_seq,w.state_seq as turn_seq,
    w.title,w.native_activation,w.hop,
    coalesce(r.after_slice,'{}'::jsonb) || jsonb_build_object(
      'slug',w.slug,'title',w.title,'markdownTemplate',w.markdown_template,'activationRule',w.native_activation,
      'entityId',w.entity_id,'collectionId',w.collection_id,'humanHandle',w.human_handle,'deleted',w.deleted,
      'membraneAcl',coalesce(r.after_slice->'membraneAcl','{"visibility":"secret"}'::jsonb)) doc
    from (
      select distinct on (a.slug) a.*,l.hop from lineage l
      join (select h.*,h.state_seq as turn_seq from rpe_v5.rpe_wiki_article h) a
        on a.branch_id=l.branch_id and a.world_id=${s.worldId} and a.state_seq<=l.cap
      where ${predicate} order by a.slug,l.hop desc,a.state_seq desc
    ) w left join lateral (
      select receipt_id,after_slice from rpe_v5.rpe_kernel_receipt k
      where k.world_id=w.world_id and k.branch_id=w.branch_id and k.reality_id=${s.realityId}
        and k.op_kind='wiki.article' and k.state_seq=w.state_seq
        and k.after_slice->>'slug'=w.slug and k.superseded_by_receipt_id is null
      order by k.beat_index desc,k.receipt_id desc limit 1
    ) r on true`;
}

export function visibleText(sql: Db, v: Viewer) {
  return sql`(select coalesce(string_agg(f->>'text','' order by n),'')
    from jsonb_array_elements(doc->'parts') with ordinality p(f,n)
    where ${allowed(sql, sql`(f->'acl')`, v)}
    and ${noHiddenTwin(sql, sql`f->'digests'`, v)})`;
}

export function visibleDoc(sql: Db, v: Viewer) {
  return sql`not coalesce((doc->>'deleted')::boolean,false) and ${allowed(sql, sql`(doc->'membraneAcl')`, v)}`;
}

export async function currentArticle(tx: Db, s: WikiScope, slug: string): Promise<Article | undefined> {
  const [row] = await tx`with ${lineage(tx, s, requireOwner(s, true))},
    latest as (${revisions(tx, s, tx`a.slug=${slug}`)})
    select doc - 'parts' - 'secrets' as article from latest where not coalesce((doc->>'deleted')::boolean,false) limit 1`;
  return row?.article;
}

export async function writeArticle(tx: TransactionSql, s: WikiScope, at: Stamp, a: Article, deleted = false,
  createOnly = false) {
  const rule = a.activationRule ?? manualRule, acl = a.membraneAcl ?? publicAcl;
  validateRule(rule);
  if (a.slug.startsWith("receipt:") || !a.slug.trim() || !a.title.trim() || /[\n\[\]#|]/.test(a.slug) || /[\n\[\]#|]/.test(a.humanHandle ?? "")) {
    invalid("Invalid article name or handle.");
  }
  const before = await currentArticle(tx, s, a.slug);
  if (createOnly && before) throw new WikiError(409, "head_seq_conflict", "Article already exists.");
  if (a.humanHandle) {
    const [collision] = await tx`with ${lineage(tx, s, requireOwner(s, true))}
      select 1 from lineage l join rpe_v5.rpe_wiki_article w on w.branch_id=l.branch_id
      where w.world_id=${s.worldId} and w.slug<>${a.slug} and w.human_handle=${a.humanHandle}
        and w.turn_seq<=l.cap limit 1`;
    if (collision) invalid("Handle already in use.");
  }
  const { parts, secrets } = await parseMarkup(tx, s, at.seq, deleted ? "" : a.markdownTemplate, acl);
  const doc = {
    slug: a.slug, title: a.title, entityId: a.entityId, collectionId: a.collectionId,
    humanHandle: a.humanHandle, markdownTemplate: deleted ? "" : a.markdownTemplate, activationRule: rule,
    layer: a.layer ?? ((s.branchId === "main" || s.branchId === s.worldId + ":main") ? 1 : 2), membraneAcl: acl, parts, secrets, deleted
  };
  if (!deleted) {
    const [locked] = await tx`select 1 from rpe_v5.rpe_protected_unknown u,
      unnest(u.forbidden_resolution_claims) claim where u.world_id=${s.worldId}
      and (u.branch_id is null or u.branch_id=${s.branchId}) and u.status='locked'
      and claim<>'' and strpos(lower(${a.markdownTemplate}),lower(claim))>0 limit 1`;
    if (locked) throw new WikiError(409, "protected_unknown_locked", "Release the protected mystery first.");
  }
  const receiptId = await receipt(tx, s, at, "wiki.article", before ?? null, doc, a.entityId ? [a.entityId] : []);
  await tx`insert into rpe_v5.rpe_wiki_article (world_id,branch_id,slug,collection_id,title,entity_id,
    human_handle,markdown_template,activation_rule,turn_seq,updated_at)
    values (${s.worldId},${s.branchId},${a.slug},${a.collectionId ?? null},${a.title},${a.entityId ?? null},
      ${deleted ? null : a.humanHandle ?? null},${doc.markdownTemplate},${JSON.stringify(rule)}::text::jsonb,${at.seq},${at.now})
    on conflict(world_id,branch_id,slug) do update set collection_id=excluded.collection_id,title=excluded.title,
      entity_id=excluded.entity_id,human_handle=excluded.human_handle,markdown_template=excluded.markdown_template,
      activation_rule=excluded.activation_rule,turn_seq=excluded.turn_seq,updated_at=excluded.updated_at`;
  const ref = `wiki:${a.slug}`;
  await tx`delete from rpe_v5.rpe_wiki_backlink where world_id=${s.worldId} and branch_id=${s.branchId}
    and from_slug=${a.slug}`;
  await tx`delete from rpe_v5.rpe_secret_twin_hash where world_id=${s.worldId} and branch_id=${s.branchId}
    and source_ref=${ref}`;
  const links = parts.flatMap(p => p.links);
  if (links.length) {
    await tx`insert into rpe_v5.rpe_wiki_backlink (world_id,branch_id,from_slug,to_slug,section_anchor)
      select distinct ${s.worldId}::text,${s.branchId}::text,${a.slug}::text,e->>'target',e->>'section'
      from jsonb_array_elements(${JSON.stringify(links)}::text::jsonb) e limit ${links.length}`;
  }
  if (secrets.length) {
    // SecretTwinIndex has already intersected all gates for each digest and source.
    const records = secrets.map(({ hash, acl }) => ({
      hash, known: acl.knownSeatIds ?? [], hidden: acl.visibility === "public" || acl.knownSeatIds?.length
        ? acl.hiddenFromSeatIds ?? [] : [],
    }));
    await tx`insert into rpe_v5.rpe_secret_twin_hash
      select ${s.worldId},${s.branchId},hash,known,hidden,${ref}
      from jsonb_to_recordset(${JSON.stringify(records)}::text::jsonb) r(hash text,known text[],hidden text[])
      limit ${records.length}`;
  }
  if (!deleted) {
    const rows = parts.length ? parts : [{ acl, text: "", digests: [] }];
    const twins = await projectedTwins(tx, s, requireOwner(s, true), at.seq,
      new Map(rows.map(p => [digest(p.text), p.text])));
    await writeChunks(tx, rows.map((p, i) => ({
      chunkId: i ? undefined : receiptId, worldId: s.worldId, branchId: s.branchId, realityId: s.realityId,
      stateSeq: at.seq, literaryTurnSeq:at.literaryTurnSeq, worldClockMs: at.clock, layer: doc.layer, sourceKind: "wiki", sourceId: a.slug,
      entityIds: a.entityId ? [a.entityId] : [], membraneAcl: {
        ...p.acl, digests: [...new Set([...p.digests, ...Array.from(twins.matches(p.text), m => m.record.normSha256)])],
      },
      titleOrHandle: [a.title, a.humanHandle].filter(Boolean).join(" "), bodyText: literal(p.text),
    })));
  }
  return { slug: a.slug, humanHandle: a.humanHandle, turnSeq: at.seq, receiptId };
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
