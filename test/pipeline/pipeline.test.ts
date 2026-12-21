// CORE §§5.2, 6–7, API ch. 3 and RPH §§2–3. Real branch, multiplex and projected read paths.
import { expect, test } from "bun:test";
import { MuxArtifactDocFamily, MuxArtifactPartDocFamily, MuxSeatsDocToken } from "pi-multiplex";
import { parseYaml } from "rp-harness";
import { branch, start, cast, narrator, fixture, mind, self, proposal, wiki, write, entity } from "./fixture";
import { KernelSupervisor } from "../../src/supervisor";
import { RPE_V5_TOOL_NAMES, RPH_BUILTIN_TOOL_NAMES } from "../guidance/rpe-v5-tools";
import { getTier3Self, upsertTier3Self, upsertTier1Slot, recordTier2Memory, applyMemoryDecay, warpTier2Memory, memoryTimeline } from "../../src/minds/tiers";
import { proposeTier3Growth, raiseCastObjection, resolveCastObjection, listCastObjections } from "../../src/minds/growth";
import { enqueueSensoryReceipt, listPendingSensoryReceipts } from "../../src/minds/membrane";
import { commitKernelMutation, createBranch, createRehearsalFork, undoKernelReceipt } from "../../src/kernel/cow";
import { bindMediaAsset } from "../../src/kernel/media";
import { upsertWikiArticle } from "../../src/wiki/compiler";
import { receipt } from "../../src/pipeline/phase-a/store";
import type { SeatRole, TurnSituation } from "../../src/kernel/types";
import { runPhaseA0Barrier, runPhaseA1Turn, drainSettlement, recoverPhaseA1Turn,
  type TurnInput, type TurnHost } from "../../src/pipeline/phase-a";
import { runPhaseB1Settlement } from "../../src/pipeline/phase-b1";
import { runPhaseB2Consolidation } from "../../src/pipeline/phase-b2";
import { parseFiveChannelInput, inputForSeat, sanitizeProseAndExtractSpeakers } from "../../src/pipeline/prose";
import { compileSeatPrompt } from "../../src/pipeline/zones";
import { companyGuidance, seatPrompt } from "../blueprints/seat";
import { runAcpPersonaIsolationProbe, assertAcpSeatAllowed, assertSeatRoomAllowed,
  assertSeatToolAllowed, assertSeatLayerAllowed, SEAT_EPISTEMIC_MATRIX } from "../../src/pipeline/seats";
import { dispatchTurnSituation, registerPipelineReads, readChronicleWindow, readTurnForensics, compareTakes, selectTake,
  starTake, pruneUnstarredTakes, reviseTurn, editTurnProse, swipeTurn, runUnplayedCatchup, deleteTurnFromSeq,
  recoverTurn, recordInterruptedTurn, type SituationAction } from "../../src/pipeline/situations";

async function headSeq(sql: Awaited<ReturnType<typeof fixture>>["sql"], branchId = "east") {
  return Number((await sql`SELECT head_seq FROM rpe_v5.rpe_branch WHERE branch_id=${branchId}`)[0].head_seq);
}
async function insertPortal(sql: Awaited<ReturnType<typeof fixture>>["sql"], branchId: string, stateSeq: number, deleted = false) {
  await sql`INSERT INTO rpe_v5.rpe_portal(world_id,branch_id,portal_id,state_seq,from_reality_id,from_place_id,
    to_reality_id,to_place_id,cross_reality_kind,bidirectional,traversal_jsonb,visual_jsonb,attenuation_db,transit_rule_blueprint,deleted)
    VALUES ('isles',${branchId},'gate',${stateSeq},'r1','inn','r1','pier',NULL,true,'{"state":"open"}'::jsonb,'{"state":"clear"}'::jsonb,0,NULL,${deleted})`;
}

test("production releases edited parts before later play, records media and friction, settles ticks and indexes beats", async () => {
  await using f = await fixture();
  const { sql, session, host } = f;
  await sql`INSERT INTO rpe_v5.rpe_wiki_article(world_id,branch_id,slug,state_seq,title,entity_id,markdown_template,native_activation,updated_at)
    VALUES('isles','east','reed',0,'Reed','reed','[[pier#bell|Bell]]','{"presencePolicy":"reference_only","boundEntityIds":["reed"],"vectorSemanticEnabled":false,"audienceLayers":["company","gm","narrator","public_cast"]}',0)`;
  await sql`INSERT INTO rpe_v5.rpe_media_asset VALUES('abc','image/png',1,1,1,NULL,'abc',1)`;
  const order: string[] = [];
  const schedule = { entityId: "reed", blueprintId: "weather", scheduleId: "noon", periodKey: "day1",
    componentId: "wind", semver: "1.0.0", changes: { speed: 3 } };
  const turn = await runPhaseA1Turn(sql, { ...start, rawInput: "**wait** Ring it.", advanceMs: 20, cast,
    outline: ["First", "Last"], schedules: [schedule, schedule], pictures: [
      { mediaSha256: "abc", state: "kept", visibility: { public: true } },
      { mediaSha256: "abc", state: "lost", visibility: {} }],
    friction: [{ actor: "author", surface: "wind", needed: "gust", instead: "breeze" }],
  }, { ...host, async *play(plan) {
    expect((await session.snapshot(MuxArtifactDocFamily, plan.outlineId!, host.context))?.locked).toBe(true);
    plan.consulted.add("reed");
    yield { ...narrator("Reed: \"Listen.\""), mode: "campfire" };
    order.push("last played");
    yield { ...narrator("Wind. [[pier#bell|Bell]]", "wind"), entityIds: ["reed"], witnesses: [{ actorId: "reed", clarity: "muffled", perceivedText: "Wind" }] };
  }, editor: async part => part.prose.replace("Listen", "Hush"),
  async onRelease(part, doc) {
    order.push(part.partName);
    const durable = await session.snapshot(MuxArtifactPartDocFamily, doc.id + ":" + part.partName, host.context);
    expect(durable?.content).toBe(part.prose);
    expect(doc.releasedThroughPart).toBe(part.partName);
  } });
  expect(order).toEqual(["dock", "last played", "wind"]);
  expect(turn.workflow).toBe("production");
  expect(turn.artifact).toMatchObject({ locked: true, signOffs: ["author"], revision: 10 });
  expect(turn.beats[0].speakerSpans[0].speakerColor).toBe("#369");
  expect(await sql`SELECT picture_ledger_state FROM rpe_v5.rpe_media_binding`).toHaveLength(2);
  expect((await sql`SELECT summary FROM rpe_v5.rpe_engine_friction`)[0].summary).toBe("gust");
  expect(await drainSettlement(host,"post_release_b1")).toHaveLength(1);
  const b1 = await runPhaseB1Settlement(sql, turn);
  console.log("B1 ms", b1.elapsedMs);
  expect(b1).toMatchObject({ status: "settled", ticks: 1, articles: 1 });
  expect(b1.elapsedMs).toBeLessThan(500);
  expect((await runPhaseB1Settlement(sql, turn)).ticks).toBe(0);
  expect((await sql`SELECT to_slug,section_anchor FROM rpe_v5.rpe_wiki_backlink WHERE from_slug LIKE 'receipt:%' LIMIT 1`)[0])
    .toMatchObject({ to_slug: "pier", section_anchor: "bell" });
  expect((await sql`SELECT updated_at::int AS stamp FROM rpe_v5.rpe_wiki_article WHERE slug='reed' LIMIT 1`)[0].stamp).toBe(0);
  expect(await drainSettlement(host,"post_release_b2")).toHaveLength(1);
  const hooks: string[] = [];
  const b2 = await runPhaseB2Consolidation(sql, turn, {
    reflect: async rows => { hooks.push(rows[0].perceivedText);
      return [{ sensoryId: rows[0].sensoryId, subjectiveText: "A gust, perhaps." }]; },
    embed: async rows => {
      hooks.push(String(rows.length));
      const restricted = await sql`SELECT membrane_acl FROM rpe_v5.rpe_search_chunk
        WHERE body_text LIKE 'Wind.%' AND source_kind IN ('beat','receipt') LIMIT 2`;
      expect(restricted.map(row=>row.membrane_acl)).toEqual(Array(2).fill({ visibility:"secret",knownSeatIds:[] }));
    },
  });
  const [memory] = await sql`SELECT * FROM rpe_v5.rpe_cast_episode WHERE actor_id='reed' LIMIT 1`;
  expect(memory.summary_md).toBe("A gust, perhaps.");
  expect(memory.source_receipt_ids.length).toBeGreaterThan(0);
  expect(hooks).toEqual(["…", "2"]);
  expect(b2).toMatchObject({ indexed: 2, sensory: 1, status: "settled" });
  expect((await sql`SELECT body_text FROM rpe_v5.rpe_search_chunk WHERE body_text LIKE 'Reed%'`)[0].body_text).toContain("Hush");
});

test("prior B1 drains, adjacency, actor and inspected entity settle selectively at A.0", async () => {
  await using f = await fixture();
  const { sql, host } = f;
  await insertPortal(sql, "east", 0);
  const first = await runPhaseA1Turn(sql, { ...start,
    promises: ["pier", "hill", "road"].map(placeId => ({ placeId, summary: placeId, entityIds: [placeId+"-key"],
      delivery: { available: true } })) }, { ...host, play: () => [ { ...narrator("The bell."),
        witnesses: [{ actorId: "reed", clarity: "clear", perceivedText: "Bell" }] } ] });
  const next = { ...branch, expectedHeadSeq: await headSeq(sql) };
  expect((await runPhaseA0Barrier(sql, next)).promises).toBe(0);
  const afterB1 = await headSeq(sql);
  await sql`INSERT INTO rpe_v5.rpe_cast_sensory_inbox(sensory_id,world_id,branch_id,reality_id,actor_id,state_seq,literary_turn_seq,beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
    SELECT gen_random_uuid(),'isles','east','r1',name,${afterB1},1,0,NULL,'clear','Waves','heard_waiting' FROM unnest(ARRAY['jay','fin']) name`;
  const barrier = await runPhaseA0Barrier(sql, { ...branch, expectedHeadSeq: afterB1, placeIds: ["inn"], actorIds: ["jay"], entityIds: ["road-key"] });
  console.log("A.0 SQL ms", barrier.intersectionMs, "total ms", barrier.elapsedMs);
  expect(barrier).toMatchObject({ promises: 2, sensory: 2 });
  expect(barrier.intersectionMs).toBeLessThan(5);
  const [stored] = await sql`SELECT m.source_receipt_ids,i.source_receipt_id FROM rpe_v5.rpe_cast_episode m
    JOIN rpe_v5.rpe_cast_sensory_inbox i ON i.actor_id=m.actor_id AND i.branch_id=m.branch_id
    WHERE m.actor_id='reed' LIMIT 1`;
  expect(stored.source_receipt_ids).toEqual([stored.source_receipt_id]);
  expect((await sql`SELECT actor_id FROM rpe_v5.rpe_cast_sensory_inbox WHERE encoding_state='heard_waiting'`)
    .map(r => r.actor_id)).toEqual(["fin"]);
  expect(await runPhaseB2Consolidation(sql, first)).toMatchObject({ promises: 1, sensory: 1 });
  await expect(runPhaseA1Turn(sql, start, host)).rejects.toThrow("head_seq_conflict");
});

test("A.1 keeps Channel 1 private and pure OOC is a ruling even with a contrary override", async () => {
  const parsed = parseFiveChannelInput('**"Not yet."** "Go!" moves [Close POV] (((OOC: faster)))');
  expect(parsed.thought).toEqual({ text: '"Not yet."', firewalledToPov: true });
  expect(parsed.oocMode).toBe("turn_direction");
  for (const marker of ["**", "[", "(((OOC:"]) {
    const unfinished = parseFiveChannelInput('moves ' + marker + 'aloud "also private"');
    expect(inputForSeat(unfinished, "Ensemble")).toEqual({ story: "moves" });
  }
  const repeated = '**"Echo"** “Echo” "Again"';
  expect(parseFiveChannelInput(repeated).visibleRanges.map(r => [repeated.slice(r.start, r.end),r.channelStart]))
    .toEqual([["Echo",0],["Again",5]]);
  expect(parseFiveChannelInput("(((OOC)))").oocMode).toBe("pure_ruling");
  expect(inputForSeat(parsed,"Ensemble")).toEqual({ story: '"Go!" moves' });
  expect(inputForSeat(parsed,"Narrator",true).thought).toBe('"Not yet."');
  expect(inputForSeat(parsed,"Author").proseGuidance).toBe("Close POV");
  expect(parseFiveChannelInput("moves", { action: "stops" },undefined,"directive").directive).toBe("stops");
  expect(parseFiveChannelInput("moves",{},undefined,"leave_out").diegeticText).toBe("");
  await using f = await fixture();
  const turn = await runPhaseA1Turn(f.sql,{ ...start, rawInput: "(((OOC: Tide?)))", advanceMs: 9000,
    workflowOverride: "production" }, { ...f.host, play() { throw new Error("diegetic"); },
    ruling: async query => ({ answer: query + " Low.", canon: { tide: "low" } }) });
  expect(turn).toMatchObject({ workflow: "ruling", answer: "Tide? Low.", beats: [], worldClockMs: 1000 });
  const page = await readChronicleWindow(f.sql,{ ...branch, veilOpen: true });
  expect(page.items[0]).toMatchObject({ beats: [], rulingAnswer: "Tide? Low." });
  expect((await readChronicleWindow(f.sql,branch)).items[0].rulingAnswer).toBeNull();
  expect((await f.sql`SELECT clock_epoch_ms FROM rpe_v5.rpe_reality`)[0].clock_epoch_ms).toBe(1000);
  expect(await f.sql`SELECT * FROM rpe_v5.rpe_chronicle_beat`).toHaveLength(0);
});

test("a missing attribute quote ends at the tag and keeps each speaker's UTF-16 range", () => {
  const first = '<font color="#369>“Here.”</font>';
  const reed = { start: 0, end: 7, speakerEntityId: "reed", speakerColor: "#369" };
  expect(sanitizeProseAndExtractSpeakers(first, cast, false)).toEqual({ proseLiteral: "“Here.”", speakerSpans: [reed] });
  const people = [...cast, { entityId: "jay", canonicalName: "Jay", speakerColor: "#abc" }];
  const next = first + ' 🌊 <font color="#abc">Next</font> <voice speaker="Reed">Last</voice>';
  expect(sanitizeProseAndExtractSpeakers(next, people)).toEqual({
    proseLiteral: "“Here.” 🌊 Next Last",
    speakerSpans: [reed, { start: 11, end: 15, speakerEntityId: "jay", speakerColor: "#abc" },
      { ...reed, start: 16, end: 20 }],
  });
  expect(sanitizeProseAndExtractSpeakers('A<font color="#abc\nB<font\ncolor="#369">C</font>', people))
    .toEqual({ proseLiteral: "A\nBC", speakerSpans: [{ ...reed, start: 3, end: 4 }] });
});

test("live prose rejects split tags and suppresses hidden subtrees through their close or EOF", () => {
  for (const split of ["<scr<script>ipt>", "<<font>font>", "<ana<b></b>lysis>"]) {
    expect(() => sanitizeProseAndExtractSpeakers(split, cast)).toThrow(new TypeError("Unsafe prose markup"));
  }
  for (const tag of ["thinking", "think", "internal", "analysis", "reasoning", "script", "style"]) {
    const raw = `A<${tag} title="unfinished/><font color=#369>private</font></${tag}>B<${tag}>private`;
    expect(sanitizeProseAndExtractSpeakers(raw, cast)).toEqual({ proseLiteral: "AB", speakerSpans: [] });
  }
});

test("unmatched quotes leave later dialogue and explicit speaker ranges in order", () => {
  const raw = 'Reed: "Say \\"yes\\"."\n<font color="#369">🌊</font>\n"Unfinished\nReed said, “Go.”';
  const { proseLiteral, speakerSpans } = sanitizeProseAndExtractSpeakers(raw, cast, false);
  expect(speakerSpans.map(s => proseLiteral.slice(s.start, s.end))).toEqual(['"Say \\"yes\\"."', "🌊", "“Go.”"]);
});

test("clean Markdown, semantic color offsets and four monotonic prompt zones with exact break", async () => {
  const clean = sanitizeProseAndExtractSpeakers('⚓ <thinking>test<internal>hidden</internal></thinking><font color="#369">“Here.”</font>',cast);
  expect(clean.proseLiteral).toBe("⚓ “Here.”");
  const span = clean.speakerSpans[0];
  expect(clean.proseLiteral.slice(span.start,span.end)).toBe("“Here.”");
  expect(span).toMatchObject({ speakerColor: "#369",speakerEntityId: "reed" });
  expect(Object.isFrozen(span)).toBe(true);
  const input = seatPrompt, first = compileSeatPrompt(input,{ provider: "anthropic" });
  const { active,scene,search } = await companyGuidance();
  expect(active("Co-Writer")).toEqual(active("Author"));
  expect(active("Author")).toHaveLength(1);
  expect(first.blocks.filter(b=>b.zone===0).map(b=>b.slot)).toEqual(["role","tools"]);
  const toggle = (load:typeof active,seat:string) => compileSeatPrompt({ ...input,
    guidanceFragments:[...input.guidanceFragments,...load.zoned(seat)] },{},first).prefixBreak?.zone;
  expect(toggle(active,"Co-Writer")).toBe(1);
  for (const load of [scene,search]) for (const seat of ["Director","Referee"]) {
    expect(load(seat)).toEqual(load("GM"));
    expect(toggle(load,seat)).toBe(2);
  }
  expect(first.breakdown.map(b => b.cacheBreakpointApplied)).toEqual([true,true,false,false]);
  expect(first.blocks.filter(b => b.slot === "tier1")).toHaveLength(12);
  expect(first.blocks.filter(b => b.slot === "tier2")).toHaveLength(8);
  expect(first.blocks.filter(b => b.id.includes(".wiki.")).map(b => b.zone)).toEqual([1,2]);
  expect(compileSeatPrompt({ ...input, sceneFrame: "Loft" },{}, first).prefixBreak)
    .toMatchObject({ zone: 2, blockIds: ["z2.scene.0"] });
  expect(compileSeatPrompt({ ...input, newestBeat: "Now!" },{}, first).prefixBreak?.zone).toBe(3);
  expect(() => compileSeatPrompt({ ...input,wiki: [{ ...input.wiki[0],volatility: "volatile" }] })).toThrow();
});

test("16 role ceilings and the three ACP cases fail closed", async () => {
  expect(Object.keys(SEAT_EPISTEMIC_MATRIX)).toHaveLength(16);
  for (const role of ["character","ensemble","understudy"] as const) {
    for (const tool of ["world_graph_query","epistemic_query","mcp:mail","desk_read"]) {
      expect(() => assertSeatToolAllowed(role,tool,{ actorId: "reed", who: "reed", member: true,
        targetActorId: "jay", understudy: "free" })).toThrow("membrane_forbidden");
    }
    expect(() => assertSeatLayerAllowed(role,4)).toThrow("membrane_forbidden");
  }
  assertSeatToolAllowed("character:reed","desk_read",{ targetActorId: "reed" });
  expect(() => assertSeatRoomAllowed("character:reed","knot",{ member:false })).toThrow("membrane_forbidden");
  expect(() => assertSeatLayerAllowed("Narrator",3)).toThrow("membrane_forbidden");
  assertSeatLayerAllowed("Narrator",3,{ briefed:true });
  expect(() => assertSeatToolAllowed("character","epistemic_query")).toThrow("membrane_forbidden");
  assertSeatToolAllowed("GM","epistemic_query");
  const id = { connectionId: "alpha",harnessVersion: "1",modelId: "writer" };
  const probe = async (intro = "Aye.", offer = "No. Double it.", mode = 0o700) =>
    runAcpPersonaIsolationProbe(async test => ({ text: test === "persona" ? intro : test === "lowball" ? offer : "Here.",
      speaker: "Reed", jail: { mode,entries: [],transport: "unix",tools: ["pov_actor.move", "pov_actor.cast_objection", "pov_actor.desk_read"] },
      provenance: Object.freeze({ provider: "acp/Example",model: id.modelId,effort: "high",timestamp: 1800000000000 }) }),id);
  expect((await probe()).provenance).toMatch(/^Reed · ACP\/Example · writer · high · \d\d\/\d\d\/\d{4}, \d+:\d\d [AP]M$/);
  assertAcpSeatAllowed("Narrator",id,true);
  expect(() => assertAcpSeatAllowed("Narrator",{ ...id,harnessVersion:"2" },true)).toThrow("membrane_forbidden");
  expect(() => assertAcpSeatAllowed("Narrator",id,false)).toThrow("membrane_forbidden");
  expect((await probe("As an AI")).passed).toBe(false);
  expect(() => assertAcpSeatAllowed("Narrator",id,true)).toThrow("membrane_forbidden");
  expect((await probe(undefined,"Of course.")).passed).toBe(false);
  expect((await probe(undefined,undefined,0o755)).passed).toBe(false);
});

test("play_carry reuses outcomes, afresh replays and persisted feedback survives selection and pruning", async () => {
  await using f = await fixture();
  const { sql, host } = f;
  const first = await runPhaseA1Turn(sql,start,{ ...host, resolve: async rng => ({ roll: rng.nextUint32() }) });
  await runPhaseB1Settlement(sql,first);
  const head = async () => ({ ...branch,turnSeq: 1,expectedHeadSeq: await headSeq(sql) });
  const next = await swipeTurn(sql,{ ...await head(),mode: "another_telling",feedback: "Quieter",play: async plan => {
    expect(plan.rng).toBeUndefined();
    expect(plan.outcomes).toEqual(first.outcomes);
    expect(await plan.readAttempt(plan.priorAttempts[0])).toEqual([{ beatIndex:0,prose:first.beats[0].prose }]);
    return { beats: [narrator("Hush.")] };
  } });
  expect(next.prngSeed).toBe(first.prngSeed);
  const diff = await compareTakes(sql,{ ...await head(),left: first.takeId,right: next.takeId });
  expect(diff.proseChanges).toHaveLength(1);
  expect(diff.stateDeltas.left).toEqual(diff.stateDeltas.right);
  const fresh = await swipeTurn(sql,{ ...await head(),mode: "afresh",feedback: "Later",play: async plan => {
    expect(plan.baseTurnSeq).toBe(0);
    expect(plan.feedback).toEqual(["Quieter","Later"]);
    return { beats: [narrator("Later.")],outcomes: { roll: plan.rng!.nextUint32() } };
  } });
  expect(fresh.prngSeed).not.toBe(next.prngSeed);
  const third = await swipeTurn(sql,{ ...await head(),mode: "another_telling",feedback: "Softly",play: async () => ({ beats: [narrator("Soft.")] }) });
  await starTake(sql,{ ...third,starred: true });
  const fourth = await swipeTurn(sql,{ ...await head(),mode: "another_telling",play: async () => ({ beats: [narrator("Brief.")] }) });
  await selectTake(sql,{ ...await head(),takeId: fresh.takeId });
  expect(await pruneUnstarredTakes(sql,{ ...await head(),confirmed: true })).toBe(1);
  expect((await readChronicleWindow(sql,branch)).items[0]).toMatchObject({ takeCount: 2,activeTakeId: fresh.takeId });
  expect(fourth.takeId).toBeTruthy();
});

test("sparse revision, read-only preview, passive rebase, unplayed encoding and CoW truncation", async () => {
  await using f = await fixture();
  const { sql,host } = f;
  const first = await runPhaseA1Turn(sql,{ ...start,outline: ["a","b","c"],advanceMs: 9 },{ ...host,
    play: () => [narrator("A","a"),narrator("B","b"),{ ...narrator("C","c"),
      witnesses: [{ actorId: "reed",clarity: "clear",perceivedText: "C" }] }] });
  const head = async () => ({ ...branch,turnSeq: 1,expectedHeadSeq: await headSeq(sql) });
  const [a,b] = (await readChronicleWindow(sql,branch)).items[0].beats;
  const revised = await reviseTurn(sql,{ ...await head(),fromBeatIndex: 2,replacement: [narrator("D","d")] });
  expect(await sql`SELECT beat_index FROM rpe_v5.rpe_chronicle_beat WHERE take_id=${revised.takeId}`).toHaveLength(1);
  expect((await readChronicleWindow(sql,branch)).items[0].beats.slice(0,2)).toEqual([a,b]);
  expect(await pruneUnstarredTakes(sql,{ ...await head(),confirmed: true })).toBe(1);
  expect((await readChronicleWindow(sql,branch)).items[0].beats.slice(0,2)).toEqual([a,b]);
  const second = await runPhaseA1Turn(sql,{ ...start,expectedHeadSeq: await headSeq(sql),advanceMs: 300 },host);
  const history = { ...await head(),editedProse: "Kept." };
  expect(await reviseTurn(sql,{ ...history,previewOnly:true })).toMatchObject({ downstreamTurns: 1,takeId: revised.takeId });
  expect((await readChronicleWindow(sql,{ ...branch,limit: 1 })).nextCursor).toBe("2");
  const changed = await reviseTurn(sql,history);
  expect(changed).toMatchObject({ historical:true,wake:false,dropped:3 });
  const report = await readTurnForensics(sql,{ ...first,includeReceipts:true });
  for (const op of ["revision_drop","turn:lived"]) {
    expect(report.receipts.some((r: { op_kind:string; after_slice:{ wake:boolean } }) =>
      r.op_kind === op && r.after_slice.wake === false)).toBe(true);
  }
  expect((await sql`SELECT provenance FROM rpe_v5.rpe_chronicle_take WHERE turn_seq=2`)[0].provenance.previousTakeId)
    .toBe(changed.takeId);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_cast_sensory_inbox WHERE perceived_text IN ('C','D')`).toHaveLength(0);
  const [imported] = await sql`UPDATE rpe_v5.rpe_chronicle_beat SET receipt_ids='{}' WHERE turn_seq=2 RETURNING prose_literal`;
  expect(await runUnplayedCatchup(sql,second,async beat => ({ summary: "Arrival",entities: ["reed"],
    witnesses: [{ actorId: "reed",clarity: "clear",perceivedText: beat.prose_literal }] }))).toBe(1);
  expect((await readChronicleWindow(sql,branch)).items[0].beats[0].proseLiteral).toBe(imported.prose_literal);
  const beforeDelete = await headSeq(sql);
  await sql`INSERT INTO rpe_v5.rpe_cast_episode(episode_id,world_id,branch_id,reality_id,actor_id,state_seq,literary_turn_seq,world_clock_ms,
    mode,summary_md,agenda_lens,emotional_charge,sensory_fidelity,retention,source_receipt_ids)
    SELECT gen_random_uuid(),'isles','east','r1','reed',${beforeDelete},2,10,'witnessed','Bell','',0.8,'vivid','scar',receipt_ids
    FROM rpe_v5.rpe_chronicle_beat WHERE turn_seq=2`;
  const result = await deleteTurnFromSeq(sql,{ ...branch,turnSeq:2,expectedHeadSeq:beforeDelete });
  expect(result.headSeq).toBeLessThan(beforeDelete);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_cast_episode WHERE branch_id='east'`).toHaveLength(0);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_kernel_receipt WHERE branch_id='east' AND literary_turn_seq=2`).toHaveLength(0);
  expect((await readChronicleWindow(sql,{ ...branch,branchId: result.undoBranchId })).items).toHaveLength(2);
  expect((await readChronicleWindow(sql,branch)).items).toHaveLength(1);
  expect((await sql`SELECT clock_epoch_ms FROM rpe_v5.rpe_reality WHERE branch_id='east'`)[0].clock_epoch_ms).toBe(1009);
});

test("all 20 situation transitions use the same branch and enforce player and growth authority", async () => {
  await using f = await fixture();
  const { sql } = f;
  await commitKernelMutation(sql,{ ...write,expectedHeadSeq:0,entities:[entity("reed","person")] });
  await sql`INSERT INTO rpe_v5.rpe_cast_seat_config(world_id,branch_id,actor_id,state_seq,seat_tier,cast_line_trusted,geological_self)
    VALUES('isles','east','reed',${await headSeq(sql)},'principal',true,'{"actorId":"reed","voiceFingerprint":"soft","coreConvictions":[],
      "scarsAndTraumas":[],"instinctiveReflexes":[],"originLensIds":[],"standingGraph":{},"pendingGrowthProposals":[]}')`;
  let reconciled = 0;
  const seen = new Set<TurnSituation>();
  const history: string[] = [];
  const host: TurnHost = { ...f.host,
    async *play(plan) {
      history.push(plan.workflow);
      if (plan.workflow === "line") yield { ...narrator('"Wait."'), authorSeatId: "character:reed" };
      else if (plan.workflow === "production") {
        yield { ...narrator("One."), mode: "tabletop" };
        history.push("second");
        yield narrator("Two.","second");
      } else yield narrator(plan.prefix ? " the wind." : "The wind.");
    },
    verifyLine: async prose => prose === '"Wait."',
    onRelease: part => { history.push("released-" + part.partName); },
    ruling: async query => ({ answer: query.toUpperCase() }),
    skip: async plan => ({ weather: "rain", due: plan.endClock }),
  };
  async function dispatch(action: SituationAction) {
    const result = await dispatchTurnSituation(sql,host,action);
    seen.add(action.situation);
    if (result && typeof result === "object" && "settlement" in result)
      expect(await result.settlement).toMatchObject({ status: "settled" });
    return result;
  }
  const send = async (): Promise<TurnInput> => ({ ...branch,expectedHeadSeq:await headSeq(sql),rawInput:"Wait.",advanceMs:1 });
  expect(await dispatch({ situation:"no-premise",input: await send(),
    open: async () => ({ premise:"Arrival",contract:"Here",places:["pier"] }) }))
    .toMatchObject({ outcomes:{ opening:{ premise:"Arrival" } } });
  await dispatch({ situation:"new",input:await send() });
  expect(await dispatch({ situation:"line",input:{ ...await send(),lineActorId:"reed",rawInput:'"Hello."' } }))
    .toMatchObject({ workflow:"line" });
  await dispatch({ situation:"scene",input:await send() });
  await dispatch({ situation:"production",input:{ ...await send(),outline:["One","Two"],pacingPolicy:"full_table_before_release" } });
  expect(history.slice(-3)).toEqual(["second","released-dock","released-second"]);
  expect(await dispatch({ situation:"skip",input:await send() })).toMatchObject({ outcomes:{ weather:"rain" } });
  await dispatch({ situation:"ruling",input:{ ...await send(),rawInput:"(((OOC: What?)))" } });
  await dispatch({ situation:"prefill",input:{ ...await send(),prefillPrefix:"Into" } });
  expect((await readChronicleWindow(sql,branch)).items[0].beats[0].proseLiteral).toBe("Into the wind.");
  const group = { situation:"group" as const,input:await send(),order:[{ seatId:"jay",muted:true },{ seatId:"reed",muted:false }],
    principalSeatId:"reed",actingSeatId:"reed" };
  await expect(dispatch({ ...group,actingSeatId:"jay" })).rejects.toThrow("seat_forbidden");
  await dispatch(group);
  expect(await dispatch({ situation:"request",input:await send(),verb:"act",execute:async verb => ({ verb }) }))
    .toMatchObject({ outcomes:{ verb:"act" } });
  await dispatch({ situation:"base-older",input:await send(),reconcile:async ref => { reconciled=ref.turnSeq; } });
  expect(reconciled).toBe(11);
  const head = async () => ({ ...branch,turnSeq:11,expectedHeadSeq:await headSeq(sql) });
  expect(await dispatch({ situation:"continue",input:await head(),narrate:async prose => narrator(prose+" Again.","after") }))
    .toMatchObject({ joined:true,beatIndex:1 });
  const impersonate = { situation:"impersonate" as const,input:{ ...branch,actorId:"reed",intent:"Leave." },
    understudy:async (_mode:"spirit"|"free",intent:string) => "I " + intent.toLowerCase() };
  await expect(dispatch(impersonate)).rejects.toMatchObject({ code:"player_agency_violation",status:409 });
  await sql`UPDATE rpe_v5.rpe_cast_seat_config SET understudy_mode='spirit' WHERE actor_id='reed'`;
  expect(await dispatch(impersonate)).toMatchObject({ playedBy:"understudy",prose:"I leave." });
  await dispatch({ situation:"swipe",input:{ ...await head(),mode:"another_telling",play:async () => ({ beats:[narrator("Tide.")] }) } });
  await dispatch({ situation:"revise",input:{ ...await head(),replacement:[narrator("Surf.")] } });
  await dispatch({ situation:"edited",input:{ ...await head(),editedProse:"Still water." } });
  await dispatch({ situation:"earlier",input:{ ...await head(),turnSeq:9,editedProse:"Salt." } });
  const [proposal] = await sql`INSERT INTO rpe_v5.rpe_growth_proposal(proposal_id,world_id,branch_id,actor_id,state_seq,literary_turn_seq,
    target_pillar,proposed_text,justification) VALUES(gen_random_uuid(),'isles','east','reed',${await headSeq(sql)},10,'conviction','Trust','Evidence')
    RETURNING proposal_id`;
  const accept = { ...branch,actorId:"reed",decision:"accept" as const,proposalId:proposal.proposal_id };
  await expect(dispatch({ situation:"growth",input:accept })).rejects.toThrow("seat_forbidden");
  expect(await dispatch({ situation:"growth",input:{ ...accept,decidedBy:"Author" } })).toBe("accepted");
  expect((await sql`SELECT geological_self FROM rpe_v5.rpe_cast_seat_config WHERE actor_id='reed' ORDER BY state_seq DESC LIMIT 1`)[0].geological_self.coreConvictions).toEqual(["Trust"]);
  await sql`UPDATE rpe_v5.rpe_chronicle_beat SET receipt_ids='{}' WHERE turn_seq=8`;
  expect(await dispatch({ situation:"unplayed",input:{ ...branch,turnSeq:8 },
    extract:async b => ({ summary:b.prose_literal,entities:["reed"],witnesses:[] }) })).toBe(1);
  const beforeDelete = await headSeq(sql);
  expect((await dispatch({ situation:"delete",input:await head() }) as { headSeq: number }).headSeq).toBeLessThan(beforeDelete);
  expect(seen.size).toBe(20);
});

test("Pi interruption preserves completed text and refused request, caps auto-mend and scopes seat swaps", async () => {
  await using f = await fixture();
  const { sql,host } = f;
  let artifactId = "";
  try {
    await runPhaseA1Turn(sql,start,{ ...host, async *play() {
      yield narrator("Already played.");
      throw Object.assign(new Error("refused"),{ preservedRequestId:"request-A" });
    } });
  } catch (error) { artifactId = (error as { artifactId:string }).artifactId; }
  expect(artifactId).toBeTruthy();
  const mend = { artifactId,action:"auto_mend" as const,autoMendOnFault:true };
  const fail = async () => { throw new Error("disconnected"); };
  await expect(recoverTurn(host,{ ...mend,autoMendOnFault:false },fail)).rejects.toThrow("auto_mend_unavailable");
  for (let i=0;i<2;i++) await expect(recoverTurn(host,mend,fail)).rejects.toThrow("disconnected");
  await expect(recoverTurn(host,mend,fail)).rejects.toThrow("auto_mend_unavailable");
  await expect(recoverTurn(host,{ artifactId,action:"switch_model_retry",modelId:"second" },async p => {
    expect(p.attempt.modelId).toBe("second");
    throw new Error("unavailable");
  })).rejects.toThrow("unavailable");
  const point = await recoverTurn(host,{ artifactId,action:"fallback_connection_retry",replacementConnectionId:"other" },
    async saved => saved);
  expect(point).toMatchObject({ preservedRequestId:"request-A",nextBeat:1,attempt:{ autoMends:2,connectionId:"other" } });
  expect(point.attempt.modelId).toBeUndefined();
  expect(point.completedParts[0].prose).toBe("Already played.");
  await expect(recoverTurn(host,{ artifactId,action:"continue_from_here" },fail)).rejects.toThrow("head_seq_conflict");
  const fault = { ...branch,turnSeq:1,takeId:"other",artifactId:"second",seed:"2",outcomes:{ roll:4 },
    seatFault:{ seatId:"narrator",code:"transport_lost" as const,message:"Interrupted",retryable:true,at:10 } };
  await recordInterruptedTurn(host,fault);
  expect((await host.session.snapshot(MuxSeatsDocToken,"roster",host.context))!.seats.narrator.status).toBe("faulted");
  const swap = { artifactId:"second",action:"swap_seat_connection" as const,seatId:"narrator",replacementConnectionId:"backup" };
  await expect(recoverTurn(host,{ ...swap,seatId:"author" },fail)).rejects.toThrow("seat_forbidden");
  await expect(recoverTurn(host,{ artifactId:"second",action:"retry_seat",seatId:"narrator" },fail)).rejects.toThrow("disconnected");
  expect((await host.session.snapshot(MuxSeatsDocToken,"roster",host.context))!.seats.narrator.status).toBe("faulted");
  expect(await recoverTurn(host,swap,async p => p.attempt.connectionId)).toBe("backup");
  expect((await host.session.snapshot(MuxSeatsDocToken,"roster",host.context))!.seats.narrator.status).toBe("idle");
});

test("faults roll back only B1 and never undo released prose", async () => {
  await using f = await fixture();
  const { sql,host } = f;
  const tick = { entityId:"reed",blueprintId:"calendar",scheduleId:"dawn",periodKey:"day1",componentId:"sun",
    semver:"1.0.0",changes:{ brightness:5 } };
  const released = await runPhaseA1Turn(sql,{ ...start,schedules:[tick] },host);
  await sql`ALTER TABLE rpe_v5.rpe_blueprint_record_rev ADD CONSTRAINT reject_tick CHECK (blueprint_id <> 'calendar')`;
  expect((await runPhaseB1Settlement(sql,released)).status).toBe("faulted");
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_blueprint_tick_ledger`).toHaveLength(0);
  expect((await readChronicleWindow(sql,branch)).items[0].phaseB1Status).toBe("faulted");
  await sql`ALTER TABLE rpe_v5.rpe_blueprint_record_rev DROP CONSTRAINT reject_tick`;
  expect((await runPhaseB1Settlement(sql,released)).status).toBe("settled");
  await expect(runPhaseB2Consolidation(sql,released,{ embed:async () => { throw new Error("offline"); } })).rejects.toThrow("offline");
  expect((await readChronicleWindow(sql,branch)).items[0].phaseB2Status).toBe("faulted");
  expect((await runPhaseB2Consolidation(sql,released)).status).toBe("settled");
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_search_chunk WHERE source_kind='beat' LIMIT 2`).toHaveLength(1);
});

test("Continue From Here finishes the very same partially released artifact without replaying a table", async () => {
  await using f = await fixture();
  let rolls = 0;
  const released: string[] = [];
  const host: TurnHost = { ...f.host,
    resolve: async rng => { rolls++; return { roll:rng.nextInt(1,20) }; },
    onRelease: part => { released.push(part.prose); },
    async *play(plan) {
      if (!plan.recovery) {
        yield narrator("First.");
        throw new Error("connection lost");
      }
      expect(plan.recovery.nextBeat).toBe(1);
      expect(plan.recovery.completedParts[0].prose).toBe("First.");
      yield narrator("Last.","end");
    },
  };
  let interrupted = "";
  try { await runPhaseA1Turn(f.sql,start,host); }
  catch (e) { interrupted = (e as { artifactId:string }).artifactId; }
  expect((await readChronicleWindow(f.sql,branch)).items).toHaveLength(0);
  const resumed = await recoverPhaseA1Turn(f.sql,host,{ artifactId:interrupted,action:"continue_from_here" });
  expect(resumed.artifact).toMatchObject({ id:interrupted, locked:true, partOrder:["dock","end"] });
  expect(rolls).toBe(1);
  expect(released).toEqual(["First.","Last."]);
  expect((await readChronicleWindow(f.sql,branch)).items[0].beats.map(b => b.proseLiteral)).toEqual(released);
});

test("a failed picture binding rolls back the whole Chronicle commit and retry keeps the locked draft", async () => {
  await using f = await fixture();
  const { sql } = f;
  let plays = 0, releases = 0;
  const host: TurnHost = { ...f.host,
    play: () => { plays++; return [narrator("Kept.")]; },
    onRelease: () => { releases++; },
  };
  let interrupted = "";
  try {
    await runPhaseA1Turn(sql,{ ...start,advanceMs:20,
      pictures:[{ mediaSha256:"missing",state:"kept",visibility:{ public:true } }] },host);
  } catch (error) {
    expect(error).toMatchObject({ code:"23503" });
    interrupted = (error as { artifactId:string }).artifactId;
  }
  expect(interrupted).toBeTruthy();
  expect((await sql`SELECT b.head_seq::float8,r.clock_epoch_ms FROM rpe_v5.rpe_branch b
    JOIN rpe_v5.rpe_reality r USING(world_id,branch_id)`)[0]).toMatchObject({ head_seq:0,clock_epoch_ms:1000 });
  for (const name of ["rpe_chronicle_turn","rpe_chronicle_take","rpe_chronicle_beat","rpe_kernel_receipt"])
    expect(await sql`SELECT 1 FROM ${sql.identifier("rpe_v5",name)}`).toHaveLength(0);
  await sql`INSERT INTO rpe_v5.rpe_media_asset VALUES('missing','image/png',1,1,1,NULL,'missing',1)`;
  const saved = await recoverPhaseA1Turn(sql,host,{ artifactId:interrupted,action:"retry_beat" });
  expect(saved.artifact).toMatchObject({ id:interrupted,locked:true });
  expect([plays,releases]).toEqual([1,1]);
  expect((await readChronicleWindow(sql,branch)).items[0].turnPictures).toEqual([{ mediaSha256:"missing",state:"kept" }]);
});

test("concurrent B2 flushes share one reflection and a retry after a failed embedding retains that work", async () => {
  await using f = await fixture();
  const { sql,host } = f;
  const turn = await runPhaseA1Turn(sql,start,{ ...host,play: () => [{ ...narrator("Look."),
    witnesses:[{ actorId:"reed",clarity:"clear",perceivedText:"Look." }] }] });
  await runPhaseB1Settlement(sql,turn);
  let reflections = 0;
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const hooks = {
    reflect:async () => { reflections++; entered.resolve(); await finish.promise; },
    embed:async () => { throw new Error("embedding offline"); },
  };
  const first = runPhaseB2Consolidation(sql,turn,hooks);
  await entered.promise;
  const second = runPhaseB2Consolidation(sql,turn,hooks);
  await sql`SELECT 1`;
  finish.resolve();
  expect((await Promise.allSettled([first,second])).map(r => r.status)).toEqual(["rejected","rejected"]);
  await runPhaseB2Consolidation(sql,turn,{ reflect:hooks.reflect });
  expect(reflections).toBe(1);
});

test("per-seat prompt receipts survive to the next turn and measure warm Chronicle and forensic reads", async () => {
  await using f = await fixture();
  const { sql } = f;
  const host: TurnHost = { ...f.host, async play(plan) {
    const { prompt,recordUsage } = plan.preparePrompt("narrator",{
      roleGuidance:"Narrator",guidanceFragments:[],toolSchemas:["write_reply"],
      identity:{ world:"Isles",writing:"Plain",simulation:"Clocks" },sceneFrame:"Pier",topology:"Dock",wiki:[],
      digests:[],tier2Memories:[],tier1Slots:[],worldClockMs:plan.startClock,sensoryReceipts:[],newestBeat:"Wind",
    });
    await recordUsage({ weightedTokens:prompt.totalEstimatedTokens,source:"estimated",modelId:"example",effort:"high",cacheHitRatio:0 });
    return [narrator("A bell.")];
  } };
  await runPhaseA1Turn(sql,{ ...start,advanceMs:1 },host);
  const second = await runPhaseA1Turn(sql,{ ...start,expectedHeadSeq:1 },host);
  await using supervisor = new KernelSupervisor();
  const ops = registerPipelineReads(supervisor,sql,{ timeoutMs:1000,memoryBudgetMiB:16,maxInputBytes:262144 });
  const ref = { ...branch,turnSeq:second.turnSeq,limit:100 };
  expect((await supervisor.runAsync(ops.forensics,ref)).calls[0].prefixBreak.zone).toBe(3);
  await supervisor.runAsync(ops.chronicle,branch);
  const t0 = performance.now();
  const rows = await supervisor.runAsync(ops.chronicle,branch);
  const t1 = performance.now();
  const report = await supervisor.runAsync(ops.forensics,ref);
  const t2 = performance.now();
  console.log("Chronicle ms",t1-t0,"forensics ms",t2-t1);
  expect(rows.items).toHaveLength(2);
  expect(report.calls[0].breakdown).toHaveLength(4);
  expect(t1-t0).toBeLessThan(15);
  expect(t2-t1).toBeLessThan(15);
});

test("every shipped seat grants exactly its own tools from the canonical 34", async () => {
  const roles = Object.keys(SEAT_EPISTEMIC_MATRIX) as SeatRole[];
  const names = [...RPE_V5_TOOL_NAMES, ...RPH_BUILTIN_TOOL_NAMES];
  const found = new Set<SeatRole>();
  for await (const path of new Bun.Glob("*/tools.yml").scan("guidance/.agents")) {
    const role = roles.find(r => (r === "Principal Character" ? "character" : r.toLowerCase().replaceAll(" ","-"))
      === path.split("/")[0])!;
    const { tools, restrictions } = parseYaml(await Bun.file("guidance/.agents/" + path).text()) as
      { tools: string[]; restrictions?: { bp_invoke?: { audience?: string } } };
    found.add(role);
    expect([...SEAT_EPISTEMIC_MATRIX[role].tools].sort()).toEqual(tools.toSorted());
    for (const tool of names) {
      const check = () => assertSeatToolAllowed(role,tool,{ actorId: "reed", who: "reed", targetActorId: "reed",
        present: true, member: true, scene: true, briefed: true, veilOpen: true, assigned: true, ownerApproved: true,
        understudy: "free", workflow: "line", trusted: true, audience: restrictions?.bp_invoke?.audience });
      if (tools.includes(tool)) check();
      else expect(check).toThrow(expect.objectContaining({ code: "membrane_forbidden", status: 403 }));
    }
  }
  expect(found.size).toBe(16);
});

test("Growth delegates all three pillar shapes and the edited decision to Minds",async () => {
  await using f = await fixture();
  const { sql,host } = f;
  await upsertTier3Self(sql,{ ...mind,self,turnSeq:0 });
  await runPhaseA1Turn(sql,{ ...start,expectedHeadSeq:await headSeq(sql) },host);
  const proposals = await Promise.all([
    proposeTier3Growth(sql,{ ...proposal,field:"conviction",proposedText:"Stay." }),
    proposeTier3Growth(sql,{ ...proposal,field:"voice_shift",proposedText:"loud" }),
    proposeTier3Growth(sql,{ ...proposal,field:"standing_shift",targetEntityId:"jay",proposedText:"friends" }),
    proposeTier3Growth(sql,{ ...proposal,field:"trauma",proposedText:"struck" }),
  ]);
  const input = { ...branch,actorId:"reed" };
  expect(await dispatchTurnSituation(sql,host,{ situation:"growth",input })).toHaveLength(4);
  for (const [i,{ proposalId }] of proposals.entries()) {
    await dispatchTurnSituation(sql,host,{ situation:"growth",input:{ ...input,proposalId,
      decidedBy:i % 2 ? "Showrunner" : "Author",decision:i === 1 ? "edit" : i === 3 ? "strike" : "accept",
      editedText:i === 1 ? "clear" : undefined } });
  }
  expect(await getTier3Self(sql,mind)).toMatchObject({ voiceFingerprint:"clear",coreConvictions:["Stay."],
    scarsAndTraumas:[],standingGraph:{ jay:{ summary:"friends",trust:0.5 } },pendingGrowthProposals:[] });
});

test("a one-beat edit in a three-beat scene keeps the last beat and its exact memory",async () => {
  await using f = await fixture();
  const { sql,host } = f;
  await upsertTier3Self(sql,{ ...mind,self,turnSeq:0 });
  const first = await runPhaseA1Turn(sql,{ ...start,expectedHeadSeq:await headSeq(sql) },{ ...host, play:() => ["A","B","C"].map(prose => ({
    ...narrator(prose,prose), witnesses:[{ actorId:"reed",clarity:"clear" as const,perceivedText:prose }] })) });
  expect(first.workflow).toBe("scene");
  await runPhaseB1Settlement(sql,first);
  await runPhaseB2Consolidation(sql,first);
  const memory = async () => await sql`SELECT m.episode_id,m.source_receipt_ids,m.summary_md,m.agenda_lens
    FROM rpe_v5.rpe_cast_episode m JOIN rpe_v5.rpe_chronicle_beat b ON b.receipt_ids=m.source_receipt_ids
    WHERE b.beat_index=2 AND b.take_id=${first.takeId} LIMIT 1`;
  const [kept] = await memory();
  expect(kept.agenda_lens).toBe("quiet");
  const edited = await reviseTurn(sql,{ ...branch,turnSeq:1,expectedHeadSeq:await headSeq(sql),fromBeatIndex:1,editedProse:"New." });
  expect(edited).toMatchObject({ dropped:1 });
  expect((await readChronicleWindow(sql,branch)).items[0].beats.map(b=>b.proseLiteral)).toEqual(["A","New.","C"]);
  expect((await memory())[0]).toEqual(kept);
});

test("entity and wiki changes advance CAS independently of swipe, continue, settlement and historical counts",async () => {
  await using f = await fixture();
  const { sql,host } = f;
  await runPhaseA1Turn(sql,start,host);
  await commitKernelMutation(sql,{ ...write,expectedHeadSeq:await headSeq(sql),entities:[entity("pier","place")] });
  await upsertWikiArticle(sql,wiki,{ slug:"port",title:"Port",markdownTemplate:"Salt.",expectedHeadSeq:await headSeq(sql) });
  const ref = async () => ({ ...branch,turnSeq:1,expectedHeadSeq:await headSeq(sql) });
  expect((await runPhaseA0Barrier(sql,await ref())).head.lastTurnSeq).toBe(1);
  expect((await readChronicleWindow(sql,branch)).items[0].phaseB1Status).toBe("settled");
  const stale = { ...await ref(),expectedHeadSeq:1 };
  const narrate = async () => narrator("The sea.","sea");
  const swipe = { mode:"another_telling" as const,play:async () => ({ beats:[narrator("Waves.")] }) };
  const conflict = expect.objectContaining({ status:409,code:"head_seq_conflict" });
  await expect(swipeTurn(sql,{ ...stale,...swipe })).rejects.toThrow(conflict);
  await expect(dispatchTurnSituation(sql,host,{ situation:"continue",input:stale,narrate })).rejects.toThrow(conflict);
  expect(await swipeTurn(sql,{ ...await ref(),...swipe })).toMatchObject({ turnSeq:1 });
  const joined = await dispatchTurnSituation(sql,host,{ situation:"continue",input:await ref(),narrate });
  if (!joined || typeof joined !== "object" || !("settlement" in joined)) throw Error("missing settlement");
  expect(await joined.settlement).toMatchObject({ status:"settled" });
  expect(await reviseTurn(sql,{ ...await ref(),previewOnly:true })).toMatchObject({ historical:false,downstreamTurns:0 });
  expect(await runPhaseA1Turn(sql,await ref(),host)).toMatchObject({ turnSeq:2 });
  expect(await reviseTurn(sql,{ ...await ref(),previewOnly:true })).toMatchObject({ historical:true,downstreamTurns:1 });
});

test("deleting a turn restores private state, Wiki twins and the complete parent chain without removing world setup",async () => {
  await using f = await fixture();
  const { sql,host } = f;
  const carrier = (placeId: string) => entity("reed","person",{ mode:"at_place",pose:{ placeId,realityId:"r1" } });
  const bag = entity("bag","container",{ mode:"inside",parentEntityId:"reed" });
  await commitKernelMutation(sql,{ ...write,expectedHeadSeq:0,entities:[entity("pier","place"),entity("inn","place"),
    carrier("pier"),bag,entity("pin","item",{ mode:"upon",surfaceEntityId:"bag" }),
    entity("gem","item",{ mode:"part_of",hostEntityId:"pin" })] });
  const page = { slug:"ship",title:"Ship",markdownTemplate:'{{#secret known="reed"}}Old wreck{{/secret}}' };
  await upsertWikiArticle(sql,wiki,{ ...page,expectedHeadSeq:1 });
  const twin = async () => await sql`SELECT norm_sha256,known_seat_ids FROM rpe_v5.rpe_secret_twin_hash
    WHERE branch_id='east' ORDER BY norm_sha256 LIMIT 10`;
  const before = await twin();
  expect(before).toHaveLength(1);
  await upsertTier3Self(sql,{ ...mind,self,turnSeq:0 });
  await upsertTier1Slot(sql,{ ...mind,slotId:"wish",slotIndex:1,kind:"active_want",text:"Wait",
    sourceBlueprintId:"weather",updatedAtTurnSeq:0 });
  const beforeSeq = await headSeq(sql);
  await sql`INSERT INTO rpe_v5.rpe_cast_private_desk(world_id,branch_id,actor_id,doc_path,state_seq,content_md)
    VALUES ('isles','east','reed','note',${beforeSeq},'Old')`;
  const turn = await dispatchTurnSituation(sql,host,{ situation:"no-premise",input:{ ...start,expectedHeadSeq:await headSeq(sql) },
    open:async () => ({ premise:"Tide",contract:"Stay",places:["pier"] }) });
  if (!turn || typeof turn !== "object" || !("settlement" in turn) || !("artifact" in turn)) throw Error("missing turn");
  expect(turn.turnSeq).toBe(1);
  await turn.settlement;
  await commitKernelMutation(sql,{ ...write,expectedHeadSeq:await headSeq(sql),entities:[carrier("inn"),bag] });
  await upsertWikiArticle(sql,wiki,{ ...page,expectedHeadSeq:await headSeq(sql),markdownTemplate:'{{#secret known="jay"}}New wreck{{/secret}}' });
  expect(await twin()).not.toEqual(before);
  await upsertTier3Self(sql,{ ...mind,self:{ ...self,voiceFingerprint:"changed" },turnSeq:turn.headSeq });
  await upsertTier1Slot(sql,{ ...mind,slotId:"want",slotIndex:1,kind:"active_want",text:"Leave",updatedAtTurnSeq:turn.headSeq });
  const afterSeq = await headSeq(sql);
  await sql`INSERT INTO rpe_v5.rpe_cast_private_desk(world_id,branch_id,actor_id,doc_path,state_seq,content_md)
    VALUES ('isles','east','reed','note',${afterSeq},'New'),('isles','east','reed','extra',${afterSeq},'New')`;
  await proposeTier3Growth(sql,{ ...proposal,field:"conviction",proposedText:"Stay." });
  await raiseCastObjection(sql,{ ...mind,turnSeq:1,beatIndex:0,reason:"Impossible" });
  expect(await deleteTurnFromSeq(sql,{ ...branch,turnSeq:1,expectedHeadSeq:await headSeq(sql) })).toMatchObject({ headSeq:beforeSeq });
  expect((await getTier3Self(sql,mind))?.voiceFingerprint).toBe("quiet");
  expect((await sql`SELECT working_slots FROM rpe_v5.rpe_cast_seat_config
    WHERE branch_id='east' AND actor_id='reed' ORDER BY state_seq DESC LIMIT 1`)[0].working_slots)
    .toMatchObject([{ slotId:"wish",text:"Wait",sourceBlueprintId:"weather" }]);
  expect([...await sql`SELECT content_md FROM rpe_v5.rpe_cast_private_desk WHERE branch_id='east' LIMIT 2`]).toEqual([{ content_md:"Old" }]);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_growth_proposal WHERE branch_id='east' LIMIT 1`).toHaveLength(0);
  expect(await sql`SELECT 1 FROM rpe_v5.rpe_cast_objection WHERE branch_id='east' LIMIT 1`).toHaveLength(0);
  expect(await twin()).toEqual(before);
  expect((await sql`SELECT place_id FROM rpe_v5.rpe_kernel_head_ptr WHERE branch_id='east'
    AND entity_id IN ('reed','bag','pin','gem') LIMIT 4`).map(r=>r.place_id)).toEqual(["pier","pier","pier","pier"]);
});

test("turn pictures follow the binding revision, seat grants and undo on parent and child", async () => {
  await using f = await fixture();
  const { sql,host } = f;
  const { takeId } = await runPhaseA1Turn(sql,start,{ ...host,play:()=>[{ ...narrator("The dock."),
    witnesses:["reed","jay","fin"].map(actorId=>({ actorId,clarity:"clear" as const,perceivedText:"The dock." })) }] });
  await sql`INSERT INTO rpe_v5.rpe_media_asset VALUES('abc','image/png',1,1,1,NULL,'abc',1)`;
  const pictures = async (branchId:string,viewerSeatId?:string,veilOpen=false) =>
    (await readChronicleWindow(sql,{ ...branch,branchId,viewerSeatId,veilOpen })).items[0].turnPictures;
  for (const branchId of ["east","west"] as const) {
    const key = { ...write,branchId };
    await commitKernelMutation(sql,{ ...key,expectedHeadSeq:await headSeq(sql,branchId),entities:[entity(branchId,"place")] });
    await upsertWikiArticle(sql,{ ...wiki,branchId },{ slug:branchId,title:branchId,markdownTemplate:"Salt.",expectedHeadSeq:await headSeq(sql,branchId) });
    const binding = { mediaSha256:"abc",targetKind:"turn_picture" as const,targetId:takeId,pictureLedgerState:"kept" as const };
    const change = await bindMediaAsset(sql,{ ...key,expectedHeadSeq:await headSeq(sql,branchId),binding:{ ...binding,
      membraneVisibility:{ allowSeatIds:["reed","jay"],denySeatIds:["jay"] } } });
    const count = branchId==="east" ? 1 : 2;
    expect(await pictures(branchId,"reed")).toEqual(Array(count).fill({ mediaSha256:"abc",state:"kept" }));
    expect(await pictures(branchId,undefined,true)).toHaveLength(count);
    expect(await pictures(branchId,"jay",true)).toEqual([]);
    expect(await pictures(branchId,"fin")).toEqual([]);
    if (branchId==="east") await createBranch(sql,{ worldId:branch.worldId,parentBranchId:branchId,
      branchId:"west",label:"West",rphSessionId:"west" });
    const undo = await undoKernelReceipt(sql,{ ...key,receiptId:change.receiptId,expectedHeadSeq:change.headSeq });
    expect(await pictures(branchId,"reed")).toHaveLength(count-1);
    await bindMediaAsset(sql,{ ...key,expectedHeadSeq:undo.headSeq,binding:{ ...binding,
      membraneVisibility:{ public:true,denySeatIds:["jay"] } } });
    expect(await pictures(branchId,"jay")).toEqual([]);
    expect(await pictures(branchId,"fin")).toHaveLength(1);
  }
});

test("deleting turn two restores the first preimages of hearing, decay, warp and objection resolution",async () => {
  await using f = await fixture();
  const { sql,host } = f;
  await runPhaseA1Turn(sql,start,{ ...host,play:()=>[{ ...narrator("Ring."),
    witnesses:[{ actorId:"reed",clarity:"clear",perceivedText:"Ring." }] }] });
  const waiting = await listPendingSensoryReceipts(sql,mind);
  expect(waiting).toHaveLength(1);
  const { objectionId } = await raiseCastObjection(sql,{ ...mind,turnSeq:1,beatIndex:0,reason:"Too far" });
  const original = await recordTier2Memory(sql,{ ...mind,turnSeq:1,worldClockMs:1000,subjectiveText:"Fog.",
    emotionalCharge:0.2,retention:"ephemeral",provenance:{ sourceReceiptIds:[],syntheticOrigin:"inference",
      agendaLens:"Watch",epistemicChain:{ mode:"inferred",hops:0 },fidelityState:"vivid",confidence:"suspects" } });
  await runPhaseA1Turn(sql,{ ...branch,expectedHeadSeq:await headSeq(sql) },host);
  expect((await runPhaseA0Barrier(sql,{ ...branch,expectedHeadSeq:await headSeq(sql),actorIds:["reed"] })).sensory).toBe(1);
  expect(await applyMemoryDecay(sql,{ ...mind,turnSeq:2,settleAfterTurns:1,fadeAfterTurns:3 })).toBe(2);
  await warpTier2Memory(sql,{ ...mind,turnSeq:2,memoryId:original.memoryId,subjectiveText:"Smoke.",driftReason:"Fear" });
  await resolveCastObjection(sql,{ ...mind,callerRole:"Author",turnSeq:2,objectionId,disposition:"kept" });
  const state = async () => ({
    memories: (await memoryTimeline(sql,mind)).items,
    pending: await listPendingSensoryReceipts(sql,mind),
    objections: await listCastObjections(sql,mind),
  });
  const changed = await state();
  expect(changed.memories).toHaveLength(2);
  expect(changed.memories.find(m=>m.memoryId===original.memoryId)).toMatchObject({ subjectiveText:"Smoke." });
  expect(changed.pending).toHaveLength(0);
  expect(changed.objections[0].disposition).toBe("kept");
  await deleteTurnFromSeq(sql,{ ...branch,expectedHeadSeq:await headSeq(sql),turnSeq:2 });
  const restored = await state();
  expect(restored.memories).toHaveLength(1);
  expect(restored.memories[0]).toMatchObject({ subjectiveText:original.subjectiveText,provenance:original.provenance,
    emotionalCharge:original.emotionalCharge,retention:original.retention });
  expect(restored.pending).toEqual(waiting);
  expect(restored.objections[0].disposition).toBe("pending");
});

for (const [kind,fork] of [["fork",createBranch],["Shower Rehearsal",createRehearsalFork]] as const) {
  test(kind+" inherits the cast, adjacent promises, hearing and evidence, and isolates each edit",async () => {
    await using f = await fixture();
    const { sql,host } = f;
    await upsertTier3Self(sql,{ ...mind,self,turnSeq:0,understudyMode:"spirit" });
    await insertPortal(sql,"east",0);
    const first = await runPhaseA1Turn(sql,{ ...start,expectedHeadSeq:await headSeq(sql),
      promises:[{ placeId:"pier",entityIds:[],summary:"Rain",delivery:{ wet:true } }],
      friction:[{ actor:"author",surface:"sky",needed:"rain",instead:"wind" }] },
    { ...host,play:()=>[narrator("A","a"),{ ...narrator("B","b"),
      witnesses:[{ actorId:"reed",clarity:"clear",perceivedText:"B" }] }] });
    await commitKernelMutation(sql,{ ...write,expectedHeadSeq:await headSeq(sql),entities:[entity("pier","place")] });
    const forkSeq = await headSeq(sql);
    await runPhaseA1Turn(sql,{ ...branch,expectedHeadSeq:forkSeq },host);
    const parent = await readTurnForensics(sql,{ ...first,includeReceipts:true });
    const original = await readChronicleWindow(sql,branch);
    const hearing = await listPendingSensoryReceipts(sql,mind);
    expect(hearing).toHaveLength(1);
    for (const branchId of ["revise","swipe","edit","join"]) {
      const ref = { ...branch,branchId,turnSeq:1,expectedHeadSeq:forkSeq };
      await fork(sql,{ worldId:branch.worldId,branchId,parentBranchId:branch.branchId,label:branchId,
        rphSessionId:branchId,forkStateSeq:forkSeq });
      const child = await f.openHost(branchId);
      expect(await readTurnForensics(sql,{ ...ref,includeReceipts:true })).toEqual(parent);
      await expect(readTurnForensics(sql,{ ...ref,turnSeq:2,includeReceipts:true })).rejects.toThrow("not_found");
      expect((await readChronicleWindow(sql,ref)).items).toEqual([original.items[1]]);
      if (branchId==="revise") {
        const action = { situation:"impersonate" as const,input:{ ...ref,actorId:"reed",intent:"Go" },
          understudy:async (mode:string,intent:string)=>[mode,intent].join(" ") };
        await expect(dispatchTurnSituation(sql,host,action)).rejects.toThrow("not_found");
        expect(await dispatchTurnSituation(sql,child,action)).toMatchObject({ playedBy:"understudy",prose:"spirit Go" });
        await enqueueSensoryReceipt(sql,{ branchId,actorId:"jay",turnSeq:1,beatIndex:0,realityId:"r1",
          perceivedText:"Waves",clarity:"clear" });
        const scope = { ...ref,expectedHeadSeq:await headSeq(sql,branchId),placeIds:["inn"],actorIds:["jay"] };
        const barrier = await runPhaseA0Barrier(sql,scope,branchId);
        expect(barrier).toMatchObject({ sensory:2,promises:1 });
        expect(await runPhaseA0Barrier(sql,{ ...scope,expectedHeadSeq:await headSeq(sql,branchId) },branchId)).toMatchObject({ sensory:0,promises:0 });
        expect(await listPendingSensoryReceipts(sql,{ ...mind,branchId })).toEqual([]);
        expect([...await sql`SELECT actor_id,world_clock_ms FROM rpe_v5.rpe_cast_episode
          WHERE branch_id=${branchId} ORDER BY actor_id LIMIT 3`]).toMatchObject([
          { actor_id:"jay",world_clock_ms:barrier.head.clock },{ actor_id:"reed" }]);
        const { receipts } = await readTurnForensics(sql,{ ...ref,includeReceipts:true });
        const delivered = receipts.find((r:{ op_kind:string })=>r.op_kind==="promise_delivery");
        expect(receipts).toContainEqual(expect.objectContaining({ op_kind:"promise",superseded_by_receipt_id:delivered.receipt_id }));
        await reviseTurn(sql,{ ...ref,expectedHeadSeq:await headSeq(sql,branchId),fromBeatIndex:1,replacement:[narrator("X")] });
      } else if (branchId==="swipe") {
        await swipeTurn(sql,{ ...ref,mode:"another_telling",play:async plan=>{
          expect(await plan.readAttempt(first.takeId)).toHaveLength(2);
          return { beats:[narrator("X")] };
        } });
        expect((await runPhaseA0Barrier(sql,{ ...ref,expectedHeadSeq:await headSeq(sql,branchId),actorIds:["reed"] })).sensory).toBe(0);
      } else if (branchId==="edit") {
        await editTurnProse(sql,{ ...ref,editedProse:"X",fromBeatIndex:0 });
      } else {
        const result = await dispatchTurnSituation(sql,child,{ situation:"continue",input:ref,narrate:async ()=>narrator("X") });
        if (!result || typeof result!=="object" || !("settlement" in result)) throw Error("missing settlement");
        expect(await result.settlement).toMatchObject({ status:"settled" });
      }
      const [turn] = (await readChronicleWindow(sql,ref)).items;
      expect(turn.beats.map(b=>b.proseLiteral)).toEqual(branchId==="revise" ? ["A","X"] :
        branchId==="swipe" ? ["X"] : branchId==="edit" ? ["X","B"] : ["A","B","X"]);
      expect((await readTurnForensics(sql,{ ...ref,includeReceipts:true })).takeId).toBe(turn.activeTakeId);
      expect(turn.takeCount).toBe(branchId==="join" ? 1 : 2);
      expect(await readTurnForensics(sql,{ ...first,includeReceipts:true })).toEqual(parent);
      expect(await readChronicleWindow(sql,branch)).toEqual(original);
      expect(await listPendingSensoryReceipts(sql,mind)).toEqual(hearing);
      expect(await sql`SELECT 1 FROM rpe_v5.rpe_cast_episode WHERE branch_id='east' LIMIT 1`).toHaveLength(0);
    }
    // The parent's later claim and delivery cannot close an earlier cut.
    expect(await runPhaseA0Barrier(sql,{ ...branch,expectedHeadSeq:await headSeq(sql),placeIds:["inn"] })).toMatchObject({ sensory:1,promises:1 });
    const cut = { ...branch,branchId:"early",turnSeq:1,expectedHeadSeq:forkSeq };
    await fork(sql,{ ...cut,parentBranchId:"east",label:"Early",rphSessionId:"early",forkStateSeq:forkSeq });
    expect(await readTurnForensics(sql,{ ...cut,includeReceipts:true })).toEqual(parent);
    await insertPortal(sql,"early",forkSeq,true);
    expect(await runPhaseA0Barrier(sql,{ ...cut,placeIds:["inn"] })).toMatchObject({ sensory:0,promises:0 });
    expect(await runPhaseA0Barrier(sql,{ ...cut,expectedHeadSeq:await headSeq(sql,"early"),placeIds:["pier"] })).toMatchObject({ sensory:1,promises:1 });
  });
}
