// CORE §§15.1, 15.4. Recoverable startup maintenance, serialized with schema installation.
// The migration holds no disk files or connections and emits counts only, after COMMIT.
import type { Sql, TransactionSql } from "postgres";
import { flightLog, type FlightLogger } from "../log";
import { allocateCastColors } from "./colors-v53";

type Tx = TransactionSql;
type Speaker = {id:string;name:string;handle?:string;place?:string;color?:string};

// Keep bytes inside Postgres. At most 65,536 Unicode scalar values per chunk
// means <= 256 KiB even for an all-four-byte document. Small cold documents also
// need a chunk because Context Windows always reads cold payloads by digest.
async function archiveDesks(tx:Tx, now:number) {
  await tx`CREATE TEMP TABLE archived_v53 ON COMMIT DROP AS
    SELECT world_id,branch_id,actor_id,state_seq,deleted,retcon_fence_id,
      encode(sha256(convert_to(content_md,'UTF8')),'hex') hash,octet_length(content_md) bytes
    FROM rpe_v5.rpe_cast_private_desk WHERE doc_path='migration/v4.json'`;
  const chunks=await tx`WITH sources AS (
      SELECT DISTINCT ON (a.world_id,a.hash) a.world_id,a.hash,d.content_md
      FROM archived_v53 a JOIN rpe_v5.rpe_cast_private_desk d USING(world_id,branch_id,actor_id,state_seq)
      WHERE d.doc_path='migration/v4.json' AND NOT EXISTS (
        SELECT FROM rpe_v5.rpe_window_cold_chunk c WHERE c.world_id=a.world_id AND c.content_sha256=a.hash)
    ), pieces AS (
      SELECT world_id,hash,i,substring(content_md FROM i*65536+1 FOR 65536) body
      FROM sources CROSS JOIN LATERAL generate_series(0,greatest(0,(length(content_md)-1)/65536)) i
    ), ranges AS (
      SELECT *,sum(octet_length(body)) OVER (PARTITION BY world_id,hash ORDER BY i) last_byte FROM pieces
    ) INSERT INTO rpe_v5.rpe_window_cold_chunk(world_id,content_sha256,chunk_index,byte_start,byte_end,payload_text)
      SELECT world_id,hash,i,last_byte-octet_length(body),last_byte,body FROM ranges`;
  const archived=await tx`INSERT INTO rpe_v5.rpe_workspace_artifact(world_id,branch_id,scope_kind,rel_path,
      state_seq,owner_seat_id,visibility,cold_content_sha256,byte_size,is_cold_archive,content_sha256,metadata_jsonb,deleted,updated_at)
    SELECT world_id,branch_id,'window_desk','windows/cast-archive/'||actor_id||'/parts/migration/v4.json',
      state_seq,actor_id,'private_cast',hash,bytes,true,hash,
      jsonb_build_object('windowName','cast-archive/'||actor_id,'partName','migration/v4.json',
        'retconFenceId',retcon_fence_id),deleted,${now} FROM archived_v53`;
  const removed=await tx`DELETE FROM rpe_v5.rpe_cast_private_desk d USING archived_v53 a
    WHERE d.doc_path='migration/v4.json' AND (d.world_id,d.branch_id,d.actor_id,d.state_seq)=
      (a.world_id,a.branch_id,a.actor_id,a.state_seq)
      AND a.bytes=(SELECT sum(byte_end-byte_start) FROM rpe_v5.rpe_window_cold_chunk
        WHERE world_id=a.world_id AND content_sha256=a.hash)`;
  if (archived.count!==removed.count) throw new Error("Incomplete private desk archive");
  return {desksArchived:archived.count,coldChunks:chunks.count};
}

// Work in the original UTF-16 string. Never reserialize, sanitize or reflow
// historical prose to infer offsets. Only alternate when two voices are known.
function dialogue(text:string, cast:Speaker[], present:string[]) {
  const names=new Map<string,Speaker|null>();
  for (const p of cast) for (const spelling of new Set([p.name,p.handle,p.name.split(/\s+/)[0]])) {
    if (!spelling) continue;
    const key=spelling.toLowerCase();
    names.set(key,names.has(key) && names.get(key)!==p ? null:p);
  }
  const speech=/(?:said|says?|ask(?:s|ed)?|repl(?:y|ies|ied)|murmur(?:s|ed)?|whisper(?:s|ed)?|call(?:s|ed)?|answer(?:s|ed)?|shout(?:s|ed)?|add(?:s|ed)?|laugh(?:s|ed)?|breathe(?:s|d)?)\b/iu;
  function identify(clause:string,before:boolean) {
    const words=clause.toLowerCase().trim().replaceAll("*","").split(/[^\p{L}\p{N}'’-]+/u).filter(Boolean);
    if (before) words.reverse();
    for (let at=0;at<Math.min(3,words.length);at++) for (let n=Math.min(words.length-at,5);n>0;n--) {
      const part=words.slice(at,at+n);
      const p=names.get((before ? part.reverse():part).join(" "));
      if (p && (speech.test(clause) || before && /:\s*\**\s*$/.test(clause))) return p;
    }
  }
  const lines=[...text.matchAll(/“[^”\n]+”|"(?:[^"\\\n]|\\.)+"/gu)];
  const quotes=lines.map((m,i)=>{
    const start=m.index,end=start+m[0].length;
    const left=text.slice(i ? lines[i-1].index+lines[i-1][0].length : 0,start).split(/[.!?\n]/).at(-1)!;
    const right=text.slice(end,lines[i+1]?.index).split(/[.!?\n]/)[0];
    return {start,end,speaker:identify(right,false) ?? identify(left,true)};
  });
  const speakers=new Set(quotes.flatMap(q=>q.speaker?[q.speaker.id]:[]));
  if (speakers.size<2 && present.length<=2) for (const id of present) speakers.add(id);
  const pair=cast.filter(p=>speakers.has(p.id));
  let last:Speaker|undefined;
  return quotes.flatMap(({start,end,speaker},i)=>{
    const next=speaker ?? (pair.length===1 && present.length===1 ? pair[0] :
      pair.length===2 ? pair.find(p=>p!==last && (last || p!==quotes[i+1]?.speaker)) : undefined);
    if (!next) return [];
    last=next;
    return [{start,end,speakerEntityId:next.id,speakerColor:next.color,source:speaker?"clause":pair.length===1?"sole":"alternation"}];
  });
}

async function history(tx:Tx) {
  let count=0;
  let cursor:import("postgres").Row|undefined,scope="";
  const cast:Speaker[]=[];
  for (;;) {
    const page:import("postgres").Row[]=await tx`SELECT b.world_id,b.branch_id,b.reality_id,b.turn_seq,b.take_id,b.beat_index,
      b.prose_literal,b.place_id,b.membrane_acl->'knownSeatIds' witnesses,r.target_entity_ids actors
    FROM rpe_v5.rpe_chronicle_beat b JOIN rpe_v5.rpe_chronicle_turn t USING(world_id,branch_id,turn_seq)
    LEFT JOIN rpe_v5.rpe_kernel_receipt r ON r.receipt_id=b.receipt_ids[1] AND r.world_id=b.world_id
    WHERE t.phase_b1_status='settled' AND t.phase_b2_status='settled' AND b.speaker_spans='[]'::jsonb
      AND b.prose_literal ~ '["“]' ${cursor ? tx`AND (b.world_id,b.branch_id,b.reality_id,b.turn_seq,b.take_id,b.beat_index)>
      (${cursor.world_id},${cursor.branch_id},${cursor.reality_id},${cursor.turn_seq},${cursor.take_id},${cursor.beat_index})`:tx``}
      ORDER BY b.world_id,b.branch_id,b.reality_id,b.turn_seq,b.take_id,b.beat_index LIMIT 32`;
    if (!page.length) break;
    cursor=page.at(-1);
    for (const b of page) {
      const key=JSON.stringify([b.world_id,b.branch_id,b.reality_id]);
      if (scope!==key) {
        scope=key;
        cast.length=0;
        for (;;) {
          const actors=await tx`SELECT h.entity_id id,h.canonical_name name,h.human_handle handle,h.place_id place,
          s.speaker_color_oklch color FROM rpe_v5.rpe_kernel_head_ptr h LEFT JOIN LATERAL
          (SELECT speaker_color_oklch FROM rpe_v5.rpe_cast_seat_config s WHERE s.world_id=h.world_id
            AND s.branch_id=h.branch_id AND s.actor_id=h.entity_id ORDER BY state_seq DESC LIMIT 1) s ON true
        WHERE h.world_id=${b.world_id} AND h.branch_id=${b.branch_id} AND h.reality_id=${b.reality_id}
          AND h.kind='person' AND NOT h.deleted AND h.entity_id>${cast.at(-1)?.id ?? ""} ORDER BY h.entity_id LIMIT 128`;
          if (!actors.length) break;
          for (const a of actors) cast.push({id:a.id,name:a.name,handle:a.handle,place:a.place,color:a.color});
        }
      }
      let present=cast.filter(p=>b.actors?.includes(p.id));
      if (!present.length) present=cast.filter(p=>b.witnesses?.includes(p.id));
      if (!present.length && b.place_id) present=cast.filter(p=>p.place===b.place_id);
      const spans=dialogue(b.prose_literal,cast,present.map(p=>p.id));
      if (spans.length) count+=(await tx`UPDATE rpe_v5.rpe_chronicle_beat SET speaker_spans=${tx.json(spans)}
        WHERE world_id=${b.world_id} AND branch_id=${b.branch_id} AND turn_seq=${b.turn_seq}
          AND take_id=${b.take_id} AND beat_index=${b.beat_index} AND speaker_spans='[]'::jsonb`).count;
    }
  }
  return count;
}

export async function runV53StartupHygiene(sql:Sql,options:{nowMs?:number;flightLog?:Pick<FlightLogger,"info">}={}) {
  const now=options.nowMs ?? Date.now(),started=performance.now();
  const counts=await sql.begin(async tx=>{
    await tx`SELECT pg_advisory_xact_lock(7245001)`;
    // Retain quarantined_at as the history of explicit restores. A restored
    // replace must not be quarantined a second time at the next boot.
    const quarantined=await tx`UPDATE rpe_v5.rpe_guidance_artifact SET off_flag=true,
        quarantine_reason='legacy_v3_tool_override',quarantined_at=${now}
      WHERE NOT deleted AND NOT off_flag AND mode='replace' AND quarantined_at IS NULL AND
        (rel_path IN ('TURN.md','LORE-INDEX.md','PROMPT-MAP.md','.rules/skills-at-start.md','.rules/skills-due.md',
          '.rules/own-notes.md','.rules/window-care.md','.rules/window-handoff.md') OR
         CASE WHEN rel_path LIKE '.agents/%.md' THEN content ~ ${String.raw`\m(skill_load|file_read|TURN\.md|WRITING\.md|LORE-INDEX\.md)\M`}
           ELSE false END)`;
    const archived=await archiveDesks(tx,now);
    const compacted=await tx`WITH heads AS (
        SELECT DISTINCT ON (world_id,branch_id,reality_id,horizon_id) *
        FROM rpe_v5.rpe_story_horizon ORDER BY world_id,branch_id,reality_id,horizon_id,state_seq DESC
      ), ranked AS (
        SELECT world_id,branch_id,reality_id,horizon_id,state_seq,row_number() OVER
          (PARTITION BY world_id,branch_id,kind,lower(trim(title)),payload_jsonb->>'status'
           ORDER BY state_seq DESC,horizon_id,reality_id) rank FROM heads WHERE NOT deleted
      ) UPDATE rpe_v5.rpe_story_horizon h SET deleted=true FROM ranked r WHERE r.rank>1
        AND (h.world_id,h.branch_id,h.reality_id,h.horizon_id,h.state_seq)=
        (r.world_id,r.branch_id,r.reality_id,r.horizon_id,r.state_seq)`;
    const colors=await allocateCastColors(tx);
    const seeded=await tx`WITH candidates AS (
        SELECT b.world_id,b.branch_id,p.entity_id FROM rpe_v5.rpe_branch b CROSS JOIN LATERAL (
          SELECT h.entity_id FROM rpe_v5.rpe_kernel_head_ptr h JOIN rpe_v5.rpe_entity_rev e
            USING(world_id,branch_id,reality_id,entity_id,state_seq)
          LEFT JOIN LATERAL (SELECT player_persona,deleted FROM rpe_v5.rpe_cast_seat_config
            WHERE world_id=b.world_id AND branch_id=b.branch_id AND actor_id=h.entity_id
            ORDER BY state_seq DESC LIMIT 1) s ON true
          WHERE h.world_id=b.world_id AND h.branch_id=b.branch_id AND h.reality_id=b.active_reality_id
            AND NOT h.deleted AND h.kind='person' AND (e.state_json#>>'{attributes,pov}'='true'
              OR e.state_json#>>'{attributes,playing}'='user' OR (NOT s.deleted AND s.player_persona IS NOT NULL)
              OR h.entity_id=(SELECT coalesce(t.player_channels->>'authorSeatId',k.provenance->>'playerSeatId',
                  z.scene_focalizer_actor_id) FROM rpe_v5.rpe_chronicle_turn t JOIN rpe_v5.rpe_chronicle_take k
                  USING(world_id,branch_id,turn_seq) JOIN rpe_v5.rpe_chronicle_beat z USING(world_id,branch_id,turn_seq,take_id)
                WHERE t.world_id=b.world_id AND t.branch_id=b.branch_id AND k.take_id=t.active_take_id
                  AND z.beat_index=0 ORDER BY t.turn_seq LIMIT 1))
          ORDER BY (e.state_json#>>'{attributes,pov}'='true') DESC NULLS LAST,
            (NOT s.deleted AND s.player_persona IS NOT NULL) DESC NULLS LAST,h.entity_id LIMIT 1
        ) p WHERE b.active_pov_entity_id IS NULL
      ) UPDATE rpe_v5.rpe_branch b SET active_pov_entity_id=c.entity_id FROM candidates c
        WHERE b.world_id=c.world_id AND b.branch_id=c.branch_id AND b.active_pov_entity_id IS NULL`;
    const retired=await tx`UPDATE rpe_v5.rpe_display_style_rule SET enabled=false,engine_status='superseded_by_artifact_spec'
      WHERE NOT deleted AND (enabled OR engine_status<>'superseded_by_artifact_spec')
        AND concat_ws(' ',label,replace(pattern,chr(92),''),replacement_template) ~* ${'(\\[/?(phone|imsg)\\M|PHONE_MESSAGES_START)'}
        AND (engine_status='needs_craft_migration' OR replacement_template ~* '<[a-z]|style\\s*=|class\\s*=')`;
    const speakerBeats=await history(tx);
    return {quarantined:quarantined.count,...archived,horizonsCompacted:compacted.count,...colors,
      povSeeded:seeded.count,displayRulesRetired:retired.count,speakerBeats,effortMutated:0};
  });
  (options.flightLog ?? flightLog).info({area:"migration",event:"migration.v53_hygiene_done",
    message:"Finished v53 startup maintenance.",durationMs:performance.now()-started,data:counts});
  return counts;
}
