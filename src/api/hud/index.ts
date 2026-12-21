// CORE §12.4, API §§1.4 and 12.3. Only the paired point of view may
// supply context to the drawer. No owner session or tool reaches the responder.
import { obj, opt, str } from "@earendil-works/pi-schema";
import { effective, storyRevisions } from "../../kernel/cow/read";
import { hybridSearch } from "../../wiki/search";
import { scope } from "../server/template";
import { branchKey, conflict, denied, head, id, invalid, one, page, route, seq, slice, type Context, type Head, type Route } from "../server/wire";
export { spindleBackendHelper } from "../../studio/hud/proxy";

function paired(c: Context) {
  const { viewer: v } = c;
  if (!v.authenticated || v.principalKind !== "hud_companion" || v.veilPolicy !== "down" ||
    !v.worldId || !v.branchId || v.worldId !== c.w || branchKey(v.worldId, v.branchId) !== c.b) denied();
  return v.seatId;
}

// Resolve the winning CoW revision before testing disclosure and placement,
// including on branches where a person has moved away or been deleted.
async function scene(c: Context, h: Head, q: {cursor?:string; limit?:number} = {}) {
  const limit=q.limit ?? 50;
  if (q.cursor && !/^\d+\.[0-9a-f]{32}$/.test(q.cursor)) invalid();
  const [revision,after=""]=q.cursor?.split(".") ?? [];
  if (revision && revision!==String(h.n)) conflict();
  const { sql, w, b } = c;
  const seat = paired(c) ?? "";
  const allow = sql`(e.entity_id=${seat} or e.state_json#>>'{attributes,public}'='true'
    or e.state_json#>'{attributes,knownBySeatIds}' ? ${seat})`;
  // Match resolveKnownName at the story clock. A public cover name can be
  // the only name this seat knows. Never transfer the other aliases.
  const name = sql`left(coalesce((select a->>'alias' from jsonb_array_elements(e.state_json->'aliases')
    with ordinality as aliases(a,i)
    where (a->'knownBySeatIds' ? ${seat} or a->>'knownByScope'='public')
      and coalesce((a->>'validFromClockMs')::float8,'-Infinity')<=${h.clock}
      and coalesce((a->>'validUntilClockMs')::float8,'Infinity')>${h.clock}
    order by (a->'knownBySeatIds' ? ${seat}) desc nulls last,i limit 1),e.canonical_name),512)`;
  const row = one(await sql`with pov as (
    select place_id from (${effective(sql,h.cut,false,seat)}) p
    where not deleted and kind='person' and place_id is not null and state_json->>'presence' is distinct from 'away' limit 1
  ) select left(w.title,512) title,left(b.label,512) label,w.surface_voice,
    (select ${name} from pov p join (${effective(sql,h.cut)}) e on e.entity_id=p.place_id
      where e.kind='place' and not e.deleted and ${allow} limit 1) place,
    array(select jsonb_build_object('name',${name},'key',md5(e.entity_id))
      from pov p join (${effective(sql,h.cut,{kind:"person"})}) e on e.place_id=p.place_id
      where e.kind='person' and not e.deleted and e.state_json->>'presence' is distinct from 'away' and ${allow}
      and md5(e.entity_id)>${after} order by md5(e.entity_id) limit ${limit+1}) names
    from rpe_v5.rpe_branch b join rpe_v5.rpe_world w using(world_id)
    where b.world_id=${w} and b.branch_id=${b} and b.disposition='live' and b.head_seq=${h.n} limit 1`);
  // Keep canonical identifiers out of the paired wire response, even when
  // a person is visible under an alias. The head pins each continuation.
  const cast=slice(row.names as {name:string;key:string}[],limit,item=>h.n+"."+item.key,h.cut.asOfTurnSeq,h.r);
  return { headSeq: h.n, asOfStateSeq:h.n, nextCursor:cast.nextCursor, worldTitle: String(row.title), branchLabel: String(row.label), voice: String(row.surface_voice),
    place: row.place as string | null, items: cast.items.map(({name}) => ({ name })) };
}

export interface HudQuestion {
  question: string;
  scene: Awaited<ReturnType<typeof scene>>;
  clockEpochMs: number;
  quests: string[];
  passages: string[];
  veilState: "down";
}
export interface HudResponse {
  answer: string;
  provenance: { connection: string; model: string; effort: string; time: number; thinking?: string };
}
export type HudResponder = (facts: HudQuestion, signal: AbortSignal) => Promise<HudResponse>;

function readAnswer({ question, scene, clockEpochMs, quests, passages }: HudQuestion) {
  const answers: string[] = [];
  if (/\b(who|cast|here|people|present)\b/i.test(question) && scene.items.length)
    answers.push("On stage · " + scene.items.map(i => i.name).join(", "));
  if (/\b(where|location|place|here)\b/i.test(question) && scene.place) answers.push("You’re at " + scene.place + ".");
  if (/\b(time|clock|when)\b/i.test(question))
    answers.push("Story time · " + new Date(clockEpochMs).toISOString().slice(11, 16));
  if (/\b(quest|quests|goal|goals|tasks)\b/i.test(question) && quests.length) answers.push(quests.join("\n"));
  return { answer: [...answers, ...passages].join("\n\n") ||
    "I couldn’t find a match in what you’ve discovered. Try a name, a place or a quest.", source: "journal" };
}

export function createHudRoutes(respond?: HudResponder): Route[] {
  const binding = { worldId: opt(id), branchId: opt(id) };
  return [
    route("GET", "/hud/cast", "hud", obj({...binding,cursor:page.cursor,limit:page.limit}), async (c,q) => {
      paired(c);
      return scene(c, await head(c, {}),q);
    }),
    route("POST", "/hud/assistant/ask", "hud", obj({ ...binding, question: str({ pattern: "\\S", maxLength: 8192 }),
      expectedHeadSeq: opt(seq) }), async (c, q) => {
      const seat = paired(c);
      const h = await head(c, {});
      if (q.expectedHeadSeq != null && q.expectedHeadSeq !== h.n) conflict();
      const { sql } = c;
      const [current, journal, hits] = await Promise.all([
        scene(c, h),
        sql`select left(title,512) title from (${storyRevisions(sql,h.cut)}) t
          where kind='quest' and not deleted and ${seat ?? ""}=any(discovered_by_seat_ids)
          order by horizon_id limit 50`,
        seat && hybridSearch(sql, scope(c, h), { query: q.question, lens: "spoiler_safe", layers: [2],
          branchScope: "current", asOfTurnSeq: h.at, limit: 3 }),
      ]);
      c.signal.throwIfAborted();
      const facts: HudQuestion = { question: q.question, veilState: "down", scene: current, clockEpochMs: h.clock,
        quests: journal.map(r => String(r.title)), passages: hits ? hits.items.map(r => r.bodyText).filter(t => !t.includes("{{")) : [] };
      if (!respond) return readAnswer(facts);
      const { answer, provenance } = await respond(facts, c.signal);
      return { answer, provenance, source: "assistant" };
    }, "main"),
  ];
}
export const hudRoutes: Route[] = createHudRoutes();
