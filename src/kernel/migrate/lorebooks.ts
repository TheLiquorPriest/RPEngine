// CORE §§9.2,13.1, API ch. 11 #10. Convert supplied world-book JSON locally.
// Both the current tables and the revision receipts are read by the Wiki compiler.
import { obj, opt, unknown } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import { AsyncDisposableHandle, defineAsyncOp } from "../../supervisor";
import { effective, json } from "../cow/read";
import { kernelValidators } from "../types";
import { edit, editKeys, journal } from "./edit";
import { parse, sha, type Doc, type Tx } from "./staging";

function keys(value: any): string[] {
  if (!value) return [];
  const items = Array.isArray(value) ? value : value.trim().startsWith("[") ? parse(value) : value.split(",");
  return items.map((s: string) => s.trim()).filter(Boolean);
}

function activation(entry: Doc) {
  const e = {...parse(entry.extensions || {}),...entry};
  const primaryKeys = keys(e.primaryKeys ?? e.keys ?? e.key);
  const secondaryKeys = keys(e.secondaryKeys ?? e.keysecondary ?? e.secondary_keys);
  const logic = e.secondaryLogic ?? e.selectiveLogic ?? e.selective_logic ?? "AND_ANY";
  const probability = Number(e.probability ?? 100), sticky = Number(e.sticky ?? 0);
  const outlet = e.outlet ?? e.outletName ?? e.content.match(/\{\{outlet::([^{}]+)\}\}/i)?.[1];
  const rule = {
    mode:e.disabled || e.enabled===false ? "manual" : e.constant ? "always_on" : primaryKeys.length ? "triggered" : "manual",
    primaryKeys,secondaryKeys,secondaryLogic:["AND_ANY","NOT_ALL","NOT_ANY","AND_ALL"][logic] ?? logic,
    caseSensitive:!!(e.caseSensitive ?? e.case_sensitive),wholeWord:!!(e.wholeWord ?? e.matchWholeWords ?? e.match_whole_words),
    scanDepthTurns:Number(e.scanDepthTurns ?? e.scanDepth ?? e.scan_depth ?? 4),
    probability:probability>1 ? probability/100 : probability,vectorSemanticEnabled:!!e.vectorized,
    persistence:{kind:sticky>0 ? "turns":"none",value:sticky || undefined,cooldownTurns:Number(e.cooldown ?? 0)},
    recursion:{maxDepth:4,noCascadeOut:!!e.preventRecursion,noCascadeIn:!!e.excludeRecursion,cascadeOnly:!!e.delayUntilRecursion},
    promptSlot:outlet ? "OUTLET:"+outlet : "ACTIVE_CANON",audienceLayers:["company","gm","narrator","public_cast"],
  };
  if (!kernelValidators.canonActivationRule.check(rule)) throw new Error("Invalid lorebook activation rule");
  return rule;
}

const digest = (s: string) => sha(Array.from(s,c => c.toLowerCase()).join("").replace(/\s+/gu," ")
  .replace(/^[\p{P} ]+|[\p{P} ]+$/gu,""));
const closed = {visibility:"secret",knownSeatIds:[] as string[],hiddenFromSeatIds:[] as string[]};
const open = {visibility:"public"};
type Gate = typeof closed;
type EditCut = Awaited<ReturnType<typeof edit>>;
async function audience(tx: Tx, c: EditCut, clauses: string | undefined): Promise<Gate> {
  if (!clauses) return closed;
  const knownSeatIds: string[] = [], hiddenFromSeatIds: string[] = [];
  for (const clause of clauses.split(";")) {
    const rule = /^(known\s+to|kept\s+from)\s+(.+)$/i.exec(clause.trim());
    if (!rule) return closed;
    const known = /^known/i.test(rule[1]);
    if (!known && /^everyone$/i.test(rule[2])) continue;
    for (const name of rule[2].split(",").map(v => v.trim())) {
      if (!name) return closed;
      const matches = await tx`SELECT entity_id FROM (${effective(tx,c)}) e WHERE NOT deleted AND kind='person'
        AND (entity_id=${name} OR lower(canonical_name)=lower(${name})) LIMIT 2`;
      if (matches.length!==1 || !/^[a-zA-Z0-9_@.:-]+$/.test(matches[0].entity_id)) return closed;
      (known ? knownSeatIds : hiddenFromSeatIds).push(matches[0].entity_id);
    }
  }
  return {visibility:knownSeatIds.length || !hiddenFromSeatIds.length ? "secret" : "public",knownSeatIds,hiddenFromSeatIds};
}
function opening(gate: Gate) {
  const attrs: string[] = [];
  if (gate.knownSeatIds.length) attrs.push(`known="${gate.knownSeatIds.join(",")}"`);
  if (gate.hiddenFromSeatIds.length) attrs.push(`hidden_from="${gate.hiddenFromSeatIds.join(",")}"`);
  // The grammar requires a nonempty attribute. The intersection of a seat
  // with its own exclusion is empty even after re-parsing the exported text.
  return "{{#secret "+(attrs.join(" ") || 'known="Keeper" hidden_from="Keeper"')+"}}";
}
async function markup(tx: Tx, c: EditCut, content: string) {
  const parts: Doc[] = [], secrets = new Map<string,Gate>();
  let markdown = "", cursor = 0;
  function append(text: string, secret?: Gate) {
    if (!text) return;
    const links = Array.from(text.matchAll(/\[\[([^\[\]#|\n]+)(?:#([^\[\]|\n]*))?(?:\|([^\[\]\n]*))?\]\]/gu),
      m => ({target:m[1].trim(),section:m[2]?.trim() ?? "",label:m[3]}));
    const digests = [...new Set([digest(text),...text.split(/\n\s*\n/u).filter(Boolean).map(digest)])];
    if (secret) for (const h of digests) {
      const prior = secrets.get(h);
      secrets.set(h,prior && JSON.stringify(prior)!==JSON.stringify(secret) ? closed : secret);
    }
    parts.push({text,acl:secret ?? open,digests,links});
    markdown += secret ? opening(secret)+text+"{{/secret}}" : text;
  }
  // Resolve only unique people in this branch. Malformed or unclosed tails stay closed.
  const start = /\{\{\s*(?:\/\/\s*secret\b|#secret\b)/ig;
  for (;;) {
    const m = start.exec(content);
    if (!m) break;
    append(content.slice(cursor,m.index));
    const end = content.indexOf("}}",start.lastIndex);
    const header = content.slice(start.lastIndex,end<0 ? undefined:end);
    if (end<0 || header.includes("{{") || /\\[{}]/.test(header)) {
      append(content.slice(start.lastIndex),closed);
      cursor = content.length;
      break;
    }
    const inline = /^\s*(?:\(([^{}\r\n]*)\))?\s*:\s*([\s\S]*)$/.exec(header);
    if (inline) {
      append(inline[2].trim(),await audience(tx,c,inline[1]));
      cursor = end+2;
    } else {
      const close = /\{\{\s*(?:\/secret|\/\/\s*(?:end\s*secret|\/secret))\s*\}\}/ig;
      close.lastIndex = end+2;
      const stop = close.exec(content);
      const body = content.slice(end+2,stop?.index);
      if (body.match(/\{\{\s*(?:#secret|\/\/\s*secret)/i)) throw new Error("Nested secret mark requires owner review");
      append((header.trim() && !m[0].includes("#") ? header.trim() : "")+body,closed);
      cursor = stop ? close.lastIndex : content.length;
    }
    start.lastIndex = cursor;
  }
  append(content.slice(cursor));
  if (Buffer.byteLength(markdown)>131072 || parts.length>512 || parts.reduce((n,p) => n+p.links.length,0)>512) {
    throw new Error("Lorebook article exceeds Wiki limits");
  }
  return {parts,secrets:[...secrets].map(([hash,acl]) => ({hash,acl})),markdownTemplate:markdown};
}

async function article(tx: Tx, c: Awaited<ReturnType<typeof edit>>, book: string, entry: Doc, fallback: string) {
  const {worldId:w,branchId:b} = c;
  const slug = String(entry.slug ?? entry.id ?? book+"-"+(entry.uid ?? fallback));
  if (!slug.trim() || /[\n\[\]#|]/.test(slug) || slug.startsWith("receipt:")) throw new Error("Invalid lorebook slug");
  const title = entry.title || entry.comment || entry.name || slug;
  const gate = await tx`SELECT 1 FROM rpe_v5.rpe_protected_unknown u,unnest(u.forbidden_resolution_claims) claim
    WHERE u.world_id=${w} AND (u.branch_id IS NULL OR u.branch_id=${b}) AND u.status='locked'
    AND claim<>'' AND strpos(lower(${entry.content}),lower(claim))>0 LIMIT 1`;
  if (gate.length) throw new Error("Protected unknown blocks lorebook import");
  const parsed = await markup(tx,c,entry.content), rule = activation(entry);
  const doc = {slug,title,collectionId:book,activationRule:rule,layer:2,membraneAcl:open,deleted:false,...parsed};
  const rid = await journal(tx,c,"wiki.article",null,doc);
  await tx`INSERT INTO rpe_v5.rpe_wiki_article
    (world_id,branch_id,slug,collection_id,title,markdown_template,activation_rule,turn_seq,updated_at)
    VALUES(${w},${b},${slug},${book},${title},${doc.markdownTemplate},${json(tx,rule)},${c.seq},${Date.now()})`;
  for (const {hash,acl} of parsed.secrets) {
    await tx`INSERT INTO rpe_v5.rpe_secret_twin_hash VALUES(${w},${b},${hash},${acl.knownSeatIds}::text[],${acl.hiddenFromSeatIds}::text[],${"wiki:"+slug})`;
  }
  for (const [i,p] of parsed.parts.entries()) {
    for (const link of p.links) await tx`INSERT INTO rpe_v5.rpe_wiki_backlink
      VALUES(${w},${b},${slug},${link.target},${link.section}) ON CONFLICT DO NOTHING`;
    await tx`INSERT INTO rpe_v5.rpe_search_chunk(chunk_id,world_id,branch_id,reality_id,turn_seq,world_clock_ms,
      layer,source_kind,source_id,membrane_acl,title_or_handle,body_text)
      VALUES(${i ? crypto.randomUUID():rid},${w},${b},${c.realityId},${c.seq},${c.clock},2,'wiki',${slug},
      ${json(tx,{...p.acl,digests:p.digests})},${title},${p.text.replace(/\{\{[^{}]*\}\}/g,"")})`;
  }
  return rid;
}

export const importLorebooksToWiki = defineAsyncOp({
  name:"importLorebooksToWiki",plane:"worker-terminal",moduleUrl:import.meta.url,
  timeoutMs:300_000,memoryBudgetMiB:512,maxInputBytes:16*1024*1024,
  inputSchema:obj({...editKeys,worldBook:opt(unknown()),lorebooks:opt(unknown())}),
  async fn(ctx,q) {
    const raw = parse(q.lorebooks ?? q.worldBook);
    const books: Doc[] = Array.isArray(raw) ? raw : [raw?.world_book ?? raw];
    if (!books.length || !books.every(b => b?.entries && typeof b.entries==="object")) throw new Error("Missing lorebook entries");
    await using pool = new AsyncDisposableHandle(createPostgresPool(q.connectionUrl,{max:1}),s => s.end({timeout:1}));
    return await pool.value.begin(async tx => {
      const c = await edit(tx,q), receipts: string[] = [];
      let articles = 0;
      for (const book of books) {
        const id = String(book.id ?? book.name), title = book.name ?? book.title ?? id;
        if (book.id==null && !book.name) throw new Error("Missing lorebook identity");
        const [record] = await tx`INSERT INTO rpe_v5.rpe_wiki_collection
          (world_id,branch_id,collection_id,title,enabled,activation_rule,updated_at)
          VALUES(${q.worldId},${q.branchId},${id},${title},${book.enabled!==false},'null'::jsonb,${Date.now()}) RETURNING *`;
        receipts.push(await journal(tx,c,"wiki.collection",null,{record}));
        for (const [index,entry] of Object.entries(book.entries as Record<string,Doc>)) {
          ctx.signal.throwIfAborted();
          if (typeof entry.content!=="string") throw new Error("Missing lorebook entry content");
          receipts.push(await article(tx,c,id,entry,index));
          articles++;
        }
      }
      return {collections:books.length,articles,receipts,headSeq:c.seq};
    });
  },
});
