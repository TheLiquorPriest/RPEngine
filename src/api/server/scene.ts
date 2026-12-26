// CORE §§5–7 and API §§1.4,3. Only a whisper write holds a session. Scene
// reads use the frozen branch cut and Pi's persisted multiplex projections.
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { createSession } from "@earendil-works/pi-durable";
import { MuxArtifactDocFamily, MuxArtifactPartDocFamily, MuxChannelDocFamily } from "pi-multiplex";
import { actorIdOf, openPostgresStorage, openSessionClient, seatId } from "rp-harness";
import { createHash } from "node:crypto";
import { auditHumanCopy } from "../../blueprints/viewspec/human-copy";
import { effective } from "../../kernel/cow/read";
import { lineage, transition } from "../../minds/tiers/access";
import { denied, head, invalid, missing, ref, type Context, type Head } from "./wire";
import { enqueueSensoryReceipt } from "../../minds/membrane";
import { roster } from "../../pipeline/company/workflows";
import { projectWitnesses } from "../../pipeline/phase-a/spatial";
import { literalBrackets, projectProse, type DiegeticArtifact, type SpeakerSpan } from "../../pipeline/prose";
import { lockBranch } from "../../pipeline/phase-a/store";
import { pov } from "./blueprint";
import { knownName, liveOccupancy } from "../routes/perception";
import { humanizeToolName, phases, turnsFor, type ActiveTurnSeatSnapshot, type ActiveTurnSnapshot,
  type ActiveTurnState, type TurnRecoverySnapshot } from "./active-turns";

type Perspective={seatId:string;actorId?:string;displayName:string};
type Line={displayName:string;text:string;turnSeq?:number;beatIndex?:number;private?:true;participants?:Perspective[];
  trial?:{notation:string;modifiers:string[];outcome:string;total:number}};
type Turn={turnSeq:number;activeTakeId:string;rulingAnswer?:string|null;beats:{
  placeId:string|null;beatIndex:number;proseLiteral:string;speakerSpans:{speakerEntityId:string}[];
}[]};

export async function cast(c:Context,h:Head,here?:string|null,povId=c.viewer.seatId) {
  const {sql}=c,seat=c.viewer.seatId ?? "",open=c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open";
  const {predicate}=await liveOccupancy(c,h,here ?? undefined);
  // Resolve the location once, but defer the seat's alias lookups until
  // after the visible cast has been ordered and limited.
  const names=await sql`with people as not materialized (
    select e.entity_id,e.place_id,e.state_seq,e.state_json,e.physical_parent,e.state_json->>'presence' as presence,
      e.entity_id ~ '_ret$' or e.standing in ('retired','archived') or e.state_json#>>'{attributes,retired}'='true'
        or e.state_json#>>'{attributes,archived}'='true' as retired,
      case when ${open} then left(coalesce(nullif(e.human_handle,''),e.state_json->>'humanHandle'),48) end as handle,
      left(${open ? sql`e.canonical_name`:knownName(c,h,seat)},256) as name
    from (${effective(sql,h.cut,{kind:"person"})}) e
    where not e.deleted and (${open} or e.entity_id=${seat} or e.state_json#>>'{attributes,public}'='true'
        or e.state_json#>'{attributes,knownBySeatIds}' ? ${seat})
  ), focus as materialized (
    select coalesce((select place_id from people where entity_id=${povId ?? ""}
        and retired is not true and presence is distinct from 'away' limit 1),${here ?? null}::text,
      (select place_id from people where retired is not true and place_id is not null
        and presence in ('present','on_stage') order by state_seq desc,entity_id limit 1)) as here
  )
    select entity_id,name,handle,place_id,(${predicate}) and retired is not true and presence is distinct from 'away'
      and case when here is null then coalesce(presence in ('present','on_stage'),false)
        else place_id is not distinct from here end as on_stage
    from people k cross join focus order by (entity_id=${seat}) desc,on_stage desc,entity_id limit 200`;
  // Qualify only visible names. A private handle must never undo a cover
  // identity, and an existing name may itself look like a qualified name.
  const used=new Set<string>(),duplicates=new Set<string>();
  for (const {name} of names) {
    if (used.has(name)) duplicates.add(name);
    used.add(name);
  }
  const ordinal=new Map<string,number>();
  const people=names.map(({entity_id,name,handle,place_id})=>{
    let displayName=name;
    if (duplicates.has(name)) {
      const tag=handle?.trim();
      let n=ordinal.get(name) ?? 0;
      if (tag && tag!==name && tag!==entity_id && /^[\p{L}][\p{L}\p{N} .’'-]*$/u.test(tag) && !auditHumanCopy(tag).length)
        displayName=name+" ("+tag+")";
      while (used.has(displayName)) displayName=name+" ("+(++n)+")";
      ordinal.set(name,n);
      used.add(displayName);
    }
    return {seatId:String(entity_id),actorId:String(entity_id),displayName:String(displayName),placeId:place_id as string|undefined};
  });
  const onStage=people.filter((_,i)=>names[i].on_stage);
  return {people,onStage};
}

function whisperId(reality:string,members:string[]) {
  return "whisper/"+createHash("sha256").update(JSON.stringify([reality,...members])).digest("hex");
}

export async function whisper(c:Context,q:{recipientSeatId:string;body:string}) {
  const h=await head(c,{}),id=h.cut.rphSessionId,daemon=c.owner!.daemon;
  const from=c.viewer.seatId ?? await pov(c,h.cut);
  if (!from && c.viewer.principalKind!=="owner") denied();
  if (from===q.recipientSeatId) invalid();
  const {onStage}=await cast({...c,viewer:{...c.viewer,seatId:from}},h);
  if (!onStage.some(p=>p.seatId===q.recipientSeatId)) missing();
  const seats=await roster(c.sql,ref(c),[],[...from ? [from] : [],q.recipientSeatId]);
  const source=seats.find(p=>p.entityId===from);
  const body=literalBrackets(q.body);
  const heard=source ? await projectWitnesses(c.sql,ref(c),{partName:"whisper",authorSeatId:source.entityId,
    placeId:source.placeId,prose:body},h.at,"whisper",source.entityId,new Set([source.entityId,q.recipientSeatId])) : [];
  const sender=from ? "character:"+from : "lead",recipient="character:"+q.recipientSeatId;
  const members=[seatId(sender),seatId(recipient)].sort();
  const roomId=whisperId(h.r,members);
  const client=await openSessionClient(daemon.hostInstance,id,withAbortSignal(c.signal,BACKGROUND_CONTEXT),()=>ref(c));
  try {
    for (const actor of [sender,recipient]) if (actor!=="lead")
      await client.ensureActor({id:actor,name:actor,role:seats.find(p=>p.entityId===actor.slice(10))?.role ?? "character",standing:true});
    const existing=(await client.listRoomsForActor({actorId:sender})).find(r=>r.id===roomId);
    const state=existing ?? await client.createChannel({id:roomId,archetype:"private",members});
    const room=await client.openRoom(roomId);
    try {
      if (state.archetype!=="private" || state.members.length!==2 || !members.every(m=>state.members.includes(m))) denied();
      return await c.sql.begin(async tx=>{
        await lockBranch(tx,ref(c),h.n);
        for (const w of heard) if (w.actorId!==from && w.actorId!==q.recipientSeatId) {
          await enqueueSensoryReceipt(tx,{...ref(c),...w,realityId:h.r,stateSeq:h.at,turnSeq:h.cut.asOfTurnSeq,beatIndex:0});
        }
        const sent=await room.postMessage({actorId:sender,to:recipient,text:body,delivery:"passive"});
        return {messageId:sent.id,roomId,headSeq:h.n};
      });
    } finally { await room.close(); }
  } finally { await client.close(); }
}

async function whispers(c:Context,h:Head,people:Perspective[]) {
  const {sql}=c,open=c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open",id=h.cut.rphSessionId;
  const viewer=c.viewer.seatId ? seatId("character:"+c.viewer.seatId) : "lead";
  const names=new Map<string,Perspective>(people.map(p=>[seatId("character:"+p.seatId),p]));
  names.set("lead",{seatId:"lead",displayName:"Author"});
  // A channel's last checkpoint can precede every message. Use revision
  // order for discovery and Pi's live snapshot for membership and sequence.
  const rooms=await sql`select d.key_value from rph_documents d
    cross join lateral (select content::jsonb as room from rph_document_revisions
      where session_id=${id} and document_id=d.id and kind='base' order by seq desc limit 1) v
    cross join lateral (select seq from rph_document_revisions
      where session_id=${id} and document_id=d.id order by seq desc limit 1) latest
    where d.session_id=${id} and d.kind='mux.channel' and d.scope_kind='session' and d.owner_id=0
      and d.family=1 and d.retired_at is null and d.key_value like 'whisper/%'
      and (${open} or v.room->'members' ? ${viewer})
      -- The address binds the sorted pair to a reality at creation. Rooms
      -- in a different reality must not displace this reality's latest page.
      and d.key_value='whisper/'||encode(sha256(convert_to(array_to_json(array[${h.r}::text,
        v.room#>>'{members,0}',v.room#>>'{members,1}'])::text,'UTF8')),'hex')
    order by latest.seq desc,d.id desc limit 20`;
  if (!rooms.length) return [];
  const reader=createSession(await openPostgresStorage(sql,id,{ownsPool:false}));
  const ctx=withAbortSignal(c.signal,BACKGROUND_CONTEXT);
  const heads:{key_value:string;last:number}[]=[];
  try {
    const snapshots=await Promise.all(rooms.map(r=>reader.snapshot(MuxChannelDocFamily,r.key_value,ctx)));
    for (const [i,room] of snapshots.entries()) {
      if (!room || room.archetype!=="private" || room.members.length!==2 || !room.headMsgSeq ||
          room.id!==rooms[i].key_value || (!open && !room.members.includes(viewer)) ||
          room.id!==whisperId(h.r,[...room.members].sort())) continue;
      heads.push({key_value:room.id,last:room.headMsgSeq});
    }
  } finally {await reader.close(BACKGROUND_CONTEXT);}
  // Messages are immutable. Seek only keys under verified channels and
  // independently check the actual addressed pair before projecting text.
  const rows=await sql`with channels as (
    select * from jsonb_to_recordset(${sql.json(heads)}) c(key_value text,last bigint)
  ), recent as materialized (
    select d.id from channels c cross join lateral generate_series(c.last,greatest(1,c.last-19),-1) n
    join rph_documents d on d.session_id=${id} and d.scope_kind='session' and d.owner_id=0 and d.kind='mux.message'
      and d.family=1 and d.key_value=c.key_value||':'||n::text and d.retired_at is null order by d.id desc limit 20)
    select m->>'fromSeatId' sender,m->'toSeatIds' recipients,m->>'channelId' room,
      left(coalesce(m#>>'{payload,text}',m->>'payload'),4096) body from recent
    cross join lateral (select content::jsonb m from rph_document_revisions where session_id=${id} and document_id=recent.id
      and kind='base' order by seq desc limit 1) v where m->>'channelId' like 'whisper/%'
      and (${open} or m->>'fromSeatId'=${viewer} or m->'toSeatIds' ? ${viewer})
    order by recent.id desc limit 20`;
  const lines:Line[]=[];
  for (const row of rows.reverse()) {
    if (row.recipients?.length!==1) continue;
    const members=[row.sender,row.recipients[0]].sort();
    if (row.room!==whisperId(h.r,members)) continue;
    const participants=members.map(m=>names.get(m) ?? {seatId:actorIdOf(m).replace(/^character:/,""),displayName:"Unknown"});
    lines.push({private:true,participants,displayName:names.get(row.sender)?.displayName ?? "Unknown",text:row.body});
  }
  return lines;
}

async function draft(c:Context,h:Head,turn:Turn|undefined,activeTake?:string) {
  const {sql}=c,id=h.cut.rphSessionId;
  if (!activeTake && !turn) return;
  // A settled turn already names its artifact. Seek the exact family key
  // even when a migrated session has no draft for that take.
  const [latest]=await sql`select key_value from rph_documents where session_id=${id} and kind='mux.artifact'
    and scope_kind='session' and owner_id=0 and family=1 and retired_at is null
    and key_value=${"reply-"+(activeTake ?? turn!.activeTakeId)}
    limit 1`;
  if (!latest) return;
  const key=latest.key_value;
  const reader=createSession(await openPostgresStorage(sql,id,{ownsPool:false}));
  const ctx=withAbortSignal(c.signal,BACKGROUND_CONTEXT);
  try {
    const doc=await reader.snapshot(MuxArtifactDocFamily,key,ctx);
    if (!doc || doc.kind!=="ReplyDraft") return;
    const outlineId="outline-"+key.slice(6);
    const outline=await reader.snapshot(MuxArtifactDocFamily,outlineId,ctx);
    const readParts=async (name:string,order:readonly string[])=>Promise.all(order.slice(0,32).map(p=>
      reader.snapshot(MuxArtifactPartDocFamily,name+":"+p,ctx)));
    const [prose,plan,notes]=await Promise.all([readParts(key,doc.partOrder),readParts(outlineId,outline?.partOrder ?? []),
      sql`select d.kind,r.content::jsonb state from (
        select id,kind from rph_documents where session_id=${id} and retired_at is null and (
          (kind='mux.index' and scope_kind='session' and owner_id=0 and family=1
            and starts_with(key_value,${"amend:"+key+":"})) or kind='rph.workflow.obligations')
        order by id desc limit 32
      ) d cross join lateral (
        select content from rph_document_revisions where session_id=${id} and document_id=d.id and kind='base'
        order by seq desc limit 1) r order by d.id desc limit 32`]);
    const release=doc.partOrder.indexOf(doc.releasedThroughPart ?? "");
    const open=c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open",seat=c.viewer.seatId;
    return {locked:doc.locked,revision:doc.revision,outline:open ? plan.flatMap(p=>p ? [p.content] : []) : [],
      amendments:(open ? notes:[]).flatMap(n=>n.state.reason ? [n.state.reason] : []),
      obligations:(open ? notes:[]).flatMap(n=>n.state.required?.map((r:{id:string})=>r.id) ?? []),
      parts:prose.flatMap((p,i)=>{
        if (!p) return [];
        const acl=p.metadata?.membraneAcl as {visibility:string;knownSeatIds:string[]} | undefined;
        if (!open && (i>release || !seat || !acl || acl.visibility!=="public" &&
          !(acl.visibility==="restricted" && acl.knownSeatIds.includes(seat)))) return [];
        const view=projectProse(p.content,(p.metadata?.speakerSpans ?? []) as SpeakerSpan[],seat,open,
          (p.metadata?.artifacts ?? []) as unknown as DiegeticArtifact[],seat);
        return [{partName:p.partId,orderIndex:i,authorSeatId:p.authorSeatId,beatIds:p.metadata?.beatIds ?? [],
          status:i<=release?"released":p.revision>1?"edited":"ready",playedBy:p.metadata?.playedBy,
          sceneFocalizerActorId:p.metadata?.sceneFocalizerActorId,membraneAcl:open ? acl:undefined,
          prose:view.proseLiteral,speakerSpans:view.speakerSpans,artifacts:view.artifacts,revision:p.revision}];
      })};
  } finally {await reader.close(BACKGROUND_CONTEXT);}
}

export function sceneReceipts(sql:Context["sql"],cut:Head["cut"],open:boolean,seat:string) {
  // Seek each frozen slice before merging. Only its newest 100 receipts
  // can contribute to the newest 100 across the whole lineage.
  return sql`with ${lineage(sql,{worldId:cut.worldId,branchId:cut.branchId,asOfStateSeq:cut.seq})}, recent as materialized (
    select slice.* from lineage l cross join lateral (
      select receipt_id,actor_seat,op_kind,worded_summary,reality_id,after_slice,state_seq,created_at
      from rpe_v5.rpe_kernel_receipt r where r.world_id=l.wid and r.branch_id=l.bid
        and r.state_seq<=l.cap and r.reality_id=${cut.realityId} and r.superseded_by_receipt_id is null
      order by r.state_seq desc,r.created_at desc limit 100
    ) slice order by state_seq desc,created_at desc limit 100)
    select receipt_id,actor_seat,op_kind,left(worded_summary,512) summary,reality_id,
      coalesce(after_slice->'trial',after_slice) trial from recent
    where (${open} and lower(actor_seat) in ('gm','steward') or
      ((op_kind in ('trial.roll','blueprint.trial','after_slice.trial') or after_slice ? 'trial')
      and (${open} or not (after_slice ? 'membraneAcl') or after_slice#>>'{membraneAcl,visibility}'='public'
        or after_slice#>'{membraneAcl,knownSeatIds}' ? ${seat})))
    order by state_seq desc,created_at desc limit 20`;
}

type Perceived=Map<string,Perspective>;
function visibleSeat(id:string,onStage:Perceived) {
  return id.startsWith("character:") ? onStage.get(id.slice("character:".length)) : undefined;
}
function projectRecovery(c:Context,s:TurnRecoverySnapshot|undefined,open:boolean,onStage:Perceived):TurnRecoverySnapshot|null {
  if (!s) return null;
  if (open) return s;
  const owner=c.viewer.principalKind==="owner",seat=s.seatId ? visibleSeat(s.seatId,onStage):undefined;
  const hidden=!!s.seatId && !seat;
  const headline=hidden ? "Turn paused before finishing" : seat && s.faultKind==="stall"
    ? seat.displayName+" stopped responding":s.headline;
  return {turnSeq:s.turnSeq,faultKind:s.faultKind,headline,atMs:s.atMs,
    detail:hidden ? "You can retry the turn or choose another model.":s.detail,
    ...seat && {seatId:seat.seatId,seatDisplayName:seat.displayName},
    ...owner && {restorableDraft:s.restorableDraft,artifactId:s.artifactId,refused:s.refused,
      fallbackAvailable:s.fallbackAvailable}};
}

function phaseLabel(t:ActiveTurnState,seats:ActiveTurnSeatSnapshot[],open:boolean) {
  if (t.phase==="stopping") return "Stopping Turn #"+t.turnSeq+"…";
  if (t.phase==="narrator" && open) return "Writing Beat "+((t.beat ?? 0)+1)+"…";
  if (t.phase==="cast") {
    const cast=seats.filter(s=>s.kind==="character");
    const ready=cast.filter(s=>s.status==="ready").length;
    if (open) return "Characters reacting · "+ready+" of "+cast.length+" ready";
    if (ready===cast.length) return "Scene unfolding…";
  }
  return phases[t.phase];
}

async function placesFor(c:Context,h:Head,active?:ActiveTurnState) {
  const {sql}=c;
  const places=new Set<string>();
  for (const seat of active?.seats.values() ?? []) if (seat.placeId) places.add(seat.placeId);
  const names=new Map<string,string>();
  if (places.size) {
    const rows=await sql`select entity_id,canonical_name from (${effective(sql,h.cut,{kind:"place"})}) p
      where not deleted and entity_id=any(${[...places]}::text[]) limit ${places.size}`;
    for (const row of rows) names.set(row.entity_id,row.canonical_name);
  }
  return names;
}

// Use explicit allowlists for both lenses. The live state also holds prompts'
// private attribution, conversation handles and the original submitted input.
export function projectActive(c:Context,t:ActiveTurnState|undefined,open:boolean,onStage:Perceived,
  places?:Map<string,string>):ActiveTurnSnapshot|null {
  if (!t) return null;
  const now=Date.now(),viewer=c.viewer.seatId;
  const seats:ActiveTurnSeatSnapshot[]=[];
  for (const s of t.seats.values()) {
    const {seatId,displayName,kind,status}=s;
    if (open) {
      seats.push({seatId,displayName,kind,status,role:s.role,
        placeName:s.placeId && !visibleSeat(seatId,onStage) ? places?.get(s.placeId):undefined,
        connectionName:s.connectionName,modelId:s.modelId,effort:s.effort,currentTool:s.currentTool,
        currentToolLabel:s.currentTool && humanizeToolName(s.currentTool),toolCount:s.toolCount,
        elapsedMs:s.startedAtMs ? (s.finishedAtMs ?? now)-s.startedAtMs : 0,
        thinkingPreview:s.thinkingPreview,errorSummary:s.errorSummary});
    } else {
      const person=visibleSeat(seatId,onStage);
      if (person && kind==="character")
        seats.push({seatId:person.seatId,displayName:person.displayName,kind,status});
    }
  }
  const completedBeats=t.completedBeats.flatMap(part=>{
    const acl=part.membraneAcl;
    if (!open && acl.visibility!=="public" &&
      !(viewer && acl.visibility==="restricted" && acl.knownSeatIds.includes(viewer))) return [];
    const view=projectProse(part.prose,part.speakerSpans,viewer,open,part.artifacts,viewer);
    if (!view.proseLiteral && !view.artifacts.length) return [];
    const speakerSpans=view.speakerSpans.flatMap(span=>{
      const person=onStage.get(span.speakerEntityId);
      return person ? [{...span,speakerName:person.displayName}] : open ? [span] : [];
    });
    const partName=!open && part.partName.startsWith("player-") ? "player-"+part.orderIndex:part.partName;
    return [{beatIndex:part.orderIndex,partName,proseLiteral:view.proseLiteral,speakerSpans,artifacts:view.artifacts}];
  });
  return {turnSeq:t.turnSeq,takeId:t.takeId,status:t.status,workflowLabel:t.workflowLabel,
    phase:t.phase,phaseLabel:phaseLabel(t,seats,open),startedAtMs:t.startedAtMs,elapsedMs:now-t.startedAtMs,
    lastEventAtMs:t.lastEventAtMs,canStop:c.viewer.principalKind==="owner",completedBeats,seats,
    ...t.company?.direct && {provisionalAuthorReview:true},...open && {activity:t.activity.slice()}};
}

export async function projectScene(c:Context,h:Head,turn:Turn|undefined) {
  const registry=turnsFor(c.owner!.daemon),current=registry.active.get(c.b);
  const {sql}=c,open=c.viewer.veilPolicy==="open" && c.viewer.principalKind==="owner";
  const here=turn?.beats.findLast(b=>b.placeId)?.placeId;
  const povId=c.viewer.seatId ?? (here ? undefined : await pov(c,h.cut));
  const [{people,onStage},receipts,objections,artifact,actors,places]=await Promise.all([
    cast(c,h,here,povId),
    sceneReceipts(sql,h.cut,open,c.viewer.seatId ?? ""),
    open ? sql`with ${lineage(sql,{...ref(c),asOfStateSeq:h.at})}
      select o.objection_id as "objectionId",o.actor_id as "actorId",o.literary_turn_seq||':'||o.beat_index as "beatId",
        left(o.reason_text,2048) reason from lineage l join rpe_v5.rpe_cast_objection o on o.world_id=l.wid
        and o.branch_id=l.bid and o.state_seq<=l.cap ${transition(sql,"objection",sql`o.objection_id`,sql`o.actor_id`)}
      where coalesce(revision.state->>'disposition',o.disposition)='pending' order by o.state_seq desc,o.beat_index desc limit 20` : [],
    open || !current && c.viewer.seatId ? draft(c,h,turn,current?.takeId) : undefined,
    open ? c.owner!.daemon.readPlane.readActors(h.cut.rphSessionId) : [],
    open ? placesFor(c,h,current):undefined,
  ]);
  const lines:Line[]=turn?.beats.map(b=>({displayName:people.find(p=>p.actorId===b.speakerSpans[0]?.speakerEntityId)?.displayName ?? "Narrator",
    text:b.proseLiteral,beatIndex:b.beatIndex,turnSeq:turn.turnSeq})) ?? [];
  if (turn?.rulingAnswer) lines.push({displayName:"Referee",text:turn.rulingAnswer});
  for (const {trial:t} of [...receipts].reverse()) if (typeof t?.notation==="string" && Number.isFinite(t.total))
    lines.push({displayName:"Referee",text:t.notation,trial:{notation:t.notation,modifiers:Array.isArray(t.modifiers) ?
      t.modifiers.map(String) : [],outcome:String(t.outcome ?? t.total),total:t.total}});
  lines.push(...await whispers(c,h,people));
  const company=actors.filter(a=>!a.id.includes(":")).slice(0,32).map(a=>({seatId:a.id,displayName:a.name}));
  const gmEdits=open ? receipts.filter(r=>["gm","steward"].includes(r.actor_seat.toLowerCase())).map(r=>
    ({receiptId:r.receipt_id,summary:r.summary,realityId:r.reality_id})) : [];
  const visible=new Map(onStage.map(p=>[p.seatId,p]));
  const live=registry.active.get(c.b);
  const activeTurn=projectActive(c,live,open,visible,live===current ? places:undefined);
  const recovery=live ? null:projectRecovery(c,registry.recovery.get(c.b)?.snapshot,open,visible);
  return {gmEdits,scene:{working:!!activeTurn,activeTurn,recovery,turnSeq:turn?.turnSeq ?? 0,onStage:open?onStage:onStage.map(({placeId,...person})=>person),
    castCount:open ? people.length:onStage.length,company,lines,objections,draft:live===current ? artifact:undefined}};
}
