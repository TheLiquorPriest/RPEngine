// CORE §§2, 5 and 13.1. A v4 depth is zero-based. Preserve competing takes
// at that depth and resolve the selected one from the chat's visible path.
import type { Fragment } from "postgres";
import { sanitizeProseAndExtractSpeakers, type CastSpeaker } from "../prose";
import { milliseconds, type LumiverseReader, type Telling } from "./lumiverse-reader";
import { jsonOrText, parse, put, receipt, rows, sha, unref, uuid, type Doc, type Scope, type Tx } from "./staging";

function optionalJson(value: any) {
  if (typeof value !== "string" || !/^\s*[\[{]/.test(value)) return value;
  return parse(value);
}

export function hideIntent(raw:string) {
  return raw.replace(/<\s*(\/?)intent\b/gi,"<$1internal");
}
interface Take { d: Doc; id: string; initial: boolean }

async function writeTake(c: Scope, turn: Doc, { d, id:takeId, initial }: Take, primary: boolean, selected = false) {
  const {tx} = c;
  const key = {world_id:c.world,branch_id:c.branch,turn_seq:c.seq,take_id:takeId};
  const ids: string[] = [];
  const legacy = new Map<string,string>();
  for await (const {d:change,n} of rows(tx,tx`t IN ('turn_change','change')
    AND coalesce(d->>'turn',d->>'turn_id')=${turn.id}
    AND (b IS NULL OR b=${c.sourceBranch})
    AND (d->>'take_id'=${takeId} OR (${primary} AND d->>'take_id' IS NULL))`,c.sample)) {
    const cid = String(change.id ?? n);
    const original = change.receipt_id && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(change.receipt_id)
      ? change.receipt_id : undefined;
    const rid = await receipt({...c,reality:change.reality ?? c.reality},"v4.change",cid,
      {...change,value:jsonOrText(change.value)},[],takeId,Number(change.beat_index ?? 0),original);
    legacy.set(cid,rid);
    ids.push(rid);
  }
  await put(tx,"chronicle_take",{...key,swipe_mode:d.swipe_mode ?? (initial ? "initial":"another_telling"),
    starred:!!d.starred,regeneration_feedback:d.feedback,prng_seed:d.prng_seed ?? BigInt("0x"+sha(takeId).slice(0,16)).toString(),
    provenance:{...optionalJson(d.provenance),stateSeq:c.seq,seat:turn.kind,legacyId:turn.id,...(turn.kind==="system" && {systemOnly:true}),
      message:turn.message,swipeDate:d.swipe_date ?? (primary ? turn.swipe_date : undefined),status:turn.status,parent:turn.parent,
      ...(turn.intent!=null && {authorIntent:turn.intent}),v4Selected:selected,
      ...(turn.player_input_raw?.trim() && {v4PlayerInput:true})},created_at:d.created ?? c.created});
  let index = 0;
  async function beat(v: Doc) {
    const refs = optionalJson(v.receipt_ids ?? v.receiptIds);
    const beatIndex = v.beat_index ?? v.beatIndex ?? index;
    index = Number(beatIndex)+1;
    const place = v.place_id ?? v.placeId ?? v.place ?? turn.place_id ?? turn.placeId ?? turn.place;
    await put(tx,"chronicle_beat",{...key,beat_index:beatIndex,part_name:v.part_name ?? v.partName ?? "reply",
      reality_id:v.reality_id ?? v.reality ?? turn.reality_id ?? turn.reality ?? c.reality,
      place_id:typeof place==="string" ? unref(place) : undefined,
      world_clock_ms:v.world_clock_ms ?? c.clock,prose_literal:v.prose_literal ?? v.proseLiteral ?? v.prose ?? v.text ?? "",
      speaker_spans:optionalJson(v.speaker_spans ?? v.speakerSpans) ?? [],
      membrane_acl:turn.kind==="system" ? {visibility:"secret",knownSeatIds:[]}:undefined,
      receipt_ids:refs?.map((r: string) => legacy.get(String(r)) ?? r) ?? ids});
  }
  const embedded = optionalJson(d.beats);
  if (embedded?.length) for (const entry of embedded) await beat(entry);
  else {
    for await (const {d:entry} of rows(tx,tx`t='beat' AND coalesce(d->>'turn',d->>'turn_id')=${turn.id}
        AND coalesce(d->>'take_id',${takeId}::text)=${takeId}`,c.sample)) {
      await beat(entry);
    }
  }
  if (!index) await beat(turn.kind==="user" && d===turn ? {...d,text:null} : d);
  else await tx`UPDATE pg_temp.rpe_chronicle_take SET provenance=provenance || '{"v4ExplicitParts":true}'
    WHERE world_id=${c.world} AND branch_id=${c.branch} AND turn_seq=${c.seq} AND take_id=${takeId}`;
}

export async function chronicle(c: Scope, path: Doc[]) {
  const {tx} = c;
  const chosen = new Set(path.map(p => p.turn));
  for await (const {d:turn} of rows(tx,tx`t='turn' AND b=${c.sourceBranch}`,c.sample)) {
    const seq = Number(turn.turn_seq ?? turn.seq ?? Number(turn.depth)+1);
    if (!Number.isSafeInteger(seq) || seq<0) throw new Error("Invalid v4 turn depth");
    const sibling = (await tx`SELECT 1 FROM pg_temp.rpe_chronicle_turn WHERE world_id=${c.world}
      AND branch_id=${c.branch} AND turn_seq=${seq} LIMIT 1`).length>0;
    const at = {...c,seq,clock:Number(turn.story_time ?? 0)*60_000,created:turn.created ?? c.created};
    // A later swipe may carry the active flag. Hold just the current winner
    // until that is settled so a turn-wide change keeps its original UUID once.
    let primary: Take | undefined;
    let first = true;
    async function take(d: Doc) {
      const id = String(d.take_id ?? d.id);
      const entry = {d,id,initial:first && !sibling};
      if (d.active || (!primary && (turn.active_take_id == null || id===String(turn.active_take_id)))) {
        if (primary) await writeTake(at,turn,primary,false);
        primary = entry;
      } else await writeTake(at,turn,entry,false);
      first = false;
    }
    const takes = optionalJson(turn.takes ?? turn.swipes);
    if (takes?.length) for (const d of takes) await take(d);
    for await (const {d} of rows(tx,tx`t IN ('swipe','take') AND coalesce(d->>'turn',d->>'turn_id')=${turn.id}`,c.sample)) {
      await take(d);
    }
    if (first) await take(turn);
    if (!primary) throw new Error("Missing selected take");
    const active = primary.id;
    const selected = chosen.has(turn.id) || turn.node===c.node || !!turn.active || !!primary.d.active || turn.active_take_id!=null ||
      !!(await tx`SELECT 1 FROM v4_input WHERE t='store_proj_turn' AND b=${c.sourceBranch} AND d->>'turn'=${turn.id} LIMIT 1`).length;
    await writeTake(at,turn,primary,true,selected);
    const status = turn.status==="open" ? "pending" : ["failed","faulted"].includes(turn.status) ? "faulted" : "settled";
    await tx`INSERT INTO pg_temp.rpe_chronicle_turn
      (world_id,branch_id,turn_seq,active_take_id,workflow_kind,situations,player_input_raw,player_channels,
       phase_b1_status,phase_b2_status,created_at)
      VALUES(${c.world},${c.branch},${seq},${active},${turn.workflow_kind ?? "line"},${turn.situations ?? []}::text[],
        ${turn.player_input_raw?.trim() ? turn.player_input_raw : turn.kind==="user" ? turn.text : null},
        ${JSON.stringify(optionalJson(turn.player_channels) ?? null)}::text::jsonb,${status},${status},${at.created})
      ON CONFLICT(world_id,branch_id,turn_seq) DO UPDATE SET active_take_id=excluded.active_take_id,
        player_input_raw=excluded.player_input_raw,player_channels=excluded.player_channels,
        phase_b1_status=excluded.phase_b1_status,phase_b2_status=excluded.phase_b2_status,
        created_at=excluded.created_at WHERE ${selected}`;
  }
  const broken = await tx`SELECT 1 FROM pg_temp.rpe_chronicle_turn t WHERE t.branch_id=${c.branch} AND NOT EXISTS (
    SELECT 1 FROM pg_temp.rpe_chronicle_take k WHERE k.branch_id=t.branch_id AND k.turn_seq=t.turn_seq
      AND k.take_id=t.active_take_id LIMIT 1) LIMIT 1`;
  if (broken.length) throw new Error("Missing selected take");
}

// One indexed working set per branch. The same pass runs against the unpublished
// candidate and against old migrated takes before the server starts accepting work.
type Schema = "pg_temp" | "rpe_v5";
export async function prepareProse(tx: Tx) {
  await tx`CREATE TEMP TABLE v4_telling (
    seq bigint, id text, message text, swipe_date text, active boolean, selected boolean,
    preferred boolean, idx integer, reply text, player text, place text, system_only boolean, PRIMARY KEY(seq,id)
  ) ON COMMIT DROP`;
  await tx`CREATE INDEX ON v4_telling(message,seq,id)`;
  await tx`CREATE TEMP TABLE v4_origin (id text PRIMARY KEY,intent text,player text,selected boolean,place text) ON COMMIT DROP`;
  await tx`CREATE TEMP TABLE v4_original (LIKE rpe_v5.rpe_chronicle_beat INCLUDING INDEXES) ON COMMIT DROP`;
}

async function speakers(c: Scope, schema: Schema, reality: string, pov?: string) {
  const {tx} = c, people: CastSpeaker[] = [];
  let cursor = "", place: string|undefined;
  // v4 projection-specific attributes are retained under attributes.legacyV4.
  // Read names and positions only, never hydrate an actor's whole document.
  for (;;) {
    const page = await tx`WITH RECURSIVE path AS (
      SELECT branch_id,parent_branch_id,fork_state_seq,head_seq cap,0 depth FROM ${tx.identifier(schema,"rpe_branch")}
        WHERE world_id=${c.world} AND branch_id=${c.branch}
      UNION ALL SELECT p.branch_id,p.parent_branch_id,p.fork_state_seq,least(b.cap,b.fork_state_seq),b.depth+1
        FROM path b JOIN ${tx.identifier(schema,"rpe_branch")} p ON p.world_id=${c.world} AND p.branch_id=b.parent_branch_id
    ), visible AS (
      SELECT DISTINCT ON (h.entity_id) h.* FROM path JOIN ${tx.identifier(schema,"rpe_kernel_head_ptr")} h USING(branch_id)
      WHERE h.reality_id=${reality} AND h.world_id=${c.world} AND h.entity_id>${cursor} AND h.state_seq<=cap
      ORDER BY h.entity_id,depth
    )
    SELECT h.entity_id,coalesce(e.state_json#>>'{attributes,legacyV4,canonicalName}',h.canonical_name) canonical_name,h.place_id,
      coalesce(h.human_handle,e.human_handle,e.state_json->>'humanHandle',e.state_json#>>'{attributes,humanHandle}',
        e.state_json#>>'{attributes,legacyV4,humanHandle}',e.state_json#>>'{attributes,legacyV4,human_handle}') AS handle,
      coalesce(e.state_json#>>'{attributes,speakerInks,source}',e.speaker_color,e.state_json->>'speakerColor',e.state_json#>>'{attributes,speakerColor}',
        e.state_json#>>'{attributes,legacyV4,speakerColor}',e.state_json#>>'{attributes,legacyV4,speaker_color}') AS color,
      coalesce(e.state_json#>>'{attributes,pov}',e.state_json#>>'{attributes,legacyV4,pov}') AS pov
      FROM visible h JOIN ${tx.identifier(schema,"rpe_entity_rev")} e USING(world_id,branch_id,reality_id,entity_id,state_seq)
      WHERE h.kind='person' AND NOT h.deleted ORDER BY h.entity_id LIMIT 200`;
    for (const p of page) {
      cursor = p.entity_id;
      people.push({entityId:cursor,canonicalName:p.canonical_name,humanHandle:p.handle,speakerColor:p.color});
      if (p.entity_id===pov) place = p.place_id;
      else if (p.pov==="true") place ??= p.place_id;
    }
    c.sample();
    if (page.length<200) return {people,place};
  }
}

function dateMatch(msg: Telling, value: number, claimed: Map<number,string>) {
  const index = (test: (date: number) => boolean) => msg.dates.findIndex((date,i) =>
    i<msg.swipes.length && !claimed.has(i) && date!=null && test(date));
  const exact = index(date => date===value || date*1000===value || date===value*1000);
  return exact>=0 ? exact : index(date => Math.floor(milliseconds(date)/1000)===Math.floor(milliseconds(value)/1000));
}

async function matchMessage(c: Scope, schema: Schema, msg: Telling, player: string|null) {
  const {tx} = c, takes = tx.identifier(schema,"rpe_chronicle_take");
  if (msg.systemOnly) await tx`update ${takes} set provenance=provenance||'{"systemOnly":true}'
    where world_id=${c.world} and branch_id=${c.branch} and provenance->>'message'=${msg.id}`;
  const claimed = new Map<number,string>();
  let lead: Doc|undefined;
  // Reserve every dated match before any undated row can consume its swipe.
  // Prefer the active take on a collision (old messages can have identical dates).
  for (const byDate of [true,false]) {
    let after: Doc|undefined;
    for (;;) {
      const page = await tx`SELECT seq,id,swipe_date,active,selected,place,system_only FROM v4_telling
        WHERE message=${msg.id} AND idx IS NULL ${byDate ? tx`AND swipe_date IS NOT NULL` : tx``}
        ${after ? tx`AND (NOT active,seq,id)>(${!after.active},${after.seq},${after.id})` : tx``}
        ORDER BY active DESC,seq,id LIMIT 200`;
      for (const t of page) {
        after = t;
        if (!lead || (t.active && !lead.active)) lead = t;
        const idx = byDate ? dateMatch(msg,Number(t.swipe_date),claimed) :
          t.active && msg.active>=0 && !claimed.has(msg.active) ? msg.active :
          msg.swipes.findIndex((_,i) => !claimed.has(i));
        if (idx<0) {
          if (!byDate && player) await tx`UPDATE v4_telling SET player=${player} WHERE seq=${t.seq} AND id=${t.id}`;
          continue;
        }
        claimed.set(idx,t.id);
        await tx`UPDATE v4_telling SET idx=${idx},reply=${msg.swipes[idx]},player=${player}
          WHERE seq=${t.seq} AND id=${t.id}`;
        await tx`UPDATE ${takes} SET provenance=provenance || jsonb_build_object('swipeIndex',${idx}::int)
          WHERE world_id=${c.world} AND branch_id=${c.branch} AND turn_seq=${t.seq} AND take_id=${t.id}`;
      }
      if (page.length<200) break;
      c.sample();
    }
  }
  if (!lead) return false;
  const seq = Number(lead.seq);
  for (const [idx,reply] of msg.swipes.entries()) {
    if (claimed.has(idx)) continue;
    const id = uuid("v4-lumi-swipe",c.world,c.branch,msg.id,idx), swipeDate = msg.dates[idx] ?? null;
    const provenance = {stateSeq:seq,message:msg.id,swipeIndex:idx,swipeDate,source:"lumiverse_swipe",
      ...((msg.systemOnly || lead.system_only) && {systemOnly:true})};
    await tx`INSERT INTO ${takes} (world_id,branch_id,turn_seq,take_id,swipe_mode,prng_seed,provenance,created_at)
      VALUES (${c.world},${c.branch},${seq},${id},${idx===0 ? "initial":"another_telling"},
        ${BigInt("0x"+sha(id).slice(0,16)).toString()},${tx.json(provenance)},
        ${milliseconds(swipeDate) || msg.sent || c.created}) ON CONFLICT DO NOTHING`;
    await tx`INSERT INTO v4_telling(seq,id,message,active,idx,reply,player,place)
      VALUES(${seq},${id},${msg.id},false,${idx},${reply},${player},${lead.place})`;
    claimed.set(idx,id);
    c.sample();
  }
  const active = claimed.get(msg.active);
  if (lead.active && !lead.selected && active && active!==lead.id) {
    await tx`UPDATE v4_telling set active=(id=${active}) where seq=${seq} and message=${msg.id}`;
    await tx`UPDATE ${tx.identifier(schema,"rpe_chronicle_turn")} t SET active_take_id=${active}
      WHERE world_id=${c.world} AND branch_id=${c.branch} AND turn_seq=${seq}
        AND EXISTS (SELECT 1 FROM v4_telling WHERE seq=${seq} AND id=${active} LIMIT 1)`;
  }
  return true;
}

async function greeting(c: Scope, schema: Schema, text: string) {
  const {tx} = c;
  await tx`INSERT INTO ${tx.identifier(schema,"rpe_world_opening")} AS o
    (world_id,opening_id,label,mode_preset,prose_template)
    SELECT world_id,'default',title,'solo_play',${text} FROM ${tx.identifier(schema,"rpe_world")} WHERE world_id=${c.world} LIMIT 1
    ON CONFLICT(world_id,opening_id) DO UPDATE SET prose_template=excluded.prose_template
    WHERE btrim(o.prose_template)=''`;
  const id = uuid("v4-lumi-opening",c.world,c.branch);
  const [created] = await tx`INSERT INTO ${tx.identifier(schema,"rpe_chronicle_turn")}
    (world_id,branch_id,turn_seq,active_take_id,workflow_kind,situations,phase_b1_status,phase_b2_status,created_at)
    SELECT ${c.world},${c.branch},1,${id},'line','{}','settled','settled',${c.created}
    WHERE NOT EXISTS (SELECT 1 FROM ${tx.identifier(schema,"rpe_chronicle_turn")}
      WHERE world_id=${c.world} AND branch_id=${c.branch} LIMIT 1) LIMIT 1 RETURNING turn_seq`;
  if (!created) return;
  await tx`INSERT INTO ${tx.identifier(schema,"rpe_chronicle_take")}
    (world_id,branch_id,turn_seq,take_id,swipe_mode,prng_seed,provenance,created_at)
    VALUES (${c.world},${c.branch},1,${id},'initial',${BigInt("0x"+sha(id).slice(0,16)).toString()},
      '{"stateSeq":1,"source":"lumiverse_opening"}',${c.created})`;
  await tx`INSERT INTO v4_telling(seq,id,active) VALUES(1,${id},true)`;
  await tx`UPDATE ${tx.identifier(schema,"rpe_branch")} SET head_seq=greatest(head_seq,1),head_turn_seq=greatest(head_turn_seq,1)
    WHERE world_id=${c.world} AND branch_id=${c.branch}`;
  c.seq = Math.max(c.seq,1);
}

export async function completeChronicle(c: Scope, schema: Schema, lumi?: LumiverseReader, pov?: string) {
  const {tx} = c, turns = tx.identifier(schema,"rpe_chronicle_turn"), takes = tx.identifier(schema,"rpe_chronicle_take");
  const beats = tx.identifier(schema,"rpe_chronicle_beat");
  const branch = tx`world_id=${c.world} AND branch_id=${c.branch}`;
  await tx`TRUNCATE v4_telling,v4_original`;
  await tx`INSERT INTO v4_telling(seq,id,message,swipe_date,active,selected,preferred,place,system_only)
    SELECT turn_seq,k.take_id,k.provenance->>'message',k.provenance->>'swipeDate',t.active_take_id=k.take_id,
      k.provenance->>'v4Selected'='true',k.provenance->>'v4PlayerInput'='true',o.place,k.provenance->>'systemOnly'='true'
      FROM ${takes} k JOIN ${turns} t USING(world_id,branch_id,turn_seq)
      LEFT JOIN v4_origin o ON o.id=coalesce(k.provenance->>'legacyId',k.take_id)
      WHERE ${branch} AND (k.provenance ? 'legacyId' OR k.provenance->>'message' IS NOT NULL)
        AND k.provenance->>'source' IS DISTINCT FROM 'lumiverse_swipe'`;
  let opening = "";
  if (lumi) {
    let input: string[] = [];
    const standalone=schema==="pg_temp" && !(await tx`select from v4_telling limit 1`).length;
    let seq=c.fork ?? 0, responses=0;
    for (const msg of lumi.messages(c.chatId ?? c.sourceBranch,c.active)) {
      c.sample();
      if (msg.user && !msg.systemOnly) {
        if (msg.text.trim()) input.push(msg.text);
      } else {
        if (standalone && (msg.index>0 || c.fork || msg.systemOnly)) {
          if (c.fork && ++responses<=c.fork && msg.index<=c.fork*2) { input=[]; continue; }
          const id=uuid("lumi",c.branch,msg.id);
          seq++;
          await tx`insert into ${turns}(world_id,branch_id,turn_seq,active_take_id,workflow_kind,situations,
            phase_b1_status,phase_b2_status,created_at) values(${c.world},${c.branch},${seq},${id},'line','{}','settled','settled',${msg.sent})`;
          await tx`insert into ${takes}(world_id,branch_id,turn_seq,take_id,swipe_mode,prng_seed,provenance,created_at)
            values(${c.world},${c.branch},${seq},${id},'initial',${BigInt("0x"+sha(id).slice(0,16)).toString()},
              ${tx.json({message:msg.id,source:"lumiverse"})},${msg.sent})`;
          await tx`insert into v4_telling(seq,id,message,active) values(${seq},${id},${msg.id},true)`;
          c.seq=Math.max(c.seq,seq);
        }
        const matched=await matchMessage(c,schema,msg,!msg.systemOnly && input.length ? input.join("\n\n") : null);
        if (msg.systemOnly) continue;
        if (matched) input=[];
        else if (msg.index===0 && msg.text.trim() && !c.fork) opening=msg.text;
      }
    }
  }
  // The world template and the rendered beat have separate ownership. A
  // curated template must survive even when this branch began differently.
  if (opening) await greeting(c,schema,opening);
  if (!(await tx`SELECT 1 FROM v4_telling LIMIT 1`).length) return;
  await tx`UPDATE ${turns} t SET player_input_raw=CASE
      WHEN m.preferred AND nullif(btrim(o.player),'') IS NOT NULL AND o.player IS DISTINCT FROM k.provenance->>'authorIntent'
        AND k.provenance->>'seat' IS DISTINCT FROM 'user' THEN o.player
      WHEN m.preferred AND nullif(btrim(t.player_input_raw),'') IS NOT NULL
        AND t.player_input_raw IS DISTINCT FROM k.provenance->>'authorIntent' THEN t.player_input_raw
      WHEN m.player IS NOT NULL THEN m.player
      WHEN o.player IS NOT NULL AND o.player IS DISTINCT FROM k.provenance->>'authorIntent' THEN o.player
      WHEN t.player_input_raw=k.provenance->>'authorIntent' THEN NULL ELSE t.player_input_raw END
    FROM v4_telling m JOIN ${takes} k ON k.world_id=${c.world} AND k.branch_id=${c.branch}
      AND k.turn_seq=m.seq AND k.take_id=m.id
    LEFT JOIN v4_origin o ON o.id=coalesce(k.provenance->>'legacyId',k.take_id)
    WHERE t.world_id=${c.world} AND t.branch_id=${c.branch} AND t.turn_seq=m.seq AND m.active`;
  // A Lumiverse swipe can become active without inheriting the legacy
  // provenance. Check the whole turn, including previously migrated swipes.
  const isIntent = (seq: Fragment, text: Fragment) => tx`EXISTS (
    SELECT 1 FROM ${takes} k LEFT JOIN v4_origin o ON o.id=coalesce(k.provenance->>'legacyId',k.take_id)
    WHERE k.world_id=${c.world} AND k.branch_id=${c.branch} AND k.turn_seq=${seq}
      AND (${text}=k.provenance->>'authorIntent' OR ${text}=o.intent))`;
  await tx`UPDATE ${turns} t SET player_input_raw=NULL WHERE ${branch} AND t.player_input_raw IS NOT NULL
    AND EXISTS (SELECT 1 FROM v4_telling m WHERE m.seq=t.turn_seq)
    AND ${isIntent(tx`t.turn_seq`,tx`t.player_input_raw`)}`;
  // Hold original beats on the PG side so arbitrary explicit part lists can
  // be reindexed without collisions, loss of receipt IDs or a whole-chat read.
  await tx`WITH original AS (
    DELETE FROM ${beats} b USING v4_telling m WHERE b.world_id=${c.world} AND b.branch_id=${c.branch}
      AND b.turn_seq=m.seq AND b.take_id=m.id RETURNING b.*
    ) INSERT INTO v4_original SELECT * FROM original`;
  let cast = await speakers(c,schema,c.reality,pov);
  let reality = c.reality;
  let after: Doc|undefined;
  for (;;) {
    const [t] = await tx`SELECT m.*,t.player_input_raw,coalesce(b.reality_id,${c.reality}) AS reality,
        b.place_id,coalesce(b.world_clock_ms,0) AS clock,k.provenance->>'seat' AS seat,
        k.provenance->>'v4ExplicitParts'='true' AS explicit,k.provenance->>'systemOnly'='true' as system_only
      FROM v4_telling m JOIN ${turns} t ON t.world_id=${c.world} AND t.branch_id=${c.branch} AND t.turn_seq=m.seq
      JOIN ${takes} k ON (k.world_id,k.branch_id,k.turn_seq,k.take_id)=(t.world_id,t.branch_id,t.turn_seq,m.id)
      LEFT JOIN LATERAL (SELECT reality_id,place_id,world_clock_ms FROM v4_original
        WHERE ${branch} AND turn_seq=m.seq AND take_id=coalesce(
          (SELECT id FROM v4_telling WHERE seq=m.seq AND active AND message=m.message LIMIT 1),m.id)
        ORDER BY beat_index LIMIT 1) b ON true
      ${after ? tx`WHERE (seq,id)>(${after.seq},${after.id})` : tx``} ORDER BY seq,id LIMIT 1`;
    if (!t) return;
    after = t;
    let index = 0;
    const key = tx`${branch} AND turn_seq=${t.seq} AND take_id=${t.id}`;
    async function emit(name: string, raw: string, old?: Doc) {
      const rid = old?.reality_id ?? t.reality;
      if (rid!==reality) {
        cast = await speakers(c,schema,rid,rid===c.reality ? pov : undefined);
        reality = rid;
      }
      const {proseLiteral,speakerSpans} = sanitizeProseAndExtractSpeakers(hideIntent(raw),cast.people,true,{recoverMalformedMarkup:true});
      if (!proseLiteral.trim()) return;
      const spans = old?.speaker_spans?.length && old.prose_literal===proseLiteral ? old.speaker_spans : speakerSpans;
      await tx`INSERT INTO ${beats} (world_id,branch_id,turn_seq,take_id,beat_index,part_name,reality_id,place_id,
          world_clock_ms,prose_literal,speaker_spans,receipt_ids,membrane_acl)
        VALUES(${c.world},${c.branch},${t.seq},${t.id},${index},${name},${rid},
          ${old?.place_id ?? t.place_id ?? (t.place && unref(t.place)) ?? (schema==="pg_temp" ? null:cast.place) ?? null},${old?.world_clock_ms ?? t.clock},
          ${proseLiteral},${JSON.stringify(spans)}::text::jsonb,${old?.receipt_ids ?? []}::uuid[],
          ${tx.json(t.system_only ? {visibility:"secret",knownSeatIds:[]} : old?.membrane_acl ?? {visibility:"public",knownSeatIds:[]})})`;
      if (old?.receipt_ids?.length && old.beat_index!==index)
        await tx`UPDATE ${tx.identifier(schema,"rpe_kernel_receipt")} SET beat_index=${index}
          WHERE ${branch} AND literary_turn_seq=${t.seq} AND take_id=${t.id} AND op_kind='v4.change' AND beat_index=${old.beat_index}
            AND receipt_id=ANY(${old.receipt_ids}::uuid[])`;
      index++;
      c.sample();
    }
    // Explicit v4 parts keep their own content and links. Reserve the two
    // leading positions even when just one of those parts was already present.
    const [intro] = await tx`SELECT * FROM v4_original WHERE ${key} AND part_name='opening' ORDER BY beat_index LIMIT 1`;
    const [action] = await tx`SELECT a.*,${isIntent(tx`a.turn_seq`,tx`a.prose_literal`)} AS is_intent
      FROM v4_original a WHERE ${key} AND part_name='player-action' ORDER BY beat_index LIMIT 1`;
    if (intro || (Number(t.seq)===1 && opening)) await emit("opening",intro?.prose_literal || opening,intro);
    const player = action?.prose_literal && !action.is_intent ? action.prose_literal : t.player_input_raw;
    if (player?.trim() || action?.receipt_ids.length) await emit("player-action",player ?? "",action);
    let last = -1, replied = false;
    for (;;) {
      const [old] = await tx`SELECT * FROM v4_original WHERE ${key} AND beat_index>${last} ORDER BY beat_index LIMIT 1`;
      if (!old) break;
      last = old.beat_index;
      if (last===intro?.beat_index || last===action?.beat_index) continue;
      let text = old.prose_literal;
      if (old.part_name==="reply") {
        if (!replied && t.reply!=null && (!text || (schema==="pg_temp" && !t.explicit))) text = t.reply;
        replied = true;
        if (t.seat==="user" && (!text || text===player) && !old.receipt_ids.length) continue;
      }
      await emit(old.part_name,text,old);
    }
    if (!replied && t.reply!=null) await emit("reply",t.reply);
  }
}
