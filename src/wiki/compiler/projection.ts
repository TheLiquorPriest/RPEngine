// CORE §§4.1–4.4, 8.2 and API §§6, 8. Collect the references in the AST first.
// PostgreSQL reads a bounded batch per expansion depth. Evaluation itself stays synchronous.
import { blueprintRows } from "../../kernel/cow/projections";
import { readCut } from "../../kernel/cow/read";
import { resolveKnownName } from "../../kernel/entities";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import { derivePronouns, kernelValidators, normalizeCharacterGender } from "../../kernel/types";
import {
  MAX_AST_NODES, MAX_DEPTH, MAX_EXPANDED_BYTES, MAX_WIKI_DEPTH,
  type MacroEvalContext, type MacroResolver, type Predicate, type TemplateNode,
} from "../../macros";
import { compileMacro } from "../../macros/parser/cache";
import { normalizeSecretText, secretDigest, SecretTwinIndex } from "../../macros/secrets/twins";
import { omniscient } from "../../macros/evaluator/context";
import { formatMacroValue } from "../../macros/evaluator/render";
import { allowed, effectiveTwinAcl, invalid, lineage, noHiddenTwin, type Db, type Viewer, type WikiScope } from "../search/scope";
import { expandLegacyOutlets, outletKeys } from "../activation/rules";
import { entryEnabled, revisions, safeNames, visibleDoc, visibleText } from "./articles";

export function macroContext(s: WikiScope, v: Viewer, seq: number, site: string): MacroEvalContext {
  return {
    worldId: s.worldId, branchId: s.branchId, realityId: s.realityId, asOfTurnSeq: seq,
    viewerSeatId: v.seat.replace(/^(character|ensemble|understudy):/,""), viewerRole: v.omniscient ? "owner" : s.principal.principalKind,
    veilState: v.omniscient ? "open" : "down", surface: "wiki", outputEncoding: "plain_text",
    prngSeed: deriveDeterministicSeed(s.branchId, seq, site), maxDepth: MAX_DEPTH,
    maxWikiTransclusionDepth: MAX_WIKI_DEPTH, maxExpandedBytes: MAX_EXPANDED_BYTES,
  };
}

export function entities(sql: Db, s: WikiScope, refs?: string[]) {
  return sql`select distinct on (entity_id) r.* from lineage l join rpe_v5.rpe_entity_rev r
    on r.branch_id=l.branch_id and r.state_seq<=l.cap where world_id=${s.worldId} and reality_id=${s.realityId}
    ${refs ? sql`and entity_id in (select e.entity_id from lineage k join rpe_v5.rpe_entity_rev e
      on e.branch_id=k.branch_id and e.state_seq<=k.cap where e.world_id=${s.worldId} and e.reality_id=${s.realityId}
        and (e.entity_id=any(${refs}::text[]) or e.canonical_name=any(${refs}::text[]) or e.human_handle=any(${refs}::text[])))` : sql``}
    order by entity_id,hop desc,state_seq desc`;
}

function section(body: string, heading?: string) {
  if (!heading) return body;
  let start = -1, level = 0;
  for (const m of body.matchAll(/^(#{1,6})[ \t]+(.+)$/gm)) {
    if (start >= 0 && m[1].length <= level) return body.slice(start, m.index).trim();
    if (start < 0 && m[2].trim().toLowerCase() === heading.trim().toLowerCase()) {
      start = m.index + m[0].length;
      level = m[1].length;
    }
  }
  if (start >= 0) return body.slice(start).trim();
}

export async function projectedTwins(sql: Db, s: WikiScope, v: Viewer, seq: number, candidates: Map<string, string>) {
  const cut = lineage(sql, s, v, seq);
  const secretTwins = new SecretTwinIndex();
  if (candidates.size) {
    // Whole-fragment and paragraph digests also cover non-Wiki sources. For inline
    // copies, use the simple-text GIN index to find marked passages in this cut,
    // then verify the digest before admitting any plaintext to the local matcher.
    const corpus = normalizeSecretText([...candidates.values()].join("\n"));
    const rows = await sql`with ${cut}, needles as (
        select to_tsquery('simple',string_agg(quote_literal(word),' | ')) terms from
          unnest(tsvector_to_array(to_tsvector('simple',${corpus}))) word where exists(select 1 from twins)
      ), pasted as (
        select distinct c.membrane_acl->'digests'->>0 digest,c.body_text
        from lineage l join rpe_v5.rpe_search_chunk c on c.branch_id=l.branch_id and c.state_seq<=l.cap
        where c.world_id=${s.worldId} and c.reality_id=${s.realityId} and c.source_kind='wiki'
          and c.tsv_simple @@ (select terms from needles)
          and strpos(${corpus},btrim(regexp_replace(lower(c.body_text),'[[:space:]]+',' ','g'))) > 0
      ) select h.*,p.body_text from twins h left join pasted p on p.digest=h.norm_sha256
      where p.digest is not null or h.norm_sha256=any(${[...candidates.keys()]}::text[]) limit 201`;
    if (rows.length > 200) invalid("Too many marked sources.");
    for (const row of rows) {
      const text = candidates.get(row.norm_sha256) ?? row.body_text;
      if (secretDigest(text) === row.norm_sha256) secretTwins.register(text, {
        sourceRef: "", knownSeatIds: row.known_seat_ids, hiddenFromSeatIds: row.hidden_from_seat_ids,
      });
    }
    secretTwins.prepare();
  }
  return secretTwins;
}

// An explicit migration preview looks up only active read-only providers. Build
// each audience's graph from its own visible fragments before following links.
export function outletProvider(sql:Db) {
  return sql`${entryEnabled(sql)} and legacy_trigger_facet->>'readOnlyMigrationFacet'='true' and legacy_trigger_facet->>'retired'='false'
    and (legacy_trigger_facet->>'fallbackOnlyWhenUnbound'<>'true' or jsonb_array_length(native_activation->'boundEntityIds')=0)
    and legacy_trigger_facet->>'outletName'<>''`;
}
async function legacyPreview(sql:Db,s:WikiScope,v:Viewer,seq:number,templates:string[]) {
  const roots=templates.flatMap(outletKeys);
  const providers=new Map<string,string>();
  let keys=[...new Set(roots)];
  for (let depth=0;keys.length && depth<5;depth++) {
    const rows=await sql`with ${lineage(sql,s,v,seq)}, latest as (${revisions(sql,s)})
      select legacy_trigger_facet->>'outletName' as name,${visibleText(sql,v)} body
      from latest where ${visibleDoc(sql,v)} and ${outletProvider(sql)}
        and legacy_trigger_facet->>'outletName'=any(${keys}::text[]) order by slug limit 201`;
    if (rows.length>200) invalid("Too many outlet providers.");
    for (const row of rows) providers.set(row.name,[providers.get(row.name),row.body].filter(Boolean).join("\n"));
    keys=[...new Set(rows.flatMap(row=>outletKeys(row.body)).filter(k=>!providers.has(k)))];
  }
  const resolved=new Map<string,string>();
  for (const key of roots) if (providers.has(key))
    resolved.set(key,expandLegacyOutlets(providers.get(key)!,providers,1));
  return resolved;
}

type Row = Record<string, any>;
export async function projection(sql: Db, s: WikiScope, v: Viewer, seq: number, templates: string[],
  seats: string[] = [v.seat], navigation = false,allowLegacyOutlets=false): Promise<MacroResolver> {
  const ids = new Set(seats.filter(Boolean)), refs = new Set<string>(), paths = new Set<string>();
  const candidates = new Map<string, string>(), docs = new Map<string, Map<string | null, Row>>();
  const lenses = new Map<string | null, Viewer>(seats.map(id => { const seat=id.replace(/^(character|ensemble|understudy):/,""); return [seat, { seat, omniscient: false }]; }));
  for (const seat of lenses.keys()) if (seat) ids.add(seat);
  if (v.omniscient) lenses.set(null, v);
  let clockNeeded = false;
  const candidate = (text: string) => {
    if (text.trim()) candidates.set(secretDigest(text), text);
  };
  function predicate(p: Predicate) {
    if (p.kind === "binary") { predicate(p.left); predicate(p.right); }
    else if ("operand" in p) predicate(p.operand);
    else if ("args" in p) ids.add(p.args[0]);
    else if (p.kind === "path") paths.add(p.path);
  }
  function collect(nodes: readonly TemplateNode[], source: string) {
    for (const n of nodes) {
      if (n.kind === "if") { predicate(n.predicate); collect(n.yes, source); collect(n.no, source); }
      if (n.kind === "secret") {
        for (const id of [...n.known, ...n.hiddenFrom]) ids.add(id);
        candidate(source.slice(n.bodyRange.start, n.bodyRange.end));
        collect(n.body, source);
      }
      if (n.kind === "text") {
        candidate(n.value);
        for (const line of n.value.split(/\n\s*\n/u)) candidate(line);
      }
      if (n.kind !== "expression") continue;
      const e = n.expr;
      if (e.kind === "wiki") {
        if (navigation && e.kind === "wiki" && source.startsWith("[[", n.start) &&
          (e.label !== undefined || !e.key.includes("#"))) continue;
        refs.add(e.key);
      } else if (e.kind === "call") {
        if (e.name === "clock") clockNeeded = true;
        else ids.add(e.args[0]);
      } else if (e.kind === "path") paths.add(e.path);
    }
  }
  const cut = lineage(sql, s, v, seq);
  const seen = new Set<string>();
  const outlets=new Map<string|null,Map<string,string>>();
  let frontier = [...templates], projectedBytes = 0;
  if (allowLegacyOutlets) {
    for (const [id,lens] of lenses) {
      const providers=await legacyPreview(sql,s,lens,seq,templates);
      outlets.set(id,providers);
      frontier.push(...providers.values());
    }
  }
  for (let depth = 0; depth <= MAX_DEPTH; depth++) {
    for (const text of frontier) {
      candidate(text);
      collect(compileMacro(text).nodes, text);
    }
    const keys = [...refs].filter(key => !seen.has(key));
    if (!keys.length || depth === MAX_DEPTH) break;
    if (refs.size > MAX_AST_NODES) invalid("Too many Wiki references.");
    const names = [...new Set(keys.map(k => k.split("#")[0]))];
    const rows = await sql`with ${cut}, matches as (
        select a.slug from lineage l join rpe_v5.rpe_wiki_article a on a.branch_id=l.branch_id
        where a.world_id=${s.worldId} and (a.slug=any(${names}::text[]) or a.title=any(${names}::text[])
          or a.human_handle=any(${names}::text[]) or a.public_slug=any(${names}::text[]) or a.public_title=any(${names}::text[]))
          and a.state_seq<=l.cap
      ), latest as (${revisions(sql, s, sql`a.slug in (select slug from matches)`)})
      select slug,title,human_handle handle,public_slug,public_title,epistemic_tier,needs_public_review,
        ${safeNames(sql,sql`array[coalesce(public_slug,slug),coalesce(public_title,title),
          case when public_title is null and public_slug is null then human_handle end]`)} as safe,
        native_activation,doc->'membraneAcl' acl, markdown_template,doc ? 'parts' as has_parts,
        (select jsonb_agg(jsonb_build_object('text',f->>'text','acl',gate) order by n)
         from jsonb_array_elements(doc->'parts') with ordinality p(f,n)
         cross join lateral (select ${effectiveTwinAcl(sql,sql`f->'acl'`,sql`f->>'twinHash'`)} gate) g
         where ${allowed(sql,sql`gate`,v)} and ${noHiddenTwin(sql, sql`f->'digests'`, v)}) parts
      from latest where ${visibleDoc(sql, v)}
      and (slug=any(${names}::text[]) or doc->>'title'=any(${names}::text[]) or doc->>'humanHandle'=any(${names}::text[])
        or public_slug=any(${names}::text[]) or public_title=any(${names}::text[]))
      order by slug limit 201`;
    if (rows.length > 200) invalid("Too many Wiki references.");
    frontier = [];
    for (const key of keys) {
      seen.add(key);
      const [name, heading] = key.split("#");
      // Strip gated ranges before looking for headings. A heading inside a secret must
      // never cut away the opening marker or terminate the preceding visible section.
      const bySeat = new Map<string | null, Row>(), bodies = new Set<string>();
      for (const [id, lens] of lenses) {
        const visible = rows.filter(r => permits(r.acl,lens) && (lens.omniscient ||
          r.safe && r.epistemic_tier!=="meta_secret" && !r.needs_public_review && r.native_activation.audienceLayers?.includes("public_cast")))
          .map(r=>lens.omniscient ? r : {...r,title:r.public_title ?? r.title,slug:r.public_slug ?? r.slug,
            handle:r.public_title || r.public_slug ? null : r.handle});
        const choices = visible.filter(r => name === r.handle || name === r.title);
        const row = visible.find(r => r.slug === name) ?? (choices.length === 1 ? choices[0] : undefined);
        if (!row) continue;
        const text = !row.has_parts ? row.markdown_template : (row.parts ?? []).filter((p: Row) => permits(p.acl, lens)).map((p: Row) => p.text).join("");
        const body = section(text, heading);
        if (body == null) continue;
        bySeat.set(id, { slug: row.slug, body });
        bodies.add(body);
      }
      for (const body of bodies) {
        projectedBytes += Buffer.byteLength(body);
        if (projectedBytes > MAX_EXPANDED_BYTES * lenses.size) invalid("Wiki expansion is too large.");
        frontier.push(body);
      }
      docs.set(key, bySeat);
    }
  }
  for (const path of paths) {
    const [ref, field] = path.split(".");
    if ((field === "gender" || field === "pronouns") && ref !== "self" && ref !== "pov") ids.add(ref);
  }
  const worldNeeded = clockNeeded || [...paths].some(p => p.startsWith("world.") || p === "clock") || ids.size;
  const bp = [...paths].map(p => p.split(".")).filter(p => p[0] === "bp" && p.length === 4 && p[3] !== "membraneAcl");
  const snapshot = bp.length ? await readCut(sql,{...s,asOfStateSeq:seq}) : undefined;
  const [people, world, components] = await Promise.all([
    ids.size ? sql`with ${cut}, snapshot as (${entities(sql, s, [...ids])})
      select * from snapshot where not deleted limit 201` : [],
    worldNeeded ? sql`with ${cut} select w.title,case when b.head_seq<=${seq} then r.clock_epoch_ms
       else coalesce((select k.world_clock_ms from lineage l join rpe_v5.rpe_kernel_receipt k
         on k.branch_id=l.branch_id and k.state_seq<=l.cap where k.world_id=w.world_id and k.reality_id=r.reality_id
         order by hop desc,k.state_seq desc limit 1),0) end as clock
       from branches b join rpe_v5.rpe_world w using(world_id) join rpe_v5.rpe_reality r using(world_id,branch_id)
       where r.reality_id=${s.realityId} limit 1` : [],
    snapshot ? sql`with current as (select c.*
      from (${blueprintRows(sql,snapshot,"component")}) c
      where world_id=${s.worldId} and reality_id=${s.realityId}
        and (blueprint_id,component_id) in (select * from unnest(
          ${bp.map(p => p[1])}::text[],${bp.map(p => p[2])}::text[]) limit ${bp.length})
      order by blueprint_id,component_id,entity_id)
      select * from current where ${allowed(sql, sql`(data_jsonb->'membraneAcl')`, v)} limit 201` : [],
  ]);
  if (people.length > 200 || components.length > 200) invalid("Too many references.");
  const clock = Number(world[0]?.clock), title = world[0]?.title;
  if (title) candidate(title);
  for (const p of people) candidate(p.canonical_name);
  function matches(name: string) {
    const direct = people.find(p => p.entity_id === name);
    return direct ? [direct] : people.filter(p => p.canonical_name === name || p.human_handle === name);
  }
  function person(ref: string, ctx: MacroEvalContext) {
    const rows = matches(["self", "pov"].includes(ref) ? ctx.viewerSeatId : ref);
    const p = rows[0];
    if (rows.length === 1 && (omniscient(ctx) || ctx.viewerSeatId === p.entity_id ||
      p.is_public_baseline || p.state_json.attributes?.public === true || p.state_json.attributes?.knownBySeatIds?.includes(ctx.viewerSeatId))) return p;
  }
  function time(format?: string) {
    if (!Number.isFinite(clock)) return;
    const date = new Date(clock);
    if (format === "date") return date.toISOString().slice(0, 10);
    if (format === "time") return date.toISOString().slice(11, 19);
    if (format === "weekday") return date.toLocaleDateString("en", { weekday: "long", timeZone: "UTC" });
    return clock;
  }
  function binding(value: unknown, sourceRef?: string) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" ||
      kernelValidators.scalarAmount.check(value)) return { visibility: "public" as const, value, sourceRef };
  }
  function characterField(p: Row, field: string, form?: string) {
    if (p.kind !== "person") return;
    const gender = normalizeCharacterGender(p.state_json.gender, p.state_json.pronouns);
    if (field === "gender" && !form) return binding(gender, p.entity_id);
    if (field === "pronouns") {
      const forms = derivePronouns(gender), key = form ?? "subj";
      if (Object.hasOwn(forms, key)) return binding(forms[key as keyof typeof forms], p.entity_id);
    }
  }
  function permits(acl: Row | undefined, lens: Viewer) {
    return lens.omniscient || (acl?.visibility === "public" || acl?.knownSeatIds?.includes(lens.seat))
      && !acl?.hiddenFromSeatIds?.includes(lens.seat);
  }
  // The prose of a visible amount may itself be a copy of a marked secret.
  for (const [, blueprint, component, field] of bp) {
    for (const c of components) {
      if (c.blueprint_id !== blueprint || c.component_id !== component) continue;
      const value = binding(c.data_jsonb[field])?.value;
      if (value !== undefined) candidate(formatMacroValue(value));
    }
  }
  const secretTwins = await projectedTwins(sql, s, v, seq, candidates);
  return {
    secretTwins,
    resolveSeats(name) {
      const rows = matches(name);
      // A seat can be named in guidance before the corresponding cast entity is created.
      if (!rows.length && /^[a-zA-Z0-9_@.:-]+$/.test(name)) return [name];
      return rows.slice(0, 2).map(p => p.entity_id);
    },
    lookup(scope, q, ctx) {
      if (scope === "blueprint" && q.kind === "path" && q.path.startsWith("bp.")) {
        const [, blueprint, component, field, extra] = q.path.split(".");
        if (!field || extra || field === "membraneAcl") return;
        const rows = components.filter(c => c.blueprint_id === blueprint && c.component_id === component &&
          permits(c.data_jsonb.membraneAcl, { seat: ctx.viewerSeatId, omniscient: omniscient(ctx) }));
        if (rows.length === 1 && Object.hasOwn(rows[0].data_jsonb, field))
          return binding(rows[0].data_jsonb[field], q.path);
      }
      if (scope !== "world") return;
      if (q.kind === "outlet") {
        const body=outlets.get(omniscient(ctx) ? null : ctx.viewerSeatId)?.get(q.key);
        return binding(body,"outlet:"+q.key);
      }
      if (q.kind === "wiki") {
        const doc = docs.get(q.key)?.get(omniscient(ctx) ? null : ctx.viewerSeatId);
        if (doc) return binding(doc.body, "wiki:" + doc.slug);
      } else if (q.kind === "path") {
        if (q.path === "world.title" || q.path === "world.name") return binding(title);
        if (q.path === "scene.realityId") return binding(s.realityId);
        if (q.path === "clock" || q.path === "world.clock" || q.path.startsWith("world.clock.")) return binding(time(q.path.split(".")[2]));
        const [ref, field, form, extra] = q.path.split(".");
        const p = person(ref, ctx);
        if (p && field === "name") return binding(p.canonical_name, p.entity_id);
        if (p && !extra && (field === "gender" || field === "pronouns")) return characterField(p, field, form);
      } else if ("args" in q) {
        if (q.kind === "call" && q.name === "clock") return binding(time(q.args[0]));
        const p = person(q.args[0], ctx);
        if (!p) return;
        if (q.kind === "in_scene") return binding(!!p.physical_parent?.pose?.placeId &&
          p.physical_parent.pose.placeId === person("self", ctx)?.physical_parent?.pose?.placeId);
        if (q.kind === "knows") return binding(p.state_json.knownFacts?.includes(q.args[1]));
        if (q.kind === "call" && q.name === "pronoun") return characterField(p, "pronouns", q.args[1]);
        const known = q.kind === "call" && q.name === "known_name" && Array.isArray(p.state_json.aliases);
        return binding(known ? resolveKnownName({ ...p.state_json, canonicalName: p.canonical_name }, ctx.viewerSeatId, clock)
          : p.canonical_name, p.entity_id);
      }
    },
  };
}
