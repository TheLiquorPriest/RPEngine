// CORE §12.4, API §§1.4 and 12.3. Only the paired point of view may
// supply context to the drawer. No owner session or tool reaches the responder.
import { obj, opt, str } from "@earendil-works/pi-schema";
import { effective, storyRevisions, visibleTurn } from "../../kernel/cow/read";
import { bindHostSlotViewSpecs, readOnlyView, type ViewSpecV2Document } from "../../blueprints";
import { declarationsAt } from "../../blueprints/sdk/store";
import { briefSlots } from "../../blueprints/sdk/schema";
import { blueprintRows } from "../../kernel/cow/projections";
import { pov } from "../server/blueprint";
import { hybridSearch } from "../../wiki/search";
import { scope } from "../server/template";
import { turnsFor } from "../server/active-turns";
import { listPendingGrowthProposals } from "../../minds/growth";
import { roster } from "../../pipeline/company/workflows";
import { branchKey, conflict, denied, head, id, invalid, one, page, route, seq, slice, ref, wire, type Context, type Head, type Route } from "../server/wire";
export { spindleBackendHelper } from "../../studio/hud/proxy";

function paired(c: Context) {
  const { viewer: v } = c;
  if (!v.authenticated || v.principalKind !== "hud_companion" || v.veilPolicy !== "down" ||
    !v.worldId || !v.branchId || v.worldId !== c.w || branchKey(v.worldId, v.branchId) !== c.b) denied();
  return v.seatId;
}


// A registered actor is authoritative. Automatic pairing resolves the POV from
// the same cut as the journal, with the branch focalizer for a book.
async function context(c:Context) {
  const explicit=paired(c),h=await head(c,{});
  if (h.cut.disposition!=="live") denied();
  const seat=explicit ?? await pov(c,h.cut) ?? h.cut.sceneFocalizerActorId ?? undefined;
  if (!seat) return {c,h};
  // The scene query validates registered seats while the journal and bound
  // panels read the same cut. Automatic pairing still permits a scene only.
  if (explicit) return {c,h};
  const [person]=await c.sql`select entity_id from (${effective(c.sql,h.cut,false,seat)}) p
    where kind='person' and not deleted limit 1`;
  return {c:person ? {...c,viewer:{...c.viewer,seatId:seat}} : c,h};
}

// Same human-PC and delegation boundary as Needs You Now. A paired HUD
// cannot resolve a gate or inspect another player's private proposal.
async function attention(c:Context,h:Head,seat:string|undefined,run?:import("../../pipeline/company").CompanyRun) {
  const pending=[...run?.pending.values() ?? []];
  const actors=pending.filter(g=>g.kind==="player_question").map(g=>g.seatId.replace(/^character:/,""));
  if (seat) actors.push(seat);
  const [[person],grants]=await Promise.all([
    seat ? roster(c.sql,ref(c),[],[seat],h.at) : [],
    actors.length ? c.sql`SELECT DISTINCT seat_id FROM rpe_v5.rpe_seat_grant WHERE world_id=${c.w}
      AND branch_id=ANY(${[c.b,c.viewer.branchId!]}::text[]) AND seat_id=ANY(${actors}::text[])
      AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>${Date.now()}) LIMIT ${actors.length}` : [],
  ]);
  const delegated=new Set(grants.map(g=>g.seat_id));
  const proposals=seat && person?.human && !delegated.has(seat)
    ? await listPendingGrowthProposals(c.sql,{...ref(c),actorId:seat,asOfStateSeq:h.at,limit:32}) : [];
  const backstage="Switch to Showrunner to review this decision.";
  const privateQuestion="Open Studio to review this question.";
  let count=proposals.length,oldestPrompt:string|undefined=proposals[0]?.proposedText;
  let oldest=count ? 0 : Infinity;
  function add(at:number,prompt:string) {
    count++;
    if (at<oldest) {oldest=at;oldestPrompt=prompt;}
  }
  if (run) {
    const mine=(id:string)=>!!seat && (id===seat || id==="character:"+seat);
    for (const g of pending) {
      if (!run.pending.has(g.itemId)) continue;
      if (g.kind==="outline_hold") add(g.createdAtMs,backstage);
      else if (!delegated.has(g.seatId.replace(/^character:/,"")))
        add(g.createdAtMs,mine(g.seatId) ? g.promptText : privateQuestion);
    }
    const holder=run.claims?.contention;
    if (holder) add(holder.createdAtMs,backstage);
    const snapshot=run.client.getSnapshot();
    for (const g of snapshot.pendingQuestions) {
      if (g.runEpochId && g.runEpochId!==run.runId) continue;
      add(g.createdAt,g.actorId.startsWith("character:") && !mine(g.actorId) ? privateQuestion : g.question);
    }
    for (const g of snapshot.pendingApprovals) {
      if (g.runEpochId && g.runEpochId!==run.runId) continue;
      add(g.createdAt,g.kind==="spend_limit" ? "Review the spending limit." : backstage);
    }
  }
  return {count,oldestPrompt};
}

async function state(input:Context,q:{cursor?:string;questCursor?:string;limit?:number;asOfStateSeq?:number}) {
  const {c,h}=await context(input);
  const seat=paired(c),{sql}=c;
  const cursor=q.questCursor ?? q.cursor,limit=q.limit ?? 50;
  if (q.asOfStateSeq!=null && q.asOfStateSeq!==h.at) conflict();
  if (cursor && !/^\d+\.[a-f0-9]{32}$/.test(cursor)) invalid();
  if (cursor && !cursor.startsWith(h.at+".")) conflict();
  const hostSlot="play.pov.folio";
  const reg=c.owner?.daemon ? turnsFor(c.owner.daemon) : undefined;
  const runningTurn=reg?.active.get(c.b);
  const [cast,[live],quests,views,policies,needsYouNow,mounts]=await Promise.all([
    scene(c,h,{limit:25}),
    sql`select turn_seq,phase_b1_status,phase_b2_status from (${visibleTurn(sql,h.cut)}) t limit 1`,
    seat ? sql`select left(title,512) title,md5(horizon_id) anchor from (${storyRevisions(sql,h.cut)}) t
      where kind='quest' and not deleted and ${seat}=any(discovered_by_seat_ids)
        and md5(horizon_id)>${cursor?.split(".")[1] ?? ""} order by md5(horizon_id) limit ${limit+1}` : [],
    seat ? bindHostSlotViewSpecs(sql,{...ref(c),asOfStateSeq:h.at,realityId:h.r,entityId:seat,
      hostSlot,readOnlyCompanion:true,viewerMembrane:{veilState:"down",audiences:["pov_actor"],
        povEntityId:seat,visibleEntityIds:[seat]}}) : [],
    seat ? sql`select blueprint_id,v->>'specId' as spec,v->>'readOnlyMode' as mode,v->>'readOnlyCopy' as copy
      from (${blueprintRows(sql,h.cut,"mount")}) m cross join lateral jsonb_array_elements(m.bundle_jsonb->'viewSpecs') v
      where m.enabled and m.granularity<>'off' and v->>'hostSlot'=${hostSlot} and v->'audiences' ? 'pov_actor' limit 200` : [],
    attention(c,h,seat,runningTurn?.company),declarationsAt(sql,h.cut),
  ]);
  const modes=new Map(policies.map(r=>[r.blueprint_id+":"+r.spec,r]));
  const folio=views.flatMap(({blueprintId,specId,title,nodes})=>{
    const policy=modes.get(blueprintId+":"+specId);
    if (policy?.mode==="omit_panel") return [];
    const doc:ViewSpecV2Document={hostSlot,specId,title,nodes,readOnlyMode:"strip_with_fallback" as const,
      ...(policy?.copy ? {readOnlyCopy:String(policy.copy)} : {})};
    // Named views have already been projected by the SDK. Component panels
    // reach this boundary as bound nodes and need the same declarative policy.
    const viewSpec=readOnlyView({...doc,readOnlyCopy:nodes.some(n=>n.type==="Callout" && n.title==="Read only")
      ? undefined : doc.readOnlyCopy});
    return viewSpec ? [{blueprintId,specId,title,viewSpec}] : [];
  });
  const date=mounts.find(m=>m.v54?.studioBindings?.sceneHeaderSlots?.storyDate) ??
    mounts.find(m=>m.v54?.clockBoundaryDriver || m.v54?.actorBriefProjectors?.some(p=>p.slot==="story_date"));
  const forecast=mounts.find(m=>m.v54?.studioBindings?.sceneHeaderSlots?.weather) ??
    mounts.find(m=>m.v54?.actorBriefProjectors?.some(p=>p.slot===briefSlots.weather));
  const dial=date?.v54?.studioBindings?.sceneHeaderSlots?.storyDate;
  const tracks:{label:string;current:number;max:number}[]=[];
  const summary=(id:string,label:string)=>{
    const list=folio.find(v=>v.blueprintId===id)?.viewSpec.nodes.find(n=>n.type==="KeyValueList");
    const value=list?.entries.find(e=>e.label===label)?.value;
    return typeof value==="string" && value!=="—" ? value : undefined;
  };
  for (const panel of folio) for (const node of panel.viewSpec.nodes) {
    if (node.type==="ProgressBar") tracks.push({label:node.label,current:node.current,max:node.max});
    if (node.type==="CycleDial" && panel.blueprintId!==date?.blueprintId &&
      !tracks.some(t=>t.label===node.label)) tracks.push({label:node.label,current:node.filled,max:node.segments});
  }
  const calendar=date && [summary(date.blueprintId,dial?.label ?? "Local date"),summary(date.blueprintId,dial?.timeLabel ?? "Time")].filter(Boolean).join(" · ");
  const sky=forecast && summary(forecast.blueprintId,forecast.v54?.studioBindings?.sceneHeaderSlots?.weather?.label ?? "Sky");
  const openFullStudioUrl="#/w/"+c.w+"/b/"+c.viewer.branchId+"/play";
  const settling=Boolean(reg?.settling.get(c.b)?.size || live && (live.phase_b1_status==="pending" || live.phase_b2_status==="pending"));
  return {now:{label:cast.place ?? h.reality.label,clockEpochMs:h.clock,calendar:calendar || undefined,sky,
    activeTurn:runningTurn ? {turnSeq:runningTurn.turnSeq,phase:runningTurn.phase,startedAtMs:runningTurn.startedAtMs} : null,
    settling,needsYouNow},
    headSeq:h.n,asOfStateSeq:h.at,asOfTurnSeq:h.cut.asOfTurnSeq,realityId:h.r,cast,
    pov:cast.pov,tracks,folio,quests:{items:quests.slice(0,limit).map(row=>({title:row.title})),
      nextCursor:quests.length>limit ? h.at+"."+quests[limit-1].anchor : null},live:live ? wire(live) : null,
    openFullStudioUrl,studioUrl:openFullStudioUrl};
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
  const allow = sql`(e.entity_id=${seat} or (e.state_json#>>'{attributes,public}'='true' and e.state_json#>>'{attributes,concealed}' is distinct from 'true')
    or e.state_json#>'{attributes,visibleToEntityIds}' ? ${seat}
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
    select case when state_json->>'presence' is distinct from 'away' then e.place_id end place_id,${name} as actor from (${effective(sql,h.cut,false,seat)}) e
    where not deleted and kind='person'
    union all
    (select beat.place_id,null from (${visibleTurn(sql,h.cut)}) t join rpe_v5.rpe_chronicle_beat beat
      on beat.world_id=${w} and beat.branch_id=t.branch_id and beat.turn_seq=t.turn_seq and beat.take_id=t.active_take_id
      where ${!seat} and beat.reality_id=${h.r} and beat.membrane_acl->>'visibility'='public'
        and coalesce(beat.membrane_acl->'hiddenFromSeatIds','[]'::jsonb)='[]'::jsonb order by beat.beat_index desc limit 1)
  ) select exists(select from pov where actor is not null) as present,left(w.title,512) title,left(b.label,512) label,w.surface_voice,(select actor from pov limit 1) actor,
    (select ${name} from pov p join (${effective(sql,h.cut)}) e on e.entity_id=p.place_id
      where e.kind='place' and not e.deleted and (${allow} or (p.actor is not null and e.entity_id=p.place_id)) limit 1) place,
    array(select jsonb_build_object('name',${name},'key',md5(e.entity_id))
      from pov p join (${effective(sql,h.cut,{kind:"person"})}) e on e.place_id=p.place_id
      where e.kind='person' and not e.deleted and e.state_json->>'presence' is distinct from 'away' and ${allow}
      and md5(e.entity_id)>${after} order by md5(e.entity_id) limit ${limit+1}) names
    from rpe_v5.rpe_branch b join rpe_v5.rpe_world w using(world_id)
    where b.world_id=${w} and b.branch_id=${b} and b.disposition='live' and b.head_seq=${h.n} limit 1`);
  if (seat && !row.present) denied();
  // Keep canonical identifiers out of the paired wire response, even when
  // a person is visible under an alias. The head pins each continuation.
  const cast=slice(row.names as {name:string;key:string}[],limit,item=>h.n+"."+item.key,h.at,h.r,h.cut.asOfTurnSeq);
  return { headSeq: h.n, asOfStateSeq:h.at,asOfTurnSeq:h.cut.asOfTurnSeq,realityId:h.r,pov:row.actor ? {name:String(row.actor)} : null, nextCursor:cast.nextCursor, worldTitle: String(row.title), branchLabel: String(row.label), voice: String(row.surface_voice),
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
    route("GET","/hud/state","hud",obj({...binding,cursor:page.cursor,questCursor:page.cursor,limit:page.limit,asOfStateSeq:page.asOfStateSeq}),state),
    route("GET", "/hud/cast", "hud", obj({...binding,cursor:page.cursor,limit:page.limit,asOfStateSeq:page.asOfStateSeq}), async (input,q) => {
      const {c,h}=await context(input);
      if (q.asOfStateSeq!=null && q.asOfStateSeq!==h.at) conflict();
      return scene(c,h,q);
    }),
    route("POST", "/hud/assistant/ask", "hud", obj({ ...binding, question: str({ pattern: "\\S", maxLength: 8192 }),
      expectedHeadSeq: opt(seq) }), async (input, q) => {
      const {c,h}=await context(input);
      const seat = paired(c);
      if (q.expectedHeadSeq != null && q.expectedHeadSeq !== h.n) conflict();
      const { sql } = c;
      const [current, journal, hits] = await Promise.all([
        scene(c, h),
        sql`select left(title,512) title from (${storyRevisions(sql,h.cut)}) t
          where kind='quest' and not deleted and ${seat ?? ""}=any(discovered_by_seat_ids)
          order by horizon_id limit 50`,
        seat && hybridSearch(sql, scope(c, h), { query: q.question, lens: "spoiler_safe", layers: [2],
          branchScope: "current", asOfStateSeq: h.at, limit: 3 }),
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
