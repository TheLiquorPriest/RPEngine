// CORE §8.4.1 and UX §7.4. Immutable built-ins and owner-defined dossier layouts.
// Linked section keys are resolved only after reserving the entire handle sequence.
import {
  advance, atomic, invalid, missing, pageSize, receipt, requireOwner, type Db, type Edit,
  type MembraneAcl, type WikiScope
} from "../search/scope";
import { lineage } from "../search/scope";
import { shelf } from "../modules";
import { writeArticle } from "../compiler/articles";

export interface Section {
  key: string;
  title: string;
  markdown: string;
  links: readonly string[];
}
export interface WikiTemplate {
  templateId: string;
  title: string;
  articles: readonly Section[];
}
function dossier(templateId: string, title: string, sections: string[]): WikiTemplate {
  const keys = sections.map(n => n.toLowerCase().replaceAll(" ", "-"));
  return {
    templateId, title, articles: sections.map((name, i) => ({
      key: keys[i], title: name, markdown: "## " + name,
      links: i ? [keys[0], ...(i + 1 < keys.length ? [keys[i + 1]] : [])] : keys.slice(1),
    }))
  };
}
const builtins = [
  dossier("estate", "7-Section Estate Dossier", ["Estate", "Grounds", "Main House", "Household", "Outbuildings", "Tenancies", "History"]),
  dossier("building", "Multi-Floor Building Bible", ["Building", "Cellar", "Ground Floor", "Upper Floor", "Roof", "Access"]),
  dossier("holding", "Holding Company & Lease Pack", ["Company", "Ownership", "Holdings", "Leases", "Obligations"]),
];
function validate(t: WikiTemplate) {
  const keys = new Set(t.articles.map(a => a.key));
  if (!t.templateId || !t.title || !keys.size || keys.size !== t.articles.length ||
    t.articles.some(a => !a.key || !a.title || a.links.some(key => !keys.has(key)))) invalid("Invalid dossier sections.");
}

export async function listWikiTemplates(sql: Db, s: WikiScope, after = "", limit = 50) {
  requireOwner(s);
  const custom = await sql<WikiTemplate[]>`with ${lineage(sql,s,requireOwner(s))} select template_id as "templateId",title,articles
    from (${shelf(sql,s,"template")}) t where true
    and template_id>${after} order by template_id limit ${pageSize(limit)}`;
  return [...builtins.filter(t => t.templateId > after).map(t => structuredClone(t)), ...custom]
    .sort((a, b) => a.templateId < b.templateId ? -1 : 1).slice(0, limit);
}
export async function getWikiTemplate(sql: Db, s: WikiScope, templateId: string) {
  requireOwner(s);
  const builtin = builtins.find(t => t.templateId === templateId);
  if (builtin) return structuredClone(builtin);
  const [found] = await sql<WikiTemplate[]>`with ${lineage(sql,s,requireOwner(s))} select template_id as "templateId",title,articles
    from (${shelf(sql,s,"template")}) t where true and template_id=${templateId} limit 1`;
  return found ?? missing();
}
export async function upsertWikiTemplate(sql: Db, s: WikiScope, t: WikiTemplate) {
  requireOwner(s);
  validate(t);
  if (builtins.some(b => b.templateId === t.templateId)) invalid("Built-in dossier names are reserved.");
  return saveTemplate(sql,s,t,false);
}
async function saveTemplate(sql: Db, s: WikiScope, t: WikiTemplate, deleted: boolean) {
  return atomic(sql, async tx => {
    const at = await advance(tx,s,{});
    if (deleted) await getWikiTemplate(tx,s,t.templateId);
    await tx`insert into rpe_v5.rpe_wiki_template (world_id,branch_id,template_id,title,articles,updated_at,state_seq,deleted)
      values (${s.worldId},${s.branchId},${t.templateId},${t.title},${JSON.stringify(t.articles)}::text::jsonb,${at.now},${at.seq},${deleted})`;
    return t;
  });
}
export async function deleteWikiTemplate(sql: Db, s: WikiScope, templateId: string) {
  if (builtins.some(b => b.templateId === templateId)) invalid("Built-in dossier names are reserved.");
  await saveTemplate(sql,s,await getWikiTemplate(sql,s,templateId),true);
  return templateId;
}

export interface StampTemplate extends Edit {
  templateId: string;
  slugPrefix: string;
  title: string;
  handlePrefix: string;
  firstNumber?: number;
  entityId: string;
  entityBindings?: Readonly<Record<string, string>>;
  collectionId?: string;
  membraneAcl?: MembraneAcl;
}
export function instantiateWikiTemplate(sql: Db, s: WikiScope, input: StampTemplate) {
  return atomic(sql, async tx => {
    const at = await advance(tx, s, input);
    const t = await getWikiTemplate(tx, s, input.templateId);
    validate(t);
    const handles = new Map(t.articles.map((a, i) => [a.key, input.handlePrefix +
      String((input.firstNumber ?? 1) + i).padStart(2, "0")]));
    const articles = [];
    for (const section of t.articles) {
      const slug = input.slugPrefix + "-" + section.key;
      const links = section.links.map(key => "[[" + handles.get(key) + "]]").join(" · ");
      articles.push(await writeArticle(tx, s, at, {
        slug, title: input.title + " · " + section.title, humanHandle: handles.get(section.key),
        entityId: input.entityBindings?.[section.key] ?? input.entityId, collectionId: input.collectionId,
        markdownTemplate: [section.markdown, links].filter(Boolean).join("\n\n"), membraneAcl: input.membraneAcl,
      }, false, true));
    }
    if (s.branchId === "main" || s.branchId === s.worldId + ":main") await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now}
      where world_id=${s.worldId}`;
    await receipt(tx, s, at, "wiki.template", null, { templateId: t.templateId, articles }, [input.entityId]);
    return { articles, turnSeq: at.seq };
  });
}
