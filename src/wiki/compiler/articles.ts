// CORE §§2.1, 4.4, 8.2–8.4. Immutable editorial receipts and their disposable current projections.
import type { Fragment as SqlFragment, TransactionSql } from "postgres";
import { kernelValidators, type CanonActivationRule } from "../../kernel/types";
import { writeChunks } from "../search";
import {
  advance, allowed, atomic, invalid, lineage, noHiddenTwin, receipt, requireOwner, WikiError,
  type Db, type Edit, type MembraneAcl, type Stamp, type Viewer, type WikiScope
} from "../search/scope";
import { literal, parseMarkup, publicAcl } from "./markup";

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

// Resolve shadowing before applying visibility. The primary key gives the latest editorial turn.
// At a historical cut (including a parent fork) walk back only for the requested article.
export function revisions(sql: Db, s: WikiScope, predicate: SqlFragment = sql`true`) {
  return sql`select distinct on (a.slug) a.slug,a.branch_id,r.receipt_id,r.turn_seq,r.after_slice doc,l.hop
    from lineage l join rpe_v5.rpe_wiki_article a on a.branch_id=l.branch_id and a.world_id=${s.worldId}
    cross join lateral (
      select receipt_id,turn_seq,after_slice from rpe_v5.rpe_kernel_receipt k
      where k.world_id=a.world_id and k.branch_id=a.branch_id and k.reality_id=${s.realityId}
        and k.op_kind='wiki.article' and k.turn_seq<=least(a.turn_seq,l.cap)
        and k.after_slice->>'slug'=a.slug and k.superseded_by_receipt_id is null
      order by k.turn_seq desc limit 1
    ) r where ${predicate}
    order by a.slug,l.hop desc,r.turn_seq desc`;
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
  const { parts, secrets } = parseMarkup(deleted ? "" : a.markdownTemplate, acl);
  const doc = {
    slug: a.slug, title: a.title, entityId: a.entityId, collectionId: a.collectionId,
    humanHandle: a.humanHandle, markdownTemplate: deleted ? "" : a.markdownTemplate, activationRule: rule,
    layer: a.layer ?? (s.branchId === "main" ? 1 : 2), membraneAcl: acl, parts, secrets, deleted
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
  if (parts.some(p => p.links.length)) {
    await tx`insert into rpe_v5.rpe_wiki_backlink (world_id,branch_id,from_slug,to_slug,section_anchor)
      select distinct ${s.worldId}::text,${s.branchId}::text,${a.slug}::text,e->>'target',e->>'section'
      from jsonb_array_elements(${JSON.stringify(parts.flatMap(p => p.links))}::text::jsonb) e`;
  }
  if (secrets.length) {
    // Duplicate marked prose inherits the intersection of grantees and union of exclusions.
    const hashes = new Map<string, { known?: readonly string[]; hidden: Set<string> }>();
    for (const { hash, acl } of secrets) {
      const prev = hashes.get(hash);
      const grant = acl.visibility === "public" ? undefined : acl.knownSeatIds ?? [];
      const known = !grant ? prev?.known : !prev?.known ? grant : grant.filter(id => prev.known!.includes(id));
      hashes.set(hash, { known, hidden: new Set([...(prev?.hidden ?? []), ...acl.hiddenFromSeatIds ?? []]) });
    }
    // No grantees after intersection means deny all (both arrays empty). Keeping exclusions
    // in that case would turn the restriction into an open hidden_from-only rule.
    const records = Array.from(hashes, ([hash, r]) => ({
      hash, known: r.known ?? [], hidden: r.known?.length === 0 ? [] : [...r.hidden]
    }));
    await tx`insert into rpe_v5.rpe_secret_twin_hash
      select ${s.worldId},${s.branchId},hash,known,hidden,${ref}
      from jsonb_to_recordset(${JSON.stringify(records)}::text::jsonb) r(hash text,known text[],hidden text[])`;
  }
  if (!deleted) {
    const rows = parts.length ? parts : [{ acl, text: "", digests: [] }];
    await writeChunks(tx, rows.map((p, i) => ({
      chunkId: i ? undefined : receiptId, worldId: s.worldId, branchId: s.branchId, realityId: s.realityId,
      turnSeq: at.seq, worldClockMs: at.clock, layer: doc.layer, sourceKind: "wiki", sourceId: a.slug,
      entityIds: a.entityId ? [a.entityId] : [], membraneAcl: { ...p.acl, digests: p.digests },
      titleOrHandle: [a.title, a.humanHandle].filter(Boolean).join(" "), bodyText: literal(p.text),
    })));
  }
  return { slug: a.slug, humanHandle: a.humanHandle, turnSeq: at.seq, receiptId };
}

export async function upsertWikiArticle(sql: Db, s: WikiScope, a: Article & Edit) {
  return atomic(sql, async tx => {
    const at = await advance(tx, s, a);
    const result = await writeArticle(tx, s, at, a);
    if (s.branchId === "main" && a.layer !== 2) {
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
    if (s.branchId === "main" && current.layer === 1) {
      await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now} where world_id=${s.worldId}`;
    }
    return writeArticle(tx, s, at, current, true);
  });
}
