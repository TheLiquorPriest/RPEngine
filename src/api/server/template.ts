// API §§6, 8 and CORE §4. Bind a PostgreSQL projection to the authenticated branch
// before running authoring previews. The wire surface selects output encoding.
import { defineSyncOp, TRANSFERABLE_THRESHOLD_BYTES, type ControlMainCtx } from "../../supervisor";
import { AsyncLocalStorage } from "node:async_hooks";
import { defineMacroOperations, type MacroEvalContext, type MacroResolver, type MacroEvaluateRequest, type MacroSymbol } from "../../macros";
import { compileMacro } from "../../macros/parser/cache";
import { evaluateMacroForAudiences, getMacroAutocomplete } from "../../macros/evaluator/preview";
import { entities, macroContext, projection } from "../../wiki/compiler/projection";
import { revisions, visibleDoc } from "../../wiki/compiler/articles";
import { allowed, lineage, viewer, type WikiScope } from "../../wiki/search/scope";
import { head, type Context, type Head } from "./wire";

const snapshot = new AsyncLocalStorage<{ context: MacroEvalContext; resolver: MacroResolver }>();
const { evaluate } = defineMacroOperations<ControlMainCtx>(defineSyncOp, () => {
  const value = snapshot.getStore();
  if (!value) throw new Error("Missing authenticated macro projection");
  return value;
});

export function scope(c: Context, h: Head): WikiScope {
  return { worldId: c.w, branchId: c.b, realityId: h.r,
    principal: { ...c.viewer, ...(c.viewer.branchId && { branchId: c.b }) },
    viewerSeatId: c.viewer.seatId, veilState: c.viewer.veilPolicy };
}

export async function preview(c: Context, q: MacroEvaluateRequest) {
  const h = await head(c, q), s = scope(c, h), v = viewer(s);
  const seats = new Set([v.seat]);
  for (const audience of q.audiences) {
    if (audience.startsWith("character:")) seats.add(viewer(s, "character", audience.slice(10)).seat);
    else if (audience === "omniscient") viewer(s, audience);
  }
  const pinned = { ...q, asOfTurnSeq: h.at, realityId: h.r };
  // CORE §1.3. Keep burst work on the leased terminal plane. A cold budget
  // miss can move the same pure read there, pinned to the original cut and seed.
  if (c.macroBatch && (q.audiences.length > 1 || Buffer.byteLength(q.template) >= TRANSFERABLE_THRESHOLD_BYTES)) return c.macroBatch(pinned);
  const ctx = macroContext(s, v, h.at, compileMacro(q.template).hash);
  const resolver = await projection(c.sql, s, v, h.at, [q.template], [...seats]);
  const context = { ...ctx, surface: "composer_snippet" as const, outputEncoding: q.surface, cacheZone: q.cacheZone };
  if (!c.runSync) return { results: evaluateMacroForAudiences(q.template, context, q.audiences, resolver) };
  try { return { results: snapshot.run({ context, resolver }, () => c.runSync!(evaluate, { ...pinned, branchId: c.b })) }; }
  catch (error) {
    if (!c.macroBatch || !(error instanceof Error) ||
      (error.message !== "macros.evaluate exceeded maxSyncCpuMs" && error.name !== "TimeoutError")) throw error;
    c.signal.throwIfAborted();
    return c.macroBatch(pinned);
  }
}

export async function autocomplete(c: Context, q: { prefix: string; asOfTurnSeq?: number; realityId?: string }) {
  const { sql, w } = c, h = await head(c, q), s = scope(c, h), v = viewer(s);
  const prefix = q.prefix.trimStart().replace(/^\{\{\s*/, "").toLowerCase();
  const rows = await sql`with ${lineage(sql, s, v, h.at)}, people as (${entities(sql, s)}),
    docs as (${revisions(sql, s)}), symbols as (
      (select 'Characters & Aliases' as category,'name('||entity_id||')' symbol from people
        where not deleted and kind='person' and (${v.omniscient} or entity_id=${v.seat}
          or state_json->'attributes'->>'public'='true' or state_json->'attributes'->'knownBySeatIds' ? ${v.seat})
          and starts_with('name('||lower(entity_id)||')',${prefix}) order by entity_id limit 200)
      union all
      (select 'Wiki Outlets','outlet::'||slug from docs where ${visibleDoc(sql, v)}
        and starts_with('outlet::'||lower(slug),${prefix}) order by slug limit 200)
      union all
      (select distinct 'Blueprint Values','bp.'||blueprint_id||'.'||component_id||'.'||field from (
         select distinct on (blueprint_id,component_id,entity_id) c.* from lineage l join rpe_v5.rpe_blueprint_component c
           on c.branch_id=l.branch_id and c.turn_seq<=l.cap where c.world_id=${w} and c.reality_id=${h.r}
           order by blueprint_id,component_id,entity_id,hop desc,turn_seq desc
       ) bp, lateral jsonb_object_keys(data_jsonb) field where field<>'membraneAcl'
         and ${allowed(sql, sql`(data_jsonb->'membraneAcl')`, v)}
         and starts_with(lower('bp.'||blueprint_id||'.'||component_id||'.'||field),${prefix})
         order by 2 limit 200)
    ) select * from symbols order by row_number() over(partition by category order by symbol),category limit 200`;
  const symbols: MacroSymbol[] = rows.map(r => ({ group: r.category, symbol: r.symbol, visibility: "public" }));
  const groups = getMacroAutocomplete({ ...macroContext(s, v, h.at, "autocomplete"), surface: "composer_snippet",
    prefix, resolver: { autocomplete: () => symbols } });
  return { groups: groups.filter(g => !prefix || g.symbols.length).map(g => ({ ...g, label: g.group })) };
}
