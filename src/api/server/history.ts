// API §§2.4 and 3. Preserve individual takes, truncate from a recoverable snapshot, and settle rehearsal deltas.
import { arr, obj, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { randomBytes } from "node:crypto";
import type { TransactionSql } from "postgres";
import { writeChunks } from "../../wiki/search";
import type { SpeakerSpan } from "../../pipeline/prose";
import { writeArticle, manualRule } from "../../wiki/compiler/articles";
import { scope } from "./template";
import { RPE_V5_CORE_TABLES } from "../../kernel/ddl";
import { branch, branchKey, conflict, empty, head, id, invalid, key, label, one, route, seq,
  type Change, type Context } from "./wire";

type Take = {
  turn: number; takeId: string; mode: string; clock: number; feedback?: string; seed?: string;
  provenance: Record<string, any>;
  beats: { beatIndex: number; proseLiteral: string; speakerSpans: SpeakerSpan[]; placeId?: string; worldClockMs?: number }[];
};
export async function writeTake({ w, b }: Context, { tx, r, receiptId }: Change, take: Take) {
  const { turn, takeId, mode, beats, provenance } = take;
  const seed = take.seed ?? randomBytes(8).readBigUInt64LE().toString();
  const visible = beats.length > 0 && !beats[0].placeId && provenance.newestInputMode === "normal";
  await tx`insert into rpe_v5.rpe_chronicle_take values
    (${w},${b},${turn},${takeId},${mode},${take.feedback ?? null},false,${turn - 1},${seed},
     ${tx.json({ ...provenance, public: visible, realityId: r })},${Date.now()})`;
  for (const beat of beats) {
    const { beatIndex, proseLiteral, speakerSpans } = beat;
    if (/<\/?font\b/i.test(proseLiteral)) invalid("Use plain text for a beat.");
    const clock = beat.worldClockMs ?? take.clock, place = beat.placeId ?? null;
    await tx`insert into rpe_v5.rpe_chronicle_beat values
      (${w},${b},${turn},${takeId},${beatIndex},'prose',${r},${place},${clock},${proseLiteral},
       ${tx.json(speakerSpans)},array[${receiptId}::uuid])`;
  }
  if (beats.length) await writeChunks(tx, beats.map(beat => ({
    worldId: w, branchId: b, realityId: r, turnSeq: turn, worldClockMs: beat.worldClockMs ?? take.clock,
    layer: 2, sourceKind: "beat", sourceId: takeId + ":" + beat.beatIndex, placeId: beat.placeId,
    speakerId: beat.speakerSpans[0]?.speakerEntityId, entityIds: beat.speakerSpans.map(span => span.speakerEntityId),
    membraneAcl: { visibility: visible ? "public" : "restricted", knownSeatIds: provenance.seatIds ?? [provenance.seat] },
    bodyText: beat.proseLiteral,
  })));
}

const tables = RPE_V5_CORE_TABLES.filter(t => !["rpe_world","rpe_world_opening","rpe_branch","rpe_media_asset"].includes(t));
export async function clearBranch(tx: TransactionSql, w: string, b?: string) {
  for (const table of tables) {
    const name = tx.identifier("rpe_v5",table);
    if (b) await tx`delete from ${name} where branch_id=${b}`;
    else if (["rpe_blueprint_tick_ledger","rpe_cast_sensory_inbox","rpe_cast_tier3_self","rpe_cast_private_desk"].includes(table))
      await tx`delete from ${name} where branch_id in (select branch_id from rpe_v5.rpe_branch where world_id=${w})`;
    else await tx`delete from ${name} where world_id=${w}`;
  }
}

export async function truncate(c: Context, q: { expectedHeadSeq?: number }) {
  const { sql, w, b } = c, turn = Number(c.params.turnSeq), back = turn - 1, snapshotId = key();
  return sql.begin(async tx => {
    await tx`select pg_advisory_xact_lock(hashtext(${w + ":" + b}))`;
    const h = await head(c, {}, tx);
    if (q.expectedHeadSeq != null && q.expectedHeadSeq !== h.n) conflict();
    one(await tx`select 1 from rpe_v5.rpe_chronicle_turn where world_id=${w} and branch_id=${b} and turn_seq=${turn}`);
    if ((await tx`select 1 from rpe_v5.rpe_branch where world_id=${w} and parent_branch_id=${b} and fork_turn_seq>=${turn}
      and disposition not in ('promoted','discarded') limit 1`).length) conflict();
    // Store removed rows in PostgreSQL, without loading a long history into JS.
    const removed = ["chronicle_beat","chronicle_take","chronicle_turn","entity_rev","kernel_receipt","cast_tier2_memory",
      "cast_sensory_inbox","growth_proposal","cast_objection","engine_friction","search_chunk","entity_relation","portal",
      "place_floor_plan","wiki_article","story_horizon","wiki_activation_state","blueprint_component","canon_proposal",
      "cast_tier1_slot","cast_tier3_self","cast_private_desk","media_binding"];
    for (const table of removed) {
      const field = table === "media_binding" ? "created_at_turn_seq" :
        ["cast_tier1_slot","cast_tier3_self","cast_private_desk"].includes(table) ? "updated_at_turn_seq" : "turn_seq";
      await tx`with gone as (delete from ${tx.identifier("rpe_v5","rpe_" + table)}
        where branch_id=${b} and ${tx.identifier(field)}>=${turn} returning *), saved as
        (select jsonb_agg(gone) as data from gone) insert into rpe_v5.rpe_branch_snapshot
        select ${snapshotId + ":" + table},${w},${b},${h.n},data,pg_column_size(data),${Date.now()} from saved where data is not null`;
    }
    await tx`delete from rpe_v5.rpe_kernel_head_ptr where branch_id=${b} and turn_seq>=${turn}`;
    await tx`insert into rpe_v5.rpe_kernel_head_ptr select distinct on(reality_id,entity_id)
      world_id,branch_id,reality_id,entity_id,turn_seq,receipt_id,kind,canonical_name,human_handle,standing,
      physical_parent#>>'{pose,placeId}',coalesce(physical_parent->>'parentEntityId',physical_parent->>'surfaceEntityId',
      physical_parent->>'hostEntityId'),physical_parent->>'mode',deleted from rpe_v5.rpe_entity_rev
      where world_id=${w} and branch_id=${b} order by reality_id,entity_id,turn_seq desc on conflict do nothing`;
    await tx`update rpe_v5.rpe_reality r set clock_epoch_ms=coalesce((select world_clock_ms from rpe_v5.rpe_kernel_receipt k
      where k.world_id=${w} and k.branch_id=${b} and k.reality_id=r.reality_id order by turn_seq desc limit 1),0)
      where world_id=${w} and branch_id=${b}`;
    one(await tx`update rpe_v5.rpe_branch set head_seq=${back},context_horizon_turn_seq=least(context_horizon_turn_seq,${back}),
      updated_at=${Date.now()} where world_id=${w} and branch_id=${b} and head_seq=${h.n} returning branch_id`);
    return { headSeq: back, snapshotId };
  });
}

const discovery = union([label,obj({ title: label, text: str(), slug: opt(id) })]);
const discoveries = obj({ layer1Truths: opt(arr(discovery)), layer4Horizons: opt(arr(discovery)) });
async function settle(c: Context, mode: string, q: Static<typeof discoveries>) {
  const { w, b, sql } = c, child = branchKey(w,c.params.rehearsalId);
  return sql.begin(async tx => {
    for (const name of [b,child]) await tx`select pg_advisory_xact_lock(hashtext(${w + ":" + name}))`;
    const h = await head(c, {}, tx);
    const source = one(await tx`select * from rpe_v5.rpe_branch where world_id=${w} and branch_id=${child}
      and parent_branch_id=${b} and disposition='rehearsal' for update`);
    if ((await tx`select 1 from rpe_v5.rpe_branch where world_id=${w} and parent_branch_id=${child}
      and disposition in ('live','archived','rehearsal') limit 1`).length) conflict();
    const promote = mode === "promote", disposition = promote ? "promoted" : "discarded";
    let n = h.n;
    if (promote) {
      if (h.n !== Number(source.fork_turn_seq)) conflict();
      n = Number(source.head_seq);
      const replace: Record<string,string[]> = {
        rpe_reality: ["reality_id"], rpe_kernel_head_ptr: ["reality_id","entity_id"], rpe_wiki_article: ["slug"],
        rpe_cast_private_desk: ["actor_id","doc_path"], rpe_cast_tier3_self: ["actor_id"],
        rpe_cast_tier1_slot: ["actor_id","slot_id"], rpe_wiki_backlink: ["from_slug"],
        rpe_secret_twin_hash: ["source_ref"], rpe_blueprint_component: ["reality_id","blueprint_id","component_id","entity_id"],
      };
      for (const table of tables) {
        const name = tx.identifier("rpe_v5",table);
        if (replace[table]) {
          const cols = replace[table].map(k => tx.identifier(k));
          await tx`delete from ${name} where branch_id=${b} and (${tx`,`.join(cols)}) in
            (select ${tx`,`.join(cols)} from ${name} where branch_id=${child})`;
        }
        await tx`update ${name} set branch_id=${b} where branch_id=${child}`;
      }
      await tx`update rpe_v5.rpe_branch set active_reality_id=${source.active_reality_id},
        sovereignty_profile=${tx.json(source.sovereignty_profile)} where world_id=${w} and branch_id=${b}`;
    } else {
      if (mode === "keep-discoveries") {
        const truths = q.layer1Truths ?? [], horizons = q.layer4Horizons ?? [];
        if (!truths.length && !horizons.length) invalid("Select discoveries to keep.");
        n++;
        for (const t of truths) {
          const a = typeof t === "string" ? { title: t, text: t } : t;
          await writeArticle(tx, scope(c, h), { seq: n, clock: h.clock, take: key(), sovereignty: h.sovereignty, now: Date.now() },
            { slug: a.slug ?? key(), title: a.title, markdownTemplate: a.text, layer: 1, membraneAcl: { visibility: "secret" },
              activationRule: { ...manualRule, audienceLayers: ["gm"] } }, false, true);
        }
        for (const t of horizons) await tx`insert into rpe_v5.rpe_story_horizon
          (world_id,branch_id,reality_id,horizon_id,turn_seq,kind,title,payload_jsonb)
          values (${w},${b},${h.r},${key()},${n},'horizon',${typeof t === "string" ? t : t.title},
            ${tx.json({ text: typeof t === "string" ? t : t.text })})`;
        await tx`insert into rpe_v5.rpe_kernel_receipt(receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,world_clock_ms,
          actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at) values
          (${key()},${w},${b},${h.r},${n},${key()},${h.clock},'owner',${mode},'{}',${tx.json(q)},
          'Kept rehearsal discoveries.',${tx.json(h.sovereignty)},${Date.now()})`;
      }
      await clearBranch(tx, w, child);
    }
    await tx`update rpe_v5.rpe_branch set disposition=${disposition},updated_at=${Date.now()} where world_id=${w} and branch_id=${child}`;
    one(await tx`update rpe_v5.rpe_branch set head_seq=${n},updated_at=${Date.now()} where world_id=${w}
      and branch_id=${b} and head_seq=${h.n} returning branch_id`);
    return { disposition, headSeq:n, archiveSessions:[source.rph_session_id] };
  });
}
const path = branch + "/rehearsals/:rehearsalId/";
export const resolveRehearsal = [
  route("POST",path+"promote","owner",empty,c => settle(c,"promote",{})),
  route("POST",path+"discard","owner",empty,c => settle(c,"discard",{}),"main"),
  route("POST",path+"keep-discoveries","owner",discoveries,(c,q) => settle(c,"keep-discoveries",q)),
];
