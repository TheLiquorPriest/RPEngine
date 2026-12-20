// API chapters 2–3, CORE §§2.1, 6.2, 10.2. Branch-scoped chronological reads, receipts and editorial takes.
import { arr, bool, int, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { fiveChannelInputSchema, newestInputModeSchema, pacingPolicySchema, sovereigntyProfileSchema, storySourceModeSchema,
  swipeModeSchema, turnWorkflowKindSchema, worldSurfaceVoiceSchema } from "../../kernel/types";
import { ancestry, branch, branchKey, commit, conflict, empty, head, id, invalid, key, label, missing, one,
  page, revision, route, seq, shortId, slice, wire, world, type Context, type Route } from "../server/wire";
import { parseFiveChannelInput, sanitizeProseAndExtractSpeakers, type CastSpeaker, type SpeakerSpan } from "../../pipeline/prose";
import { revisions } from "../server/entities";
import { clearBranch, resolveRehearsal, truncate, writeTake } from "../server/history";

const worldFields = { surfaceVoice: opt(worldSurfaceVoiceSchema), defaultSovereignty: opt(sovereigntyProfileSchema) };
const forkAsk = obj({ parentBranchId: id, forkTurnSeq: opt(seq), label, openingId: opt(id), branchId: opt(id) });
const rehearsal = obj({ forkTurnSeq: opt(seq), label: opt(label) });
const turns = branch + "/turns/:turnSeq";
const send = obj({ rawInput: opt(str()), newestInputMode: opt(newestInputModeSchema), channels: opt(fiveChannelInputSchema),
  oocMode: opt(oneOf(["turn_direction", "pure_ruling"])), pacingPolicy: opt(pacingPolicySchema),
  workflowOverride: opt(turnWorkflowKindSchema), prefillPrefix: opt(str()),
  attachmentMediaHashes: opt(arr(str({ pattern: "^[a-f0-9]{64}$" }))), ...revision, expectedHeadSeq: seq });
const revise = obj({ ...revision, fromBeatIndex: opt(int({ minimum: 1 })), instructions: opt(label),
  previewOnly: opt(bool()), editedProse: opt(str({ minLength: 1 })) });
const edit = obj({ ...revision, editedProse: str({ minLength: 1 }) });
const swipe = obj({ mode: swipeModeSchema, feedback: opt(str()), ...revision });

async function fork(c: Context, q: Static<typeof forkAsk> | Static<typeof rehearsal>) {
  const { w, sql } = c, live = "parentBranchId" in q;
  const parent = live ? branchKey(w, q.parentBranchId) : c.b;
  const name = live ? q.branchId! : c.params.rehearsalId, b = branchKey(w, name);
  return sql.begin(async tx => {
    await tx`select pg_advisory_xact_lock(hashtext(${w + ":" + parent}))`;
    const row = one(await tx`select * from rpe_v5.rpe_branch where world_id=${w} and branch_id=${parent}
      and disposition in ('live','rehearsal') for update`);
    const at = q.forkTurnSeq ?? Number(row.head_seq);
    if (at > Number(row.head_seq)) invalid();
    const opener = live && q.openingId ? one(await tx`select * from rpe_v5.rpe_world_opening where world_id=${w}
      and opening_id=${q.openingId}`) : undefined;
    const lineage = [...row.ancestry.map((a: { branchId: string; maxSeq: number }) =>
      ({ ...a, maxSeq: Math.min(at, a.maxSeq) })), { branchId: parent, maxSeq: at }];
    const child = one(await tx`insert into rpe_v5.rpe_branch
      (world_id,branch_id,parent_branch_id,fork_turn_seq,lineage_path,ancestry,disposition,label,head_seq,active_reality_id,
       sovereignty_profile,story_source_mode,rph_session_id,created_at,updated_at)
      values (${w},${b},${parent},${at},${row.lineage_path + ".b" + key().replaceAll("-", "")},${tx.json(lineage)},
       ${live ? "live" : "rehearsal"},${q.label ?? "Rehearsal"},${at},${row.active_reality_id},${tx.json(row.sovereignty_profile)},
       ${row.story_source_mode},${c.session!},${Date.now()},${Date.now()})
      returning branch_id,parent_branch_id,head_seq,fork_turn_seq,disposition,label,lineage_path,active_reality_id`);
    await tx`insert into rpe_v5.rpe_reality select world_id,${b},reality_id,label,'turn_snapshot_copy',source_world_id,
      source_revision_id,${at},coalesce(${opener?.initial_clock_ms ?? null},(select world_clock_ms from rpe_v5.rpe_kernel_receipt k
       where k.world_id=${w} and k.branch_id=${parent} and k.reality_id=r.reality_id and k.turn_seq<=${at}
       order by turn_seq desc limit 1),case when ${at}=${row.head_seq}::bigint then clock_epoch_ms else 0 end),
      clock_rate_ratio,active_scene,linked_world_id from rpe_v5.rpe_reality r where world_id=${w} and branch_id=${parent}`;
    if (opener) await tx`insert into rpe_v5.rpe_kernel_receipt
      (receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,world_clock_ms,actor_seat,op_kind,before_slice,after_slice,
       target_place_id,worded_summary,sovereignty_snapshot,created_at) values (${key()},${w},${b},${row.active_reality_id},${at},
       ${key()},${opener.initial_clock_ms},'owner','opening','{}',${tx.json(opener)},${opener.initial_place_id},${opener.label},
       ${tx.json(row.sovereignty_profile)},${Date.now()})`;
    return { ...wire(child), ...(!live && { rehearsalId: name, scopeEstimate: { forkTurnSeq: at, inheritedSlices: lineage.length } }) };
  });
}

async function speakers(c: Context, q: { realityId?: string }, text: string): Promise<CastSpeaker[]> {
  if (!/[<"“]/.test(text)) return [];
  const { sql, w, viewer } = c, h = await head(c,q), seat = viewer.seatId ?? "";
  const rows = await sql`select entity_id,canonical_name,human_handle,speaker_color from (${revisions(sql,w,h)}) e
    where kind='person' and not deleted and (${viewer.veilPolicy === "open"} or entity_id=${seat}
      or state_json->>'public'='true' or state_json->'knownBySeatIds' ? ${seat})
      and (strpos(${text},entity_id)>0 or strpos(${text},canonical_name)>0 or strpos(${text},human_handle)>0
        or strpos(lower(${text}),lower(speaker_color))>0)
    order by entity_id limit 201`;
  if (rows.length > 200) invalid("Too many speakers in this passage.");
  return rows.map(r => ({ entityId:r.entity_id,canonicalName:r.canonical_name,humanHandle:r.human_handle,speakerColor:r.speaker_color }));
}

function clean(text: string, cast: CastSpeaker[]) {
  // Only explicit attribution is authoritative here. The cast was selected from
  // matching input, which can also include a name used solely in private thought.
  try { return sanitizeProseAndExtractSpeakers(text,cast,false); }
  catch (e) {
    if (e instanceof TypeError) invalid(e.message);
    throw e;
  }
}

async function submit(c: Context, q: Static<typeof send>) {
  const cast = await speakers(c,q,[q.rawInput,q.prefillPrefix,q.channels?.action,q.channels?.speech].join("\n"));
  const input = clean(q.rawInput ?? "",cast), raw = input.proseLiteral;
  const parsed = parseFiveChannelInput(raw,q.channels,q.workflowOverride === "ruling" ? "pure_ruling" : q.oocMode,q.newestInputMode);
  const channels = { ...parsed.channels }, pure = parsed.oocMode === "pure_ruling";
  if (pure && !(channels.ooc?.trim() || raw.trim())) invalid("Enter a question or ruling.");
  const prose: { proseLiteral:string; speakerSpans:SpeakerSpan[] }[] = [];
  if (q.prefillPrefix && !pure) {
    const prefix = clean(q.prefillPrefix,cast);
    if (prefix.proseLiteral.trim()) prose.push({ ...prefix,speakerSpans:[...prefix.speakerSpans] });
  }
  const spans = { speech:[] as SpeakerSpan[],action:[] as SpeakerSpan[] };
  let cursor = 0;
  for (const range of parsed.visibleRanges) {
    while (input.speakerSpans[cursor]?.end <= range.start) cursor++;
    for (let i = cursor; input.speakerSpans[i]?.start < range.end; i++) {
      const span = input.speakerSpans[i], shift = range.channelStart - range.start;
      spans[range.key].push({ ...span,start:Math.max(span.start,range.start)+shift,end:Math.min(span.end,range.end)+shift });
    }
  }
  for (const kind of ["action","speech"] as const) {
    if (q.channels?.[kind] != null) {
      const result = clean(q.channels[kind],cast);
      channels[kind] = result.proseLiteral;
      spans[kind] = [...result.speakerSpans];
    }
    const proseLiteral = channels[kind], speakerSpans = spans[kind];
    if (parsed.diegeticText && proseLiteral?.trim()) {
      if (kind === "speech" && !speakerSpans.length)
        speakerSpans.push({ start:0,end:proseLiteral.length,speakerEntityId:c.viewer.seatId ?? "owner" });
      prose.push({ proseLiteral,speakerSpans });
    }
  }
  if (!pure && !prose.length && !Object.values(channels).some(v => v.trim()) && !raw.trim() && !q.attachmentMediaHashes?.length) invalid();
  return commit(c, q, pure ? "ruling" : "send", async state => {
    const { tx, n, r, receiptId } = state, { w, b } = c, takeId = key(), now = Date.now();
    const workflow = pure ? "ruling" : q.workflowOverride ?? (channels.speech && !channels.action ? "line" : "scene");
    const clock = state.clock + (pure ? 0 : state.rate * 1000);
    const situations = [workflow, ...(q.prefillPrefix ? ["prefill"] : []), ...(n === 1 ? ["new"] : [])];
    if (q.attachmentMediaHashes?.length) {
      const assets = await tx`select media_sha256 from rpe_v5.rpe_media_binding where world_id=${w} and branch_id=${b}
        and media_sha256=any(${q.attachmentMediaHashes}::text[]) and (${c.viewer.veilPolicy === "open"} or
          membrane_visibility->'seatIds' ? ${c.viewer.seatId ?? ""}) group by media_sha256 limit 200`;
      if (assets.length !== new Set(q.attachmentMediaHashes).size) missing();
    }
    await tx`insert into rpe_v5.rpe_chronicle_turn
      (world_id,branch_id,turn_seq,active_take_id,workflow_kind,situations,player_input_raw,player_channels,
       phase_b1_status,phase_b2_status,created_at) values
      (${w},${b},${n},${takeId},${workflow},${situations}::text[],${q.rawInput ?? null},${tx.json(channels)},'settled',
       ${pure ? "settled" : "pending"},${now})`;
    const seat = c.viewer.seatId ?? "owner";
    // A table utterance is addressed to witnesses in this place, never to a different scene.
    const [speaker] = pure ? [] : await tx`select place_id from rpe_v5.rpe_kernel_head_ptr
      where branch_id=${b} and reality_id=${r} and entity_id=${seat} and not deleted`;
    const place = speaker?.place_id;
    const witnesses = place ? await tx`select entity_id from rpe_v5.rpe_kernel_head_ptr where branch_id=${b}
      and reality_id=${r} and kind='person' and place_id=${place} and not deleted and entity_id<>${seat}
      order by entity_id limit 200` : [];
    const beats = prose.map((beat,i) => ({ ...beat,beatIndex:i+1,placeId:place }));
    await writeTake(c, state, { turn: n, takeId, mode: "initial", beats, clock, provenance: {
      seat, seatIds:[seat,...witnesses.map(w => w.entity_id)], newestInputMode: q.newestInputMode ?? "normal", pacingPolicy: q.pacingPolicy ?? "reply_first_stream_early",
      attachmentMediaHashes: q.attachmentMediaHashes ?? [], oocMode: pure ? "pure_ruling" : "turn_direction" } });
    if (witnesses.length && beats.length) {
      await tx`insert into rpe_v5.rpe_cast_sensory_inbox
        (sensory_id,branch_id,reality_id,actor_id,turn_seq,beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
        select gen_random_uuid(),branch_id,reality_id,actor_id,turn_seq,beat_index,${receiptId},'clear',prose_literal,'heard_waiting'
        from rpe_v5.rpe_chronicle_beat cross join unnest(${witnesses.map(v => v.entity_id)}::text[]) actor_id
        where world_id=${w} and branch_id=${b} and turn_seq=${n} and take_id=${takeId}`;
    }
    if (!pure) await tx`update rpe_v5.rpe_reality set clock_epoch_ms=${clock} where world_id=${w} and branch_id=${b} and reality_id=${r}`;
    const targets = [...new Set(beats.flatMap(beat => beat.speakerSpans.map(span => span.speakerEntityId)))];
    return { takeId, clock, place, targets, before: { worldClockMs: state.clock }, after: { turnSeq: n, takeId, workflowKind: workflow,
      worldClockMs: clock, clockAdvanceMs: clock - state.clock, beats, ...(pure && { ruling: channels.ooc ?? raw }) },
      summary: pure ? "Recorded a ruling." : "Recorded a turn." };
  });
}

type Edit = Static<typeof edit> | Static<typeof revise> | Static<typeof swipe>;
async function retell(c: Context, q: Edit, op: "edit" | "revise" | "swipe") {
  const { w, b, sql, params } = c, turn = Number(params.turnSeq);
  const h = await head(c, q);
  const original = one(await sql`select t.active_take_id,k.prng_seed::text,k.provenance,t.workflow_kind from
    rpe_v5.rpe_chronicle_turn t join rpe_v5.rpe_chronicle_take k using(world_id,branch_id,turn_seq)
    where world_id=${w} and branch_id=${b} and turn_seq=${turn} and k.take_id=t.active_take_id`);
  const previous = original.active_take_id;
  const old = await sql`select * from rpe_v5.rpe_chronicle_beat where world_id=${w} and branch_id=${b}
    and turn_seq=${turn} and take_id=${previous} and reality_id=${h.r} order by beat_index limit 200`;
  if (!old.length) missing();
  const from = "fromBeatIndex" in q && q.fromBeatIndex || 1;
  if (from > old.length) invalid();
  const mode = "mode" in q ? q.mode : "fromBeatIndex" in q && q.fromBeatIndex ? "partial_revise" : "historical_revise";
  const feedback = "mode" in q ? q.feedback : "instructions" in q ? q.instructions : undefined;
  const edited = "editedProse" in q && q.editedProse ? clean(q.editedProse,await speakers(c,q,q.editedProse)) : undefined;
  const replacement = edited?.proseLiteral;
  if (edited && !replacement?.trim()) invalid();
  const beats = old.slice(0, replacement ? from : undefined).map((v, i) => ({
    beatIndex: i + 1, proseLiteral: replacement && i + 1 === from ? replacement : v.prose_literal,
    speakerSpans: edited && i + 1 === from ? [...edited.speakerSpans] : v.speaker_spans, placeId: v.place_id, worldClockMs: v.world_clock_ms }));
  if ("previewOnly" in q && q.previewOnly) return { turnSeq: turn, fromBeatIndex: from, previous, beats, headSeq: h.n };
  return commit(c, { ...q, expectedHeadSeq: q.expectedHeadSeq ?? h.n }, op, async state => {
    const { tx } = state, takeId = key();
    const situation = op === "edit" ? turn < h.n ? "earlier" : "edited" : op;
    await tx`update rpe_v5.rpe_chronicle_turn set active_take_id=${takeId},situations=${[situation]}::text[],phase_b2_status='pending'
      where world_id=${w} and branch_id=${b} and turn_seq=${turn}`;
    await tx`delete from rpe_v5.rpe_search_chunk where world_id=${w} and branch_id=${b} and turn_seq=${turn} and source_kind='beat'`;
    await writeTake(c, state, { takeId, mode, turn, beats, feedback, clock: old[0].world_clock_ms,
      seed: mode === "afresh" ? undefined : original.prng_seed, provenance: { ...original.provenance, previous, fromBeatIndex: from } });
    if (replacement) {
      await tx`delete from rpe_v5.rpe_cast_tier2_memory where world_id=${w} and branch_id=${b} and source_receipt_ids &&
        array(select unnest(receipt_ids) from rpe_v5.rpe_chronicle_beat where world_id=${w} and branch_id=${b}
          and take_id=${previous} and turn_seq=${turn} and beat_index>=${from})`;
      await tx`update rpe_v5.rpe_cast_sensory_inbox set perceived_text=${replacement},encoding_state='heard_waiting',
        source_receipt_id=${state.receiptId} where branch_id=${b} and turn_seq=${turn} and beat_index=${from} and clarity='clear'`;
      await tx`delete from rpe_v5.rpe_cast_sensory_inbox where branch_id=${b} and turn_seq=${turn} and beat_index>${from}`;
    }
    return { takeId, before: { previous }, after: { turnSeq: turn, takeId, mode, situation, beats }, summary: "Saved a new take." };
  });
}

export const worlds: Route[] = [
  route("GET", "/worlds", "owner", obj({ cursor: page.cursor, limit: page.limit }), async ({ sql }, q) => {
    const rows = await sql`select w.*,counted.*, (select count(*)::int from rpe_v5.rpe_branch b where b.world_id=w.world_id
      and disposition='live') as active_branch_count, (select jsonb_agg(o) from (select opening_id as "openingId",label,
      mode_preset as "modePreset" from rpe_v5.rpe_world_opening where world_id=w.world_id order by sort_order,opening_id limit 50) o)
      as openings from rpe_v5.rpe_world w cross join lateral (select count(*)::int as entity_count,
        count(*) filter(where kind='place')::int as place_count,count(*) filter(where kind='person')::int as cast_count
        from rpe_v5.rpe_kernel_head_ptr where world_id=w.world_id and branch_id=w.world_id||':main' and not deleted) counted
      where w.world_id>${q.cursor ?? ""} order by w.world_id limit ${q.limit ?? 50}`;
    return rows.map(row => wire({ ...row, openings: row.openings ?? [] }));
  }),
  route("POST", "/worlds", "owner", obj({ title: label, ...worldFields }), async ({ sql, w, b, session }, q) => {
    const now = Date.now(), profile = q.defaultSovereignty ?? { master: 0.5 };
    return sql.begin(async tx => {
      const row = one(await tx`insert into rpe_v5.rpe_world (world_id,title,surface_voice,forged_sovereignty,default_sovereignty,created_at,updated_at)
        values (${w},${q.title},${q.surfaceVoice ?? "parchment"},${tx.json(profile)},${tx.json(profile)},${now},${now}) returning *`);
      await tx`insert into rpe_v5.rpe_branch
        (world_id,branch_id,lineage_path,disposition,label,sovereignty_profile,rph_session_id,created_at,updated_at)
        values (${w},${b},'main','live','Main',${tx.json(profile)},${session!},${now},${now})`;
      await tx`insert into rpe_v5.rpe_reality (world_id,branch_id,reality_id,label,source_kind,source_world_id,active_scene)
        values (${w},${b},'r1',${q.title},'world_revision',${w},true)`;
      return { ...wire(row), branchId: "main", realityId: "r1", headSeq: 0 };
    });
  }, "terminal"),
  route("GET", world, "owner", empty, async ({ sql, w }) => wire(one(await sql`select * from rpe_v5.rpe_world where world_id=${w}`))),
  route("PATCH", world, "owner", obj({ title: opt(label), archived: opt(bool()), ...worldFields }), async ({ sql, w }, q) => {
    if (!Object.keys(q).length) invalid();
    return wire(one(await sql`update rpe_v5.rpe_world set title=coalesce(${q.title ?? null},title),
      archived=coalesce(${q.archived ?? null},archived), surface_voice=coalesce(${q.surfaceVoice ?? null},surface_voice),
      default_sovereignty=coalesce(${q.defaultSovereignty ? sql.json(q.defaultSovereignty) : null},default_sovereignty),
      updated_at=${Date.now()},canon_rev=canon_rev+1 where world_id=${w} returning *`));
  }, "main"),
  route("DELETE", world, "owner", obj({ confirmationToken: id }), async ({ sql, w }, q) => {
    if (q.confirmationToken !== w) invalid("Confirm the world you want to delete.");
    return sql.begin(async tx => {
      one(await tx`select 1 from rpe_v5.rpe_world where world_id=${w} for update`);
      const sessions = await tx`select rph_session_id from rpe_v5.rpe_branch where world_id=${w} and disposition in ('live','rehearsal','archived') for update`;
      await clearBranch(tx, w);
      one(await tx`delete from rpe_v5.rpe_world where world_id=${w} returning world_id`);
      return { worldId:w, archiveSessions:sessions.map(s => s.rph_session_id) };
    });
  }),
  route("GET", world + "/openings", "owner", empty, async ({ sql, w }) =>
    (await sql`select * from rpe_v5.rpe_world_opening where world_id=${w} order by sort_order,opening_id limit 200`).map(wire)),
  route("POST", world + "/openings", "owner", obj({ openingId: opt(id), label, modePreset: oneOf(["play","table","showrun","workshop"]),
    proseTemplate: str(), initialPlaceId: opt(id), initialClockMs: opt(num()), sortOrder: opt(int()) }), async ({ sql, w }, q) =>
    wire(one(await sql`insert into rpe_v5.rpe_world_opening values (${w},${q.openingId ?? key()},${q.label},${q.modePreset},
      ${q.proseTemplate},${q.initialPlaceId ?? null},${q.initialClockMs ?? 0},${q.sortOrder ?? 0}) returning *`)), "main"),
  route("GET", world + "/branches", "owner", empty, async ({ sql, w }) =>
    (await sql`select branch_id,parent_branch_id,lineage_path,fork_turn_seq,disposition,head_seq,pinned,label,active_reality_id,
      story_source_mode,context_horizon_turn_seq,(select chapter_title from rpe_v5.rpe_chronicle_turn t where t.world_id=b.world_id
      and t.branch_id=b.branch_id and t.chapter_title is not null order by turn_seq desc limit 1) as chapter_milestone
      from rpe_v5.rpe_branch b where world_id=${w} and disposition not in ('discarded','promoted') order by lineage_path limit 200`).map(wire)),
  route("POST", world + "/branches", "owner", forkAsk, fork, "main"),
  route("PATCH", branch, "owner", obj({ label: opt(label), pinned: opt(bool()), archived: opt(bool()),
    storySourceMode: opt(storySourceModeSchema) }), async ({ sql, w, b }, q) => {
    if (!Object.keys(q).length) invalid();
    const updated = one(await sql`update rpe_v5.rpe_branch set label=coalesce(${q.label ?? null},label),pinned=coalesce(${q.pinned ?? null},pinned),
      disposition=coalesce(${q.archived == null ? null : q.archived ? "archived" : "live"},disposition),
      story_source_mode=coalesce(${q.storySourceMode ?? null},story_source_mode),updated_at=${Date.now()}
      where world_id=${w} and branch_id=${b} and disposition in ('live','archived') returning branch_id,label,pinned,disposition,story_source_mode,rph_session_id`);
    const { rph_session_id,...row } = updated;
    return { ...wire(row), updateSession:rph_session_id };
  }, "main"),
  route("DELETE", branch, "owner", empty, async ({ sql, w, b }) => sql.begin(async tx => {
    if (shortId(b) === "main") invalid("Delete the world to remove its main branch.");
    one(await tx`select 1 from rpe_v5.rpe_branch where world_id=${w} and branch_id=${b} for update`);
    if ((await tx`select 1 from rpe_v5.rpe_branch where world_id=${w} and parent_branch_id=${b} and disposition in ('live','rehearsal','archived') limit 1`).length) conflict();
    await clearBranch(tx, w, b);
    const row = one(await tx`delete from rpe_v5.rpe_branch where world_id=${w} and branch_id=${b} returning rph_session_id`);
    return { branchId:shortId(b), archiveSessions:[row.rph_session_id] };
  })),
  route("GET", branch + "/realities", "play", empty, async c => {
    const { sql, w, b, viewer } = c, h = await head(c, {});
    const rows = await sql`select * from rpe_v5.rpe_reality r where world_id=${w} and branch_id=${b} and
      (${viewer.veilPolicy === "open"} or reality_id=${h.r} or exists(select 1 from rpe_v5.rpe_cast_sensory_inbox i
        where i.branch_id=${b} and i.actor_id=${viewer.seatId ?? null} and i.reality_id=r.reality_id)) order by reality_id limit 200`;
    return rows.map(row => viewer.veilPolicy === "open" ? wire(row) : { realityId: row.reality_id, label: row.label,
      activeScene: row.active_scene, clockEpochMs: row.clock_epoch_ms });
  }),
  route("POST", branch + "/realities", "owner", obj({ ...revision, label, sourceKind: opt(oneOf(["world_revision","turn_snapshot_copy","blank_pocket"])),
    sourceWorldId: opt(id), sourceRevisionId: opt(id), sourceTurnSeq: opt(seq), clockEpochMs: opt(num()),
    clockRateRatio: opt(num({ minimum: 0 })), activeScene: opt(bool()), linkedWorldId: opt(id) }), async (c, q) =>
    commit(c, { expectedHeadSeq: q.expectedHeadSeq }, "reality", async ({ tx }) => {
      const realityId = q.realityId ?? key(), { w, b } = c;
      if (q.activeScene) {
        await tx`update rpe_v5.rpe_reality set active_scene=false where world_id=${w} and branch_id=${b}`;
        await tx`update rpe_v5.rpe_branch set active_reality_id=${realityId} where world_id=${w} and branch_id=${b}`;
      }
      const row = one(await tx`insert into rpe_v5.rpe_reality values (${w},${b},${realityId},${q.label},
        ${q.sourceKind ?? "blank_pocket"},${q.sourceWorldId ?? w},${q.sourceRevisionId ?? null},${q.sourceTurnSeq ?? null},
        ${q.clockEpochMs ?? 0},${q.clockRateRatio ?? 1},${q.activeScene ?? false},${q.linkedWorldId ?? null}) returning *`);
      return { after: wire(row), summary: "Added a reality." };
    })),
  route("GET", branch + "/sovereignty", "owner", empty, async ({ sql, w, b }) => {
    const r = one(await sql`select sovereignty_profile,forged_sovereignty from rpe_v5.rpe_branch join rpe_v5.rpe_world using(world_id)
      where world_id=${w} and branch_id=${b}`);
    return { ...r.sovereignty_profile, forgedSovereignty: r.forged_sovereignty };
  }),
  route("PUT", branch + "/sovereignty", "owner", sovereigntyProfileSchema, async (c,q) => commit(c, {}, "sovereignty", async h => {
    await h.tx`update rpe_v5.rpe_branch set sovereignty_profile=${h.tx.json(q)} where world_id=${c.w} and branch_id=${c.b}`;
    return { before: h.sovereignty, after: { ...q }, summary: "Changed the sovereignty profile." };
  }), "main"),
  route("POST", branch + "/rehearsals", "owner", rehearsal, fork, "main"),
  ...resolveRehearsal,
  route("POST", branch + "/turns/send", "play", send, submit),
  route("POST", turns + "/swipe", "owner", swipe, (c,q) => retell(c,q,"swipe")),
  route("POST", turns + "/revise", "owner", revise, (c,q) => retell(c,q,"revise")),
  route("PATCH", turns + "/edit", "owner", edit, (c,q) => retell(c,q,"edit")),
  route("DELETE", turns, "owner", obj({ expectedHeadSeq: opt(seq) }), truncate),
  route("GET", turns + "/forensics", "owner", empty, async ({ sql, w, b, params }) => {
    const turn = Number(params.turnSeq);
    const rows = await sql`select * from rpe_v5.rpe_kernel_receipt where world_id=${w} and branch_id=${b}
      and turn_seq=${turn} order by beat_index,created_at limit 200`;
    if (!rows.length) missing();
    const takes = await sql`select *,prng_seed::text as seed from rpe_v5.rpe_chronicle_take where world_id=${w}
      and branch_id=${b} and turn_seq=${turn} order by created_at limit 200`;
    const friction = await sql`select * from rpe_v5.rpe_engine_friction where world_id=${w} and branch_id=${b} and turn_seq=${turn} limit 200`;
    return { receipts: rows.map(wire), takes: takes.map(wire), friction: friction.map(wire) };
  }),
  route("GET", branch + "/chronicle", "play", obj({ ...page, beforeTurnSeq: opt(seq), afterTurnSeq: opt(seq) }), async (c,q) => {
    const { sql, w, viewer } = c, h = await head(c,q), limit = Math.min(q.limit ?? 50, 100);
    if (q.cursor && !/^\d+$/.test(q.cursor)) invalid();
    const permitted = sql`(a.provenance->>'realityId'=${h.r} or a.provenance->>'realityId' is null)
      and (${viewer.veilPolicy === "open"} or a.provenance->>'seat'=${viewer.seatId ?? "owner"}
        or a.provenance->'seatIds' ? ${viewer.seatId ?? "owner"} or a.provenance->>'public'='true')`;
    const rows = await sql`with lineage as (${ancestry(sql,h)}), windowed as (
      select distinct on (t.turn_seq) t.* from lineage l cross join lateral (select e.*,a.starred,a.provenance
        from rpe_v5.rpe_chronicle_turn e join rpe_v5.rpe_chronicle_take a using(world_id,branch_id,turn_seq)
        where e.world_id=${w} and e.branch_id=l.bid and e.turn_seq<=l.cap and e.turn_seq<${Number(q.cursor ?? q.beforeTurnSeq ?? h.at + 1)}
        and e.turn_seq>${q.afterTurnSeq ?? 0} and a.take_id=e.active_take_id and ${permitted}
        order by e.turn_seq desc limit ${limit + 1}) t order by t.turn_seq desc,l.ord desc)
      select t.turn_seq,t.active_take_id,t.workflow_kind,t.situations,t.phase_b1_status,t.phase_b2_status,t.bookmarked,t.chapter_title,
        (select count(*)::int from rpe_v5.rpe_chronicle_take k where k.world_id=t.world_id and k.branch_id=t.branch_id
         and k.turn_seq=t.turn_seq) as take_count, t.starred,
        case when ${viewer.veilPolicy === "open"} or t.provenance->>'seat'=${viewer.seatId ?? "owner"} then t.player_channels end as channels,
        (select jsonb_agg(jsonb_build_object('beatIndex',beat_index,'proseLiteral',prose_literal,'placeId',place_id,
         'speakerSpans',speaker_spans,'worldClockMs',world_clock_ms) order by beat_index) from rpe_v5.rpe_chronicle_beat
         where world_id=t.world_id and branch_id=t.branch_id and turn_seq=t.turn_seq and take_id=t.active_take_id and reality_id=${h.r}) as beats
      from windowed t order by turn_seq desc limit ${limit + 1}`;
    return { ...slice(rows.map(row => wire({ ...row, beats: row.beats ?? [] })), limit, t => String(t.turnSeq), h.at,h.r),
      contextHorizonTurnSeq: h.horizon };
  }),
  route("POST", branch + "/chronicle/unplayed-catchup", "owner", obj({ ...revision, fromTurnSeq: opt(seq), toTurnSeq: opt(seq) }),
    async (c,q) => commit(c,q,"unplayed", async ({ tx, at, r }) => {
      const rows = await tx`with pending as (select t.turn_seq from rpe_v5.rpe_chronicle_turn t where world_id=${c.w}
        and branch_id=${c.b} and turn_seq between ${q.fromTurnSeq ?? 1} and ${q.toTurnSeq ?? at} and phase_b1_status<>'settled'
        order by turn_seq limit 200 for update), indexed as (
        insert into rpe_v5.rpe_search_chunk(chunk_id,world_id,branch_id,reality_id,turn_seq,world_clock_ms,layer,source_kind,
          source_id,membrane_acl,body_text) select gen_random_uuid(),world_id,branch_id,reality_id,turn_seq,world_clock_ms,2,
          'beat',take_id||':'||beat_index,'{"visibility":"secret"}',prose_literal from pending join rpe_v5.rpe_chronicle_turn using(turn_seq)
          join rpe_v5.rpe_chronicle_beat using(world_id,branch_id,turn_seq) where world_id=${c.w} and branch_id=${c.b}
          and take_id=active_take_id and reality_id=${r})
        update rpe_v5.rpe_chronicle_turn set phase_b1_status='settled',phase_b2_status='pending',situations=array_append(situations,'unplayed')
        where world_id=${c.w} and branch_id=${c.b} and turn_seq in (select turn_seq from pending) returning turn_seq`;
      return { after: { recorded: rows.map(v => Number(v.turn_seq)) }, summary: "Indexed unrecorded turns." };
    })),
];
