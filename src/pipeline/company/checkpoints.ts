// CORE §§6.1–2. The persisted pointers cover silent seats too. Rewrites
// append desk and Promise versions in the transaction that installs the take.
import type { Sql,TransactionSql } from "postgres";
import type { SessionClient } from "rp-harness";
import { lineage } from "../../minds/tiers/access";
import { flightLog } from "../../kernel/log";
import { extractAndStripThoughtSpans } from "../prose";
import { json,problem,visibleTurn,beatSlice,takeAt,storedBeats,type DB,type EntryPoints,type TakeRef,type TurnRef,type BranchRef } from "../phase-a/store";

export function runEpoch(ref:TakeRef,pathEpoch:number) {
  return ref.branchId+":"+ref.turnSeq+":"+ref.takeId+":e"+pathEpoch;
}
export interface Checkpoint {
  seats:Record<string,{conversationId:number;entryId:number}>;
  desks:Record<string,number>;
}
export async function checkpoint(sql:Sql,ref:BranchRef,sessionId:string,client:SessionClient):Promise<Checkpoint> {
  const actors=client.getSnapshot().actors;
  if (!actors.length) return { seats: {}, desks: {} };
  const [heads,desks]=await Promise.all([
    sql`SELECT c, coalesce((SELECT id FROM rph_entries WHERE session_id = ${sessionId}
        AND conversation_id = c ORDER BY id DESC LIMIT 1),
        (conv.record::jsonb->'parent'->>'at')::bigint, 0) AS entry
      FROM unnest(${actors.map(a => a.conversationId)}::bigint[]) AS requested(c)
      JOIN rph_conversations conv ON conv.session_id = ${sessionId} AND conv.id = c
      LIMIT ${actors.length}`,
    sql`SELECT coalesce(owner_seat_id,'') seat,max(state_seq) seq FROM rpe_v5.rpe_workspace_artifact
      WHERE world_id=${ref.worldId} AND branch_id=${ref.branchId} AND scope_kind='window_desk'
      AND (owner_seat_id IS NULL OR owner_seat_id=ANY(${actors.map(a=>a.id)}::text[]))
      GROUP BY owner_seat_id LIMIT ${actors.length+1}`]);
  const ids=new Map(heads.map(r=>[Number(r.c),Number(r.entry)]));
  return {seats:Object.fromEntries(actors.map(a=>[a.id,{conversationId:a.conversationId,entryId:ids.get(a.conversationId) ?? 0}])),
    desks:Object.fromEntries(desks.map(d=>[d.seat,Number(d.seq)]))};
}

export async function deletionCheckpoint(sql:Sql,ref:BranchRef,id:string) {
  const [row]=await sql`select r.after_slice->>'turnSeq' turn,b.rph_session_id session,s.before_slice->'transcript' point
    from rpe_v5.rpe_kernel_receipt r join rpe_v5.rpe_branch b using(world_id,branch_id)
    join rpe_v5.rpe_kernel_receipt s on s.world_id=r.world_id and s.branch_id=r.after_slice->>'undoBranchId'
      and s.op_kind='turn.snapshot' and s.after_slice->>'receiptId'=r.receipt_id::text
    where r.world_id=${ref.worldId} and r.branch_id=${ref.branchId} and r.receipt_id=${id} and r.op_kind='turn.delete'
      and r.superseded_by_receipt_id is null and r.state_seq=b.head_seq limit 1`;
  return row;
}

type Actors = ReturnType<SessionClient["getSnapshot"]>["actors"];
interface BeatPoint {
  conversationId?: number;
  previousEntryId?: string | number;
  firstEntryId?: string | number;
  entryId?: string | number;
}

// Pi entry IDs increase across the session. Each fork can only lower the
// ceiling on the entries inherited from the next conversation in the chain.
function conversationChain(sql: Sql, sessionId: string, ids: number[], upperBound: number) {
  return sql`chain(conv_id, upper_at, depth) AS (
    SELECT c.id, ${upperBound}::bigint, 0 FROM rph_conversations c
    WHERE c.session_id = ${sessionId} AND c.id = ANY(${ids}::bigint[])
    UNION ALL
    SELECT (c.record::jsonb->'parent'->>'conversationId')::bigint,
      least(ch.upper_at, (c.record::jsonb->'parent'->>'at')::bigint), ch.depth + 1
    FROM chain ch JOIN rph_conversations c ON c.session_id = ${sessionId} AND c.id = ch.conv_id
    WHERE c.record::jsonb->'parent' IS NOT NULL AND ch.depth < 64
  )`;
}

async function latestEntryUpTo(sql: Sql, sessionId: string, conversationId: number, upperBound: number) {
  if (upperBound < 1) return;
  // Seek once per ancestor so the final sort sees only its newest visible entry.
  const [hit] = await sql`WITH RECURSIVE ${conversationChain(sql, sessionId, [conversationId], upperBound)}
    SELECT e.conversation_id, e.id FROM chain ch CROSS JOIN LATERAL (
      SELECT conversation_id, id FROM rph_entries
      WHERE session_id = ${sessionId} AND conversation_id = ch.conv_id AND id <= ch.upper_at
      ORDER BY id DESC LIMIT 1
    ) e ORDER BY e.id DESC LIMIT 1`;
  return hit;
}

async function firstEntrySinceTurn(sql: Sql, ref: TurnRef, sessionId: string, actors: Actors) {
  const [turnRow] = await sql`SELECT created_at FROM rpe_v5.rpe_chronicle_turn
    WHERE world_id = ${ref.worldId} AND branch_id = ${ref.branchId} AND turn_seq = ${ref.turnSeq} LIMIT 1`;
  const since = Number(turnRow?.created_at);
  if (!Number.isFinite(since) || since <= 0) return;
  const ids = actors.map(a => a.conversationId);
  const [minRow] = await sql`WITH RECURSIVE ${conversationChain(sql, sessionId, ids, Number.MAX_SAFE_INTEGER)}
    SELECT first_entry.id FROM chain ch CROSS JOIN LATERAL (
      SELECT e.id FROM rph_entries e
      WHERE e.session_id = ${sessionId} AND e.conversation_id = ch.conv_id AND e.id <= ch.upper_at
        AND (e.record::jsonb->>'createdAt')::bigint >= ${since}
      ORDER BY e.id ASC LIMIT 1
    ) first_entry ORDER BY first_entry.id ASC LIMIT 1`;
  return minRow && Number(minRow.id);
}

async function legacySeats(sql: Sql, ref: TurnRef, sessionId: string, actors: Actors, fresh: boolean,
  points: Record<string, Record<string, BeatPoint>>) {
  const earliestByActor = new Map<string, BeatPoint>(), latestByActor = new Map<string, BeatPoint>();
  const firstIds: number[] = [], endIds: number[] = [];
  for (const beat of Object.keys(points).sort((a, b) => Number(a) - Number(b))) {
    for (const [id, entry] of Object.entries(points[beat])) {
      if (!earliestByActor.has(id)) earliestByActor.set(id, entry);
      latestByActor.set(id, entry);
      const first = Number(entry.firstEntryId), end = Number(entry.entryId);
      if (Number.isSafeInteger(first) && first > 0) firstIds.push(first);
      if (Number.isSafeInteger(end) && end > 0) endIds.push(end);
    }
  }
  let minFirstEntryId = firstIds.length ? Math.min(...firstIds) : endIds.length ? Math.min(...endIds) : undefined;
  const maxBeatEntryId = endIds.length ? Math.max(...endIds) : undefined;
  if (minFirstEntryId === undefined) minFirstEntryId = await firstEntrySinceTurn(sql, ref, sessionId, actors);
  // A ruling can leave no transcript at all. Never interpret that as a reset.
  if (minFirstEntryId === undefined) return;

  const beforeTurn = minFirstEntryId - 1;
  const seats: Checkpoint["seats"] = Object.create(null);
  await Promise.all(actors.map(async actor => {
    const rewind = fresh || actor.id === "narrator";
    if (rewind) {
      const earliest = earliestByActor.get(actor.id);
      const conversationId = Number(earliest?.conversationId), prev = Number(earliest?.previousEntryId);
      if (Number.isSafeInteger(conversationId) && conversationId > 0 &&
          Number.isFinite(prev) && prev >= 0 && prev < minFirstEntryId) {
        seats[actor.id] = { conversationId, entryId: prev };
        return;
      }
    }
    // Another Telling retains Phase A for all seats except the narrator.
    const cap = rewind ? beforeTurn : maxBeatEntryId ?? beforeTurn;
    const hit = await latestEntryUpTo(sql, sessionId, actor.conversationId, cap);
    if (hit) {
      seats[actor.id] = { conversationId: Number(hit.conversation_id), entryId: Number(hit.id) };
      return;
    }
    if (!rewind) {
      const latest = latestByActor.get(actor.id);
      const conversationId = Number(latest?.conversationId), entryId = Number(latest?.entryId);
      if (Number.isSafeInteger(conversationId) && conversationId > 0 && Number.isSafeInteger(entryId) && entryId > 0) {
        seats[actor.id] = { conversationId, entryId };
        return;
      }
    }
    seats[actor.id] = { conversationId: actor.conversationId, entryId: 0 };
  }));
  return seats;
}

export async function mergedBeatPoints(sql:DB,ref:TakeRef,points:Record<number,EntryPoints>) {
  const merged={...points};
  let cursor=-1;
  for (;;) {
    const rows=await sql`SELECT beat_index,beat_actor_entry_points FROM (${storedBeats(sql,ref,ref.turnSeq,ref.takeId)}) b
      WHERE beat_index>${cursor} ORDER BY beat_index LIMIT 64`;
    for (const row of rows) {
      cursor=row.beat_index;
      merged[cursor]={...merged[cursor],...row.beat_actor_entry_points};
    }
    if (rows.length<64) return merged;
  }
}

// CORE §17.2. An actor may first wake well after the first removed turn.
// Read both pin stores: settlement can update a beat after its take was saved.
// Off-screen "first" is the captured head plus one, not a conversation-local
// ordinal. A firstEntryId without a predecessor needs an ancestry seek.
async function suffixSeats(sql:Sql,ref:TurnRef,sessionId:string,actors:Actors) {
  const rows=await sql`with ${lineage(sql,ref)}, active as materialized (
    select distinct on (c.turn_seq) c.branch_id,c.turn_seq,c.committed_state_seq,l.cap
    from lineage l join rpe_v5.rpe_chronicle_turn c on ${visibleTurn(sql)}
    where c.turn_seq>=${ref.turnSeq} order by c.turn_seq,l.hop desc
  ), takes as materialized (
    select k.branch_id,k.turn_seq,k.take_id,k.pre_draft_checkpoint_jsonb->'seats' seats,k.beat_actor_entry_points points
    from active a join rpe_v5.rpe_chronicle_take k on k.world_id=${ref.worldId} and k.branch_id=a.branch_id
      and k.turn_seq=a.turn_seq and coalesce(nullif(k.post_turn_state_seq,0),a.committed_state_seq)<=a.cap
  ), beats as (
    select t.turn_seq,beat.value points from takes t cross join lateral jsonb_each(t.points) beat
    union all
    select t.turn_seq,b.beat_actor_entry_points from takes t join rpe_v5.rpe_chronicle_beat b
      on b.world_id=${ref.worldId} and b.branch_id=t.branch_id and b.turn_seq=t.turn_seq and b.take_id=t.take_id
  ), pins as (
    select t.turn_seq,p.key seat,p.value->>'conversationId' conv,(p.value->>'entryId')::bigint boundary,false seek,0 priority
    from takes t cross join lateral jsonb_each(nullif(t.seats,'null'::jsonb)) p
    union all
    select b.turn_seq,p.key,pin.conv,pin.boundary,pin.seek,1 from beats b cross join lateral jsonb_each(b.points) p
    cross join lateral (
      select p.value->>'conversationId' conv,coalesce((p.value->>'previousEntryId')::bigint,
        (p.value->>'firstEntryId')::bigint-1) boundary,p.value->>'previousEntryId' is null seek
      union all select p.value#>>'{delivery,conversationId}',(p.value#>>'{delivery,before}')::bigint,false
      union all select span->>'conversationId',(span->>'first')::bigint-1,false
        from jsonb_array_elements(p.value->'offscreen') span
    ) pin
  ) select distinct on (seat) seat,conv,boundary,seek from pins where conv is not null and boundary>=0
    and seat=any(${actors.map(a=>a.id)}::text[])
    order by seat,turn_seq,priority,boundary,seek limit ${actors.length}`;
  const seats:Checkpoint["seats"]=Object.create(null);
  for (const row of rows) {
    const conversationId=Number(row.conv),entryId=Number(row.boundary);
    if (!Number.isSafeInteger(conversationId) || !Number.isSafeInteger(entryId)) throw problem("missing_turn_checkpoint",409);
    const prior=row.seek && await latestEntryUpTo(sql,sessionId,conversationId,entryId);
    seats[row.seat]={conversationId:prior ? Number(prior.conversation_id) : conversationId,
      entryId:row.seek ? Number(prior?.id ?? 0) : entryId};
  }
  return seats;
}

export async function restoreTranscripts(sql: Sql, ref: TurnRef, old: string, sessionId: string,
  client: SessionClient, fresh: boolean, preservedStewardEdits=false, liveBranchId=ref.branchId) {
  const source=fresh ? {...ref,branchId:(await takeAt(sql,ref,old)).branch_id} : ref;
  const [row] = await sql`SELECT path_epoch, pre_draft_checkpoint_jsonb, pre_release_checkpoint_jsonb, beat_actor_entry_points
    FROM rpe_v5.rpe_chronicle_take WHERE world_id = ${ref.worldId} AND branch_id = ${source.branchId}
      AND turn_seq = ${ref.turnSeq} AND take_id = ${old} LIMIT 1`;
  if (!row) throw problem("missing_turn_checkpoint", 409);
  let point: Checkpoint | undefined = fresh ? row.pre_draft_checkpoint_jsonb : row.pre_release_checkpoint_jsonb;
  const stop = await client.abortEpoch({ runEpochId: runEpoch({ ...ref, branchId:liveBranchId, takeId: old }, Number(row.path_epoch)), silent: true });
  if (!stop.ok) throw problem("target_changed", 409);
  const actors = client.getSnapshot().actors;
  if (!actors.length) return point?.seats ? point : undefined;
  const points=await mergedBeatPoints(sql,{...source,takeId:old},row.beat_actor_entry_points ?? {});
  if (!point?.seats || !Object.keys(point.seats).length) {
    const seats = await legacySeats(sql, source, sessionId, actors, fresh, points);
    if (!seats && !fresh) return;
    point = { seats: seats ?? {}, desks: point?.desks ?? {} };
  }
  if (fresh) {
    // A pre-draft checkpoint predates every wake. It also protects the last
    // kept turn when the new beat merely copied its actor entry points.
    const pins=await suffixSeats(sql,ref,sessionId,actors);
    for (const [seat,pin] of Object.entries(pins)) point.seats[seat]=pin;
    if (!Object.keys(point.seats).length) return;
  } else for (const beat of Object.values(points)) for (const [key,p] of Object.entries(beat)) {
    if (!key.startsWith("character:") || !p.delivery && !p.portrayalMode) continue;
    const conversationId=p.conversationId ?? p.delivery?.conversationId;
    const entryId=Number(p.previousEntryId ?? p.delivery?.before);
    if (!conversationId || !Number.isSafeInteger(entryId) || entryId<0) continue;
    const pin=point.seats[key];
    if (!pin || entryId<pin.entryId) point.seats[key]={conversationId,entryId};
  }
  await rebindSeats(sql,sessionId,client,point);
  flightLog.info({...ref,branchId:liveBranchId,takeId:old,area:"turn",event:"turn.excised",message:"Restored standing conversations.",
    data:{fresh,preservedStewardEdits,actors:Object.keys(point.seats)}});
  return point;
}

export async function rebindSeats(sql:Sql,sessionId:string,client:SessionClient,point:Checkpoint) {
  const actors=client.getSnapshot().actors;
  const heads = await sql`SELECT c.id, e.id AS entry, c.record::jsonb->'parent' AS parent
    FROM rph_conversations c LEFT JOIN LATERAL (
      SELECT id FROM rph_entries WHERE session_id = c.session_id AND conversation_id = c.id
      ORDER BY id DESC LIMIT 1
    ) e ON true
    WHERE c.session_id = ${sessionId} AND c.id = ANY(${actors.map(a => a.conversationId)}::bigint[])
    LIMIT ${actors.length}`;
  const currentById = new Map(heads.map(row => [Number(row.id), row]));
  const results = await Promise.allSettled(actors.map(async actor => {
    const current = currentById.get(actor.conversationId);
    const currentEntryId = Number(current?.entry ?? current?.parent?.at ?? 0);
    const pin = point.seats[actor.id];
    if (pin && pin.conversationId === actor.conversationId && pin.entryId === currentEntryId) return;
    if (pin?.entryId) {
      const fork = await client.fork({ conversationId: pin.conversationId, entryId: pin.entryId,
        rebindActorId: actor.id, actorName: actor.name, standing: true });
      point.seats[actor.id] = { conversationId: fork.conversationId, entryId: pin.entryId };
      return;
    }
    // Retell must use the conversation we clear, even after a previous swipe.
    if (pin) point.seats[actor.id] = { conversationId: actor.conversationId, entryId: 0 };
    if (currentEntryId === 0) return;
    if (current?.parent != null) {
      if (!await client.windowOp({ conversationId: actor.conversationId, action: "handoff", expectedHeadEntryId: currentEntryId }))
        throw problem("target_changed", 409);
      return;
    }
    let after = 0;
    for (;;) {
      const suffix = await sql`SELECT id FROM rph_entries WHERE session_id = ${sessionId}
        AND conversation_id = ${actor.conversationId} AND id > ${after} AND id <= ${currentEntryId}
        AND record::jsonb->>'kind' NOT IN ('rph.excise', 'rph.window') ORDER BY id LIMIT 128`;
      if (!suffix.length) break;
      const entryIds = suffix.map(e => Number(e.id));
      if (!await client.excise({ actorId: actor.id, conversationId: actor.conversationId, entryIds }))
        throw problem("target_changed", 409);
      if (suffix.length < 128) break;
      after = entryIds.at(-1)!;
    }
  }));
  // Finish every in-flight mutation before the caller closes the client or rolls back.
  const failed = results.find(r => r.status === "rejected");
  if (failed) throw failed.reason;
}
export async function installRevision(tx:TransactionSql,ref:TakeRef,mode:string,stateSeq:number) {
  const {worldId,branchId,turnSeq,takeId}=ref;
  // Preserving curation archives before generation. Bind to this attempt's
  // receipt even when another archived take has the same turn number.
  const [previous]=await tx`SELECT k.take_id,k.pre_draft_checkpoint_jsonb,k.pre_release_checkpoint_jsonb,
    t.path_epoch,t.exclude_player_input,t.exclude_ai_reply,t.send_time_leave_out
    FROM rpe_v5.rpe_chronicle_turn t JOIN rpe_v5.rpe_chronicle_take k USING(world_id,branch_id,turn_seq)
    JOIN rpe_v5.rpe_branch b USING(world_id,branch_id)
    WHERE t.world_id=${worldId} AND t.turn_seq=${turnSeq} AND k.take_id<>${takeId} AND
      ${mode==="afresh"?tx`b.parent_branch_id=${branchId} AND b.disposition='archived' AND exists (
        select from rpe_v5.rpe_kernel_receipt r where r.world_id=b.world_id and r.branch_id=${branchId}
          and r.op_kind='turn.afresh' and r.after_slice->>'undoBranchId'=b.branch_id
          and r.after_slice->>'replayTakeId'=${takeId} and r.superseded_by_receipt_id is null)`:
        tx`t.branch_id=${branchId}`}
    ORDER BY (t.active_take_id=k.take_id) DESC,k.path_epoch DESC LIMIT 1`;
  if (!previous) return;
  const [t]=await tx`UPDATE rpe_v5.rpe_chronicle_turn SET path_epoch=${Number(previous.path_epoch)+1},
    exclude_player_input=${previous.exclude_player_input},exclude_ai_reply=${previous.exclude_ai_reply},
    send_time_leave_out=${previous.send_time_leave_out}
    WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} RETURNING path_epoch`;
  if (!t) throw problem("target_changed",409);
  await tx`UPDATE rpe_v5.rpe_chronicle_take SET path_epoch=${t.path_epoch},
    pre_draft_checkpoint_jsonb=${json(tx,previous.pre_draft_checkpoint_jsonb)},
    pre_release_checkpoint_jsonb=${json(tx,previous.pre_release_checkpoint_jsonb)}
    WHERE world_id=${worldId} AND branch_id=${branchId} AND turn_seq=${turnSeq} AND take_id=${takeId}`;
  if (mode!=="another_telling") return;
  const point:Checkpoint=previous.pre_release_checkpoint_jsonb;
  if (point.desks) await tx`WITH current AS (
    SELECT DISTINCT ON (rel_path) * FROM rpe_v5.rpe_workspace_artifact
    WHERE world_id=${worldId} AND branch_id=${branchId} AND scope_kind='window_desk'
    ORDER BY rel_path,state_seq DESC
  ), marked AS (SELECT *,coalesce((${json(tx,point.desks)}::jsonb->>coalesce(owner_seat_id,''))::bigint,0) AS mark FROM current)
    INSERT INTO rpe_v5.rpe_workspace_artifact
    SELECT m.world_id,m.branch_id,m.scope_kind,m.rel_path,${stateSeq},m.owner_seat_id,m.visibility,
      coalesce(p.content_inline,''),p.cold_content_sha256,coalesce(p.byte_size,0),coalesce(p.is_cold_archive,false),false,
      coalesce(p.content_sha256,m.content_sha256),coalesce(p.metadata_jsonb,'{}'),coalesce(p.deleted,true),${Date.now()}
    FROM marked m LEFT JOIN LATERAL (SELECT * FROM rpe_v5.rpe_workspace_artifact a
      WHERE (a.world_id,a.branch_id,a.scope_kind,a.rel_path)=(m.world_id,m.branch_id,m.scope_kind,m.rel_path)
      AND a.state_seq<=m.mark ORDER BY a.state_seq DESC LIMIT 1) p ON true
    WHERE m.state_seq>m.mark AND NOT m.housekeeping_checkpoint`;
  await tx`INSERT INTO rpe_v5.rpe_promise_ledger
    SELECT (jsonb_populate_record(p,jsonb_build_object('state_seq',${stateSeq}::bigint,'take_id',${takeId}::text,
      'path_epoch',${t.path_epoch}::int,'status','promised','patches_jsonb','[]'::jsonb,'prose_additions_md','',
      'landed_otherwise_jsonb',NULL,'settled_at_state_seq',NULL,'created_at',${Date.now()}::bigint))).*
    FROM rpe_v5.rpe_promise_ledger p JOIN (
      SELECT DISTINCT ON (promise_id) promise_id,state_seq FROM rpe_v5.rpe_promise_ledger
      WHERE world_id=${worldId} AND branch_id=${branchId} AND literary_turn_seq=${turnSeq}
      ORDER BY promise_id,state_seq DESC) last USING(promise_id,state_seq)
    WHERE p.world_id=${worldId} AND p.branch_id=${branchId} AND NOT p.deleted AND p.take_id=${previous.take_id}
      AND p.status IN ('settled','landed_otherwise','claimed','promised')`;
}


export async function replaceActorSpans(sql:Sql,client:SessionClient,
  ref:TakeRef & {replacedTakeId:string;fromBeatIndex:number;kept:boolean}) {
  const old=await takeAt(sql,ref,ref.replacedTakeId);
  const points=await mergedBeatPoints(sql,{...ref,branchId:old.branch_id,takeId:old.take_id},old.beat_actor_entry_points);
  const ranges=new Map<string,{first:number;last:number;conversationId?:number}[]>();
  for (const [idx,actors] of Object.entries(points)) {
    if (+idx<ref.fromBeatIndex || ref.kept && +idx!==ref.fromBeatIndex) continue;
    for (const [actor,p] of Object.entries(actors)) {
      const list=ranges.get(actor) ?? [];
      if (p.firstEntryId && points[+idx-1]?.[actor]?.entryId!==p.entryId)
        list.push({first:+p.firstEntryId,last:+p.entryId,conversationId:p.conversationId});
      if (p.delivery?.entryId) list.push({first:p.delivery.entryId,last:p.delivery.entryId,conversationId:p.delivery.conversationId});
      list.push(...(p.offscreen ?? []));
      if (list.length) ranges.set(actor,list);
    }
  }
  const rows:string[]=[];
  let after=ref.fromBeatIndex-1;
  for (;;) {
    const page=await sql`SELECT beat_index,prose_literal FROM (${beatSlice(sql,ref,ref.turnSeq,ref.takeId)}) b
      WHERE beat_index>${after} AND (NOT ${ref.kept} OR beat_index=${ref.fromBeatIndex}) ORDER BY beat_index LIMIT 24`;
    rows.push(...page.map(b=>extractAndStripThoughtSpans(b.prose_literal).publicProse));
    if (page.length<24) break;
    after=page.at(-1)!.beat_index;
  }
  for (const [actor,list] of ranges) {
    const standing=client.getSnapshot().actors.find(a=>a.id===actor);
    if (!standing) continue;
    const child=await client.openChild(standing.conversationId);
    try {
      const ids=new Set<number>();
      for (const {first,last} of list) {
        let minEntryId=first;
        while (minEntryId<=last) {
          const page=await child.entries({minEntryId,maxEntryId:last,order:"ascending",limit:128});
          if (!page.items.length) break;
          for (const entry of page.items) if (entry.kind!=="rph.excise" && entry.kind!=="rph.window") ids.add(entry.id);
          minEntryId=page.items.at(-1)!.id+1;
        }
      }
      const entryIds=[...ids].sort((a,b)=>a-b);
      if (!entryIds.length) continue;
      const replacement=/^(character|ensemble):/.test(actor) ? undefined :
        rows.join("\n");
      if (!await client.excise({actorId:actor,conversationId:standing.conversationId,entryIds,replacement}))
        throw problem("conflicts_unresolved",409);
      flightLog.info({...ref,area:"turn",event:"turn.excised",message:"Retracted replaced entries.",data:{actor,entryIds}});
    } finally {await child.close();}
  }
}
