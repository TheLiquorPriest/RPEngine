// CORE §§2, 5 and 13.1. A v4 depth is zero-based. Preserve competing takes
// at that depth and resolve the selected one from the chat's visible path.
import { jsonOrText, parse, put, receipt, rows, sha, type Doc, type Scope } from "./staging";

function optionalJson(value: any) {
  if (typeof value !== "string" || !/^\s*[\[{]/.test(value)) return value;
  return parse(value);
}

interface Take { d: Doc; id: string; initial: boolean }

async function writeTake(c: Scope, turn: Doc, { d, id:takeId, initial }: Take, primary: boolean) {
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
    provenance:{...optionalJson(d.provenance),stateSeq:c.seq,seat:turn.kind,legacyId:turn.id,
      message:turn.message,swipeDate:d.swipe_date,status:turn.status,parent:turn.parent},created_at:d.created ?? c.created});
  let index = 0;
  async function beat(v: Doc) {
    const refs = optionalJson(v.receipt_ids ?? v.receiptIds);
    const beatIndex = v.beat_index ?? v.beatIndex ?? index;
    index = Number(beatIndex)+1;
    await put(tx,"chronicle_beat",{...key,beat_index:beatIndex,part_name:v.part_name ?? v.partName ?? "reply",
      reality_id:v.reality_id ?? v.reality ?? c.reality,place_id:v.place_id ?? v.placeId,
      world_clock_ms:v.world_clock_ms ?? c.clock,prose_literal:v.prose_literal ?? v.proseLiteral ?? v.prose ?? v.text ?? "",
      speaker_spans:optionalJson(v.speaker_spans ?? v.speakerSpans) ?? [],
      receipt_ids:refs?.map((r: string) => legacy.get(String(r)) ?? r) ?? ids});
  }
  const embedded = optionalJson(d.beats);
  if (embedded?.length) for (const entry of embedded) await beat(entry);
  else {
    let found = false;
    for await (const {d:entry} of rows(tx,tx`t='beat' AND coalesce(d->>'turn',d->>'turn_id')=${turn.id}
        AND coalesce(d->>'take_id',${takeId}::text)=${takeId}`,c.sample)) {
      await beat(entry);
      found = true;
    }
    if (!found) await beat(d);
  }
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
    await writeTake(at,turn,primary,true);
    const active = primary.id;
    const selected = chosen.has(turn.id) || turn.node===c.node || !!turn.active ||
      !!(await tx`SELECT 1 FROM v4_input WHERE t='store_proj_turn' AND b=${c.sourceBranch} AND d->>'turn'=${turn.id} LIMIT 1`).length;
    const status = turn.status==="open" ? "pending" : ["failed","faulted"].includes(turn.status) ? "faulted" : "settled";
    await tx`INSERT INTO pg_temp.rpe_chronicle_turn
      (world_id,branch_id,turn_seq,active_take_id,workflow_kind,situations,player_input_raw,player_channels,
       phase_b1_status,phase_b2_status,created_at)
      VALUES(${c.world},${c.branch},${seq},${active},${turn.workflow_kind ?? "line"},${turn.situations ?? []}::text[],
        ${turn.player_input_raw ?? turn.intent ?? (turn.kind==="user" ? turn.text : null)},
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
