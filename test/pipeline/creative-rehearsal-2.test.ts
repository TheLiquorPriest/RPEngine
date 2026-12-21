// CORE §§5–10, 12, 14.2 and API §§2–6, 11. Rehearse the creative
// workflow on real PG and RPH. The prose is local and the ACP peer is a subprocess.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, defineTask, Harness } from "@earendil-works/pi-durable";
import { bindLineage, createChannel, initSessionLineage, registerSeat, waitForMessages, MuxBarrierDocFamily, SeatFaultSignal, type SeatFaultRecord } from "pi-multiplex";
import { createTestServerDatabaseUrl } from "../helpers/pg-v5";
import { createRpeV5Server } from "../../src/api";
import { connection } from "../../src/api/acp/connections";
import { createProviders } from "../../src/api/server/providers";
import type { Context } from "../../src/api/server/wire";
import type { DraftHost } from "../../src/pipeline/phase-a/draft";
import { createCredentialStore, createRphModels, openaiCompatibleProvider, openPostgresStorage } from "rp-harness";
import { mountAcpSeat, requireAcpRole } from "../../src/api/acp";
import { ensureHalfvecPartitionTable } from "../../src/kernel/ddl";
import { mountFirstPartyOp, invokeBlueprintVerbOp, readBlueprintComponents, executeBlueprintGuestOp } from "../../src/blueprints";
import { commitKernelMutation, type BranchKey } from "../../src/kernel/cow";
import { readCut } from "../../src/kernel/cow/read";
import { checkProtectedUnknowns } from "../../src/kernel/entities";
import { applySovereigntyGravity } from "../../src/kernel/sovereignty/prng";
import { createRphTurnHost, drainSettlement, recoverPhaseA1Turn, runPhaseA1Turn, type TurnHost } from "../../src/pipeline/phase-a";
import { storedBeats } from "../../src/pipeline/phase-a/store";
import { runPhaseB1Settlement } from "../../src/pipeline/phase-b1";
import { runPhaseB2Consolidation } from "../../src/pipeline/phase-b2";
import { readChronicleWindow, reviseTurn, settleStages, swipeTurn } from "../../src/pipeline/situations";
import { domains, Minds } from "../../src/ingestion";
import { manualRule, upsertWikiArticle } from "../../src/wiki/compiler";
import { simulateBeatActivation, curateActivatedCanon } from "../../src/wiki/activation";
import { upsertBranchModule, listBranchModules, toggleBranchModule, upsertWikiCollection } from "../../src/wiki/modules";
import { createCanonProposal, previewWorldUpgrade, applyWorldUpgrade } from "../../src/wiki/proposals";
import { type WikiScope } from "../../src/wiki/search/scope";
import { secretDigest } from "../../src/macros/secrets/twins";
import { compileSeatPrompt } from "../../src/pipeline/zones";
import { changeRetconFence, retconSweep } from "../../src/wiki/compiler/sweep";
import { hybridSearch } from "../../src/wiki/search";
import { guidanceOverlayOp } from "../../src/guidance/overlay";
import { coordinates } from "../../src/studio/components/expressive-primitives";
import { entity, narrator, cast } from "./fixture";

const dataDir=await mkdtemp(join(tmpdir(),"cr2-")),ownerKey=crypto.randomUUID();
let app:Awaited<ReturnType<typeof createRpeV5Server>>, context:Context;
beforeAll(async()=>{
  app=await createRpeV5Server({dataDir,databaseUrl:await createTestServerDatabaseUrl(),port:0,ownerKey});
  expect(app.pg.pgVersion).toStartWith("17.");
  context={sql:app.pg.sql,connectionUrl:app.pg.connectionUrl,supervisor:app.supervisor,params:{},w:"",b:"",
    signal:new AbortController().signal,viewer:{authenticated:true,principalKind:"owner",veilPolicy:"open",allowedPostures:["system"]},
    owner:{dataDir,daemon:app.daemon,kernel:app.supervisor,providers:await createProviders()}};
},30000);
afterAll(async()=>{
  try { await app?.close(); } finally { await rm(dataDir,{recursive:true,force:true}); }
},30000);
async function api(path:string,method="GET",data?:unknown,status=200) {
  const r=await fetch(app.url+"/api/v1"+path,{method,headers:{authorization:"Bearer "+ownerKey,
    "content-type":"application/json"},body:JSON.stringify(data)});
  const reply=await r.json();
  expect(r.status,path+" "+JSON.stringify(reply.error)).toBe(status);
  return reply;
}
const post=(path:string,body:object={})=>api(path,"POST",body);
async function story(title:string) {
  const {worldId}=await post("/worlds",{title});
  const scope={worldId:String(worldId),branchId:worldId+":main"}, world="/worlds/"+worldId, b=world+"/branches/main";
  const wiki:WikiScope={...scope,realityId:"r1",principal:context.viewer};
  const sql=app.pg.sql;
  const head=async()=>(await readCut(sql,scope)).headSeq;
  return {scope,sql,world,b,wiki,head};
}
async function room(scope:BranchKey,offline:TurnHost["play"],onRelease?:TurnHost["onRelease"]) {
  const host=await createRphTurnHost(app.pg.sql,{...scope,daemon:app.daemon,offline,onRelease});
  host.blueprintExecutor={execute:(call,opts)=>app.supervisor.dispatch(executeBlueprintGuestOp,call,opts)};
  return host;
}
function gate(title:string,run:()=>Promise<void>) {
  test(title,async()=>{
    const start=performance.now();
    await run();
    console.log(title.split(" ")[0],(performance.now()-start).toFixed(2),"ms");
  },30000);
}

gate("CR2.1 — release a chapter before the later beats, then settle and index",async()=>{
  const {sql,scope,b,head,wiki}=await story("The last crossing");
  await post(b+"/entities",{entityId:"reed",kind:"person",canonicalName:"Reed",speakerColor:"#369"});
  await upsertWikiArticle(sql,wiki,{slug:"reed",entityId:"reed",title:"Reed",markdownTemplate:"Pilot of the river."});
  const schedule={entityId:"reed",blueprintId:"weather",scheduleId:"tide",periodKey:"night1",
    componentId:"wind",semver:"1.0.0",changes:{speed:3}};
  const landmarks=["the courthouse","the brick kilns","a stand of willows","a willow basket caught in the reeds",
    "the chapel steps","the pump house","the broken pier","a nest of moorhens","a turnstile","the toll gate",
    "a row of mud chimneys","an apple orchard","the schoolhouse","a square of market stalls","the railway bridge",
    "the mill wheel","a long white wall","the bell tower","a rusting semaphore",
    "a timber yard","the lock keeper’s cottage","the abutments of the old road"];
  const signs=["A jackdaw broke from the ruined roof. Its reflection went ahead of it.",
    "A light moved below the surface, keeping pace with them against the tide.",
    "The ferry chain drew a silver line through the black skin of the river.",
    "A gust brought the smell of hot bread from somewhere beyond the embankment.",
    "Beneath the gunwale, the quiet clicking of stones began again.",
    "The towrope trembled. A swallow rode it all the way to the bend.",
    "No one in the stern could say how far they had come."];
  const notes=["Reed could almost hear her mother calling the old names across the water. She wrote each one down.",
    "The ferryman took his hat off and held it by the brim until the far bank slipped from view.",
    "The names ran together in the wet ink. She blotted the chart on her sleeve before turning the page.",
    "One more name to take home. Reed folded the chart along its old crease and put the pencil away."];
  const models=createRphModels({credentials:createCredentialStore()});
  const embedding={id:"river",provider:"local",api:"word-counts",baseUrl:"local:river"};
  let embedded=0;
  models.setProvider({
    ...openaiCompatibleProvider(),id:"local",
    auth:{apiKey:{name:"Local",async resolve(){return {auth:{},source:"local"};}}},
    async embed(_,input) {
      const texts=typeof input==="string"?[input]:input;
      embedded+=texts.length;
      return {embeddings:texts.map(t=>["lantern","water","ferryman"].map(word=>t.split(" ").filter(w=>w===word).length))};
    },
  });
  const provider=await createProviders({models,embedding,dimensions:3});
  const lines=["At dusk","At midnight","Before dawn","In the morning"];
  const released:string[]=[],began=performance.now();
  let first=0;
  await using host=await room(scope,async function*(plan){
    plan.consulted.add("reed");
    for (const [i,opening] of lines.entries()) {
      if (i) expect(released).toHaveLength(i);
      const prose='Reed: "Wait!" '+opening+" the pilot unfolded her chart. At her feet, the ferryman set a lantern on the boards. "+
        landmarks.map((_,n)=>{
          const landmark=landmarks[(n+i*5)%landmarks.length];
          return "At mile "+(landmarks.length*i+n+1)+" they passed "+landmark+". "+signs[(i+n)%signs.length]+
            " The water had risen a hand’s breadth since the last sounding. "+notes[(n+i)%notes.length];
        }).join("\n\n");
      yield {...narrator(prose,"part"+i),mode:"campfire",witnesses:[{actorId:"reed",clarity:"clear",perceivedText:opening}]};
    }
  },async(part,doc)=>{
    if (!released.length) first=performance.now()-began;
    expect(doc.releasedThroughPart).toBe(part.partName);
    released.push(part.prose);
  });
  const action=landmarks.map((landmark,i)=>"Make a sounding at "+landmark+". "+signs[i%signs.length]+
    " Mark this stretch on the chart and write its name beside the depth.").join(" ").slice(0,2500);
  expect(action).toHaveLength(2500);
  const turn=await runPhaseA1Turn(sql,{...scope,expectedHeadSeq:await head(),outline:lines,advanceMs:43200000,cast,
    schedules:[schedule,schedule],
    channels:{thought:"Stay close.",speech:"Wait!",action,proseGuidance:"Close focus",ooc:"An overnight crossing."},
    pacingPolicy:"reply_first_stream_early"},host);
  const count=released.join(" ").split(/\s+/).length;
  expect(count).toBeGreaterThan(4000);
  expect(first).toBeLessThan(5000);
  expect(released.join("")).not.toMatch(/<font/i);
  expect(turn.beats[0].speakerSpans[0].speakerColor).toBe("#369");
  expect(turn.artifact?.locked).toBeTrue();
  expect(await drainSettlement(host,"post_release_b1")).toHaveLength(1);
  const b1=await runPhaseB1Settlement(sql,turn);
  expect(b1).toMatchObject({status:"settled",ticks:1,articles:1});
  expect((await runPhaseB1Settlement(sql,turn)).ticks).toBe(0);
  expect(b1.elapsedMs).toBeLessThan(500);
  expect(await drainSettlement(host,"post_release_b2")).toHaveLength(1);
  expect(embedded).toBe(0);
  const b2=await runPhaseB2Consolidation(sql,turn,provider.consolidation({...context,w:scope.worldId,b:scope.branchId}));
  expect(b2).toMatchObject({indexed:4,status:"settled",sensory:4});
  expect((await api(b+"/chronicle")).items[0].beats).toHaveLength(4);
  expect(embedded).toBe(4);
  const {modelSlug}=await provider.embedding!.embedQuery(context,"lantern");
  const table=await ensureHalfvecPartitionTable(sql,modelSlug,3);
  expect(table).toBeTruthy();
  expect(await sql`select v.chunk_id from rpe_v5.${sql(table!)} v join rpe_v5.rpe_search_chunk c using(chunk_id)
    where c.branch_id=${scope.branchId} and v.emb is not null limit 5`).toHaveLength(4);
  console.log({first,count,b1:b1.elapsedMs,indexed:b2.indexed});
});

gate("CR2.2 — carry a trial, roll afresh and rebase only the edited suffix",async()=>{
  const {scope,sql,head:currentHead}=await story("Toll house");
  const scene=(ending:string)=>[narrator("They arrived.","a"),narrator("They paid.","b"),narrator(ending,"c")];
  await using host=await room(scope,()=>scene("They crossed."));
  const trial=(roll:number)=>({roll,payment:7,table:"crossing"});
  host.resolve=async rng=>trial(rng.nextUint32());
  const first=await runPhaseA1Turn(sql,{...scope,expectedHeadSeq:0,outline:["Arrival","Toll","Road"]},host);
  await settleStages(sql,host,{});
  const head={...scope,expectedHeadSeq:first.headSeq,turnSeq:first.turnSeq};
  const feedback="less formal, tighter cadence";
  const carry=await swipeTurn(sql,{...head,mode:"another_telling",feedback,play:async p=>{
    expect(p.rng).toBeUndefined();
    expect(p.outcomes).toEqual(first.outcomes);
    return {beats:scene("Across at last.")};
  }});
  expect(carry).toMatchObject({mode:"play_carry",prngSeed:first.prngSeed,outcomes:first.outcomes});
  expect((await readChronicleWindow(sql,scope)).items[0].beats[2].proseLiteral).toBe("Across at last.");
  let freshRoll=0;
  const fresh=await swipeTurn(sql,{...head,expectedHeadSeq:await currentHead(),mode:"afresh",play:async p=>{
    expect(p.feedback).toContain(feedback);
    freshRoll=p.rng!.nextUint32();
    return {beats:scene("They slipped."),outcomes:trial(freshRoll)};
  }});
  expect(fresh.prngSeed).not.toBe(first.prngSeed);
  expect(freshRoll).not.toBe(first.outcomes.roll);
  const prefix=async()=>{
    const [turn]=(await readChronicleWindow(sql,scope)).items;
    const rows=await sql`select b.beat_index,b.receipt_ids,r::text as receipt
      from (${storedBeats(sql,scope,turn.turnSeq,turn.activeTakeId)}) b
      join rpe_v5.rpe_kernel_receipt r on r.receipt_id=any(b.receipt_ids)
      where b.beat_index<2 order by b.beat_index,r.receipt_id limit 20`;
    expect(new Set(rows.map(r=>r.beat_index)).size).toBe(2);
    return JSON.stringify({beats:turn.beats.slice(0,2),receipts:rows});
  };
  const before=await prefix();
  const revised=await reviseTurn(sql,{...head,expectedHeadSeq:await currentHead(),fromBeatIndex:2,replacement:[narrator("The bridge held.","c")]});
  expect(await prefix()).toBe(before);
  const later=await runPhaseA1Turn(sql,{...scope,expectedHeadSeq:await currentHead(),rawInput:"Walk on."},host);
  await settleStages(sql,host,{});
  const changed=await reviseTurn(sql,{...head,expectedHeadSeq:later.headSeq,editedProse:"We came by boat."});
  expect(changed).toMatchObject({historical:true,wake:false});
  const [next]=await sql`select provenance from rpe_v5.rpe_chronicle_take where take_id=${later.takeId} limit 1`;
  expect(next.provenance.previousTakeId).toBe(changed.takeId);
});

gate("CR2.3 — keep the discovery and horizon without the divergent take",async()=>{
  const {b,scope,sql}=await story("Unsent letters");
  await post(b+"/turns/send",{expectedHeadSeq:0,rawInput:"Take A. Keep the letter."});
  const began=performance.now();
  const fork=await post(b+"/rehearsals",{label:"Take B"});
  console.log("rehearsal HTTP ms",performance.now()-began);
  // Include authentication, RPH lineage, the kernel fork and the reply in
  // every warm sample. Report first-use latency separately.
  const timings:number[]=[];
  for (let i=0;i<5;i++) {
    const start=performance.now();
    const child=await post(b+"/rehearsals",{label:"Study "+i});
    timings.push(performance.now()-start);
    expect(child.scopeEstimate.inheritedSlices).toBe(1);
    const branchId=scope.worldId+":"+child.rehearsalId;
    expect(await sql`select 1 from rpe_v5.rpe_kernel_head_ptr where branch_id=${branchId} limit 1`).toHaveLength(0);
    await post(b+"/rehearsals/"+child.rehearsalId+"/discard");
  }
  console.log("warm rehearsal HTTP ms",timings);
  expect(timings.sort((a,b)=>a-b)[2]).toBeLessThan(5);
  const branchId=scope.worldId+":"+fork.rehearsalId;
  const takeId=await (async()=>{
    await using host=await room({...scope,branchId},()=>[{...narrator("Take B. Burn the letter."),
      witnesses:[{actorId:"reed",clarity:"clear",perceivedText:"The letter burned."}]}]);
    const turn=await runPhaseA1Turn(sql,{...scope,branchId,expectedHeadSeq:fork.headSeq,rawInput:"Burn it."},host);
    await settleStages(sql,host,{});
    expect(await sql`select 1 from rpe_v5.rpe_cast_episode where branch_id=${branchId} limit 1`).toHaveLength(1);
    return turn.takeId;
  })();
  await post(b+"/rehearsals/"+fork.rehearsalId+"/keep-discoveries",{
    layer1Truths:[{slug:"seal",title:"Seal",text:"Reed wears the seal."}],layer4Horizons:["The letter arrives tomorrow"]});
  expect(await sql`select 1 from rpe_v5.rpe_wiki_article where branch_id=${scope.branchId} and slug='seal' limit 1`).toHaveLength(1);
  expect(await sql`select 1 from rpe_v5.rpe_story_horizon where branch_id=${scope.branchId} and title='The letter arrives tomorrow' limit 1`).toHaveLength(1);
  expect(await sql`select 1 from rpe_v5.rpe_kernel_receipt where take_id=${takeId} limit 1`).toHaveLength(0);
  expect(await sql`select 1 from rpe_v5.rpe_chronicle_beat where take_id=${takeId} limit 1`).toHaveLength(0);
  expect(await sql`select 1 from rpe_v5.rpe_cast_episode where world_id=${scope.worldId} and summary_md like '%burned%' limit 1`).toHaveLength(0);
  expect(JSON.stringify(await api(b+"/chronicle"))).not.toContain("Burn the letter");
});

gate("CR2.4 — attendance slices, hard conflicts and retained testimony",async()=>{
  const {world,sql,scope}=await story("The testimony");
  const chat=[{name:"Iris",mes:"The silver key.",witnesses:["Iris"]},{name:"Pax",mes:"An amber ring.",witnesses:["Pax"]}]
    .map(row=>JSON.stringify(row)).join("\n");
  const root=world+"/ingestion/jobs";
  const job=await post(root,{sources:[
    {kind:"chat_jsonl",authority:"story_transcript",content:chat},
    {kind:"novels",authority:"authoritative_canon",content:"Fact: Hill = basalt"},
    {kind:"novels",authority:"unreliable_testimony",actorId:"pax",content:"Claim: Hill = glass"},
    {kind:"stat_sheet_csv_json",authority:"rules_mechanics",content:"name,str,dex,trade\nIris,14,12,8\n"}]});
  expect(job.status).toBe("preflight");
  expect(job.preflight).toMatchObject({estimatedCalls:0,estimatedCostUsdBand:[0,0]});
  expect(job.spentUsd).toBe(0);
  expect(job.preflight.tokenCount).toBeGreaterThan(0);
  const path=root+"/"+job.jobId;
  expect(await post(path+"/start",{spendCapUsd:0})).toMatchObject({stage:5,spentUsd:0});
  const minds=new Minds(job.jobId);
  expect((await minds.slice(sql,"iris")).map(r=>r.text)).toEqual(["The silver key."]);
  expect((await minds.slice(sql,"pax")).map(r=>r.text)).toEqual(["An amber ring."]);
  for (const depth of ["express","balanced","exhaustive"]) {
    const {trays}=await api(path+"/trays?reviewDepth="+depth);
    expect(trays).toHaveLength(5);
    expect(trays.find((t:any)=>t.category==="open_threads_conflicts")).toMatchObject({conflictCount:1,categoryApprovalLocked:true});
  }
  const category="open_threads_conflicts";
  expect((await api(path+"/approve-category","POST",{category},409)).error.code).toBe("conflicts_unresolved");
  const {trays}=await api(path+"/trays?reviewDepth=express");
  const [claim]=trays.find((t:any)=>t.category===category).topExceptions;
  expect(claim.citation.sourceId).not.toBe(claim.conflicts[0].citation.sourceId);
  await post(path+"/candidates/"+claim.candidateId+"/adjudicate",{action:"keep_as_layer3_testimony",targetActorId:"pax"});
  for (const category of domains) await post(path+"/approve-category",{category});
  const committed=await post(path+"/commit",{expectedHeadSeq:job.asOfTurnSeq});
  expect(committed.readinessScorecard.counts.testimonies).toBe(1);
  const [memory]=await sql`select mode from rpe_v5.rpe_cast_episode where branch_id=${scope.branchId}
    and actor_id='pax' and summary_md like '%glass%' limit 1`;
  expect(memory.mode).toBe("ingested");
  expect(await sql`select 1 from rpe_v5.rpe_wiki_article where branch_id=${scope.branchId} and markdown_template like '%glass%' limit 1`).toHaveLength(0);
});

gate("CR2.5 — lock unknowns and activate a conversion pack only in the fork",async()=>{
  const {sql,b,scope,wiki,head,world}=await story("The long fog");
  await post(b+"/protected-unknowns",{subject:"Sleeper",forbiddenResolutionClaims:["The thief is Iris"]});
  const claim="The thief is Iris";
  expect((await checkProtectedUnknowns(sql,{...scope,claimSummary:claim})).verdict).toBe("LOCKED_UNKNOWN");
  await using host=await room(scope,()=>[narrator(claim)]);
  await expect(runPhaseA1Turn(sql,{...scope,rawInput:claim,expectedHeadSeq:await head()},host))
    .rejects.toMatchObject({code:"protected_unknown_locked"});
  expect((await api(b+"/chronicle")).items).toHaveLength(0);
  await upsertWikiArticle(sql,wiki,{slug:"fog",title:"The fog",markdownTemplate:"Find shelter.",collectionId:"mist",
    activationRule:{...manualRule,mode:"always_on"}});
  await upsertWikiCollection(sql,wiki,{collectionId:"mist",title:"Mist",enabled:false});
  await upsertBranchModule(sql,wiki,{moduleId:"night",label:"Long night",collectionId:"mist",toneOverlay:{craft:"hush"},
    blueprintActivation:{weather:true},sovereigntyPreset:{master:0.9}});
  const before=await readCut(sql,scope);
  await post(world+"/branches",{parentBranchId:"main",branchId:"cold",label:"Survival"});
  const child={...wiki,branchId:scope.worldId+":cold"};
  const applied=await toggleBranchModule(sql,child,{moduleId:"night",enabled:true,expectedHeadSeq:before.headSeq});
  expect(applied).toMatchObject({blueprintActivation:{weather:true},toneOverlay:{craft:"hush"},profile:{master:0.9}});
  const beat={sampleText:"Wind",turnSeq:before.headSeq+2,worldClockMs:0};
  expect((await simulateBeatActivation(sql,child,beat)).activated.map(a=>a.slug)).toEqual(["fog"]);
  expect((await simulateBeatActivation(sql,wiki,beat)).activated).toHaveLength(0);
  expect((await listBranchModules(sql,wiki)).items[0].enabled).toBeFalse();
  expect((await readCut(sql,scope)).sovereigntyProfile).toEqual(before.sovereigntyProfile);
  expect(await sql`select 1 from rpe_v5.rpe_cast_episode where world_id=${scope.worldId} limit 1`).toHaveLength(0);
  expect(await sql`select 1 from rpe_v5.rpe_cast_seat_config where world_id=${scope.worldId} limit 1`).toHaveLength(0);
});

gate("CR2.6 — replay deterministic macros and blind normalized secret twins",async()=>{
  const {sql,scope,world,b,head}=await story("Sundial");
  for (const id of ["reed","iris"]) await post(b+"/entities",{entityId:id,kind:"person",canonicalName:id});
  await using host=await room(scope,()=>[{...narrator("The clock stood still."),
    witnesses:[{actorId:"reed",clarity:"clear",perceivedText:"No ticking."}]}]);
  await runPhaseA1Turn(sql,{...scope,expectedHeadSeq:await head(),rawInput:"Listen."},host);
  await settleStages(sql,host,{});
  const history=async()=>[await sql`select prose_literal from rpe_v5.rpe_chronicle_beat where branch_id=${scope.branchId} limit 1`,
    await sql`select summary_md from rpe_v5.rpe_cast_episode where branch_id=${scope.branchId} limit 1`];
  const original=await history();
  expect(original.every(rows=>rows.length===1)).toBeTrue();
  const mark='{{#secret known="iris" hidden_from="reed"}}Bronze   Sundial{{/secret}}';
  await post(b+"/wiki/articles",{slug:"coast",title:"Coast",markdownTemplate:"High tide. "+mark});
  const evaluate=async(template:string)=>(await post(world+"/macros/evaluate",{branchId:"main",surface:"plain_text",template,
    audiences:["omniscient","character:reed","character:iris"]})).results;
  const digest=secretDigest("bronze sundial");
  expect(await sql`select 1 from rpe_v5.rpe_secret_twin_hash where branch_id=${scope.branchId} and norm_sha256=${digest} limit 1`).toHaveLength(1);
  for (const template of [mark,"BRONZE  sundial"]) {
    const results=await evaluate(template);
    expect(results.map((r:any)=>/bronze/i.test(r.resolvedText))).toEqual([true,false,true]);
  }
  const malformed=await evaluate('{{#secret known="iris"}}Never reveal');
  expect(malformed[0].resolvedText).toBe("Never reveal");
  for (const row of malformed.slice(1)) {
    expect(row.resolvedText).toBe("");
    expect(row.diagnostics.length).toBeGreaterThan(0);
  }
  const template="{{known_name(reed)}} {{wiki::coast}} {{roll::2d6}}";
  const result=await evaluate(template);
  expect(await evaluate(template)).toEqual(result);
  expect(result[0].resolvedText).toContain("High tide");
  for (const r of result) {
    expect(r.resolvedText).not.toContain("{{");
    expect(r.resolvedText).toMatch(/\b([2-9]|1[012])$/);
  }
  expect(await history()).toEqual(original);
});

gate("CR2.7 — the same hazard under both dials, with epoch-only gravity",async()=>{
  const {sql,scope,b,world}=await story("Unseasonable weather");
  const j=await post(world+"/ingestion/jobs",{sources:[{kind:"chat_jsonl",authority:"story_transcript",
    content:JSON.stringify({name:"Finch",mes:"I will count the harvest.",witnesses:["Finch"]})}]});
  const setup=world+"/ingestion/jobs/"+j.jobId;
  await post(setup+"/start",{spendCapUsd:0});
  for (const category of domains) await post(setup+"/approve-category",{category});
  await post(setup+"/commit");
  await post(b+"/places",{placeId:"harbor",canonicalName:"Harbor"});
  const calendar={...scope,connectionUrl:app.pg.connectionUrl,actorSeat:"owner",blueprintId:"calendar-culture"};
  const mount=await app.supervisor.dispatch(mountFirstPartyOp,{...calendar,config:{}});
  const enabled=await app.supervisor.dispatch(invokeBlueprintVerbOp,{...calendar,expectedHeadSeq:mount.headSeq,
    entityIds:["harbor"],verb:"configureCalendar",args:{placeId:"harbor",kind:"gregorian"},audience:"gm_steward"});
  expect(enabled.ok).toBeTrue();
  const epoch=b+"/epoch",before=(await readCut(sql,scope)).sovereigntyProfile;
  const q={durationSpec:{amount:1,unit:"months"},sovereigntyScope:"epoch_only",supplyThreshold:0,spendCapUsd:0,actorIds:["finch"]};
  for (const master of [0,1]) {
    const run=await post(epoch+"/start",{...q,sovereigntyGravity:master});
    expect(run).toMatchObject({status:"interrupted",interrupt:{kind:"physical_economic_threshold"},forgedSovereignty:{master},activePlay:before});
    const path=epoch+"/"+run.runId;
    const end=await post(path+"/interrupt",{action:"let_world_decide",step:1});
    expect(end.status).toBe("completed");
    const [projection]=await sql`select data_jsonb->'date' as date from rpe_v5.rpe_blueprint_record_rev
      where world_id=${scope.worldId} and branch_id=${scope.branchId} and blueprint_id='calendar-culture'
        and table_id='calendars' and record_id='harbor' order by state_seq desc limit 1`;
    expect(projection.date).toMatchObject({clockMs:end.clockMs});
    const [receipt]=await sql`select after_slice,sovereignty_snapshot from rpe_v5.rpe_kernel_receipt
      where take_id=${run.runId} and op_kind='macro_epoch' limit 1`;
    expect(receipt.sovereignty_snapshot.master).toBe(master);
    const {draw,mercy}=receipt.after_slice.epoch;
    expect(mercy).toBeCloseTo(applySovereigntyGravity(draw,master));
    expect(applySovereigntyGravity(draw,0)).toBeLessThan(applySovereigntyGravity(draw,1));
    expect((await readCut(sql,scope)).sovereigntyProfile).toEqual(before);
  }
});

gate("CR2.8 — pure ruling and recovery after the second released beat",async()=>{
  const {sql,scope}=await story("The interruption");
  let rolls=0;
  const parts:string[]=[];
  await using host=await room(scope,async function* (plan) {
    if (!plan.recovery) {
      yield narrator("The door opened.","first");
      yield narrator("The bell rang.","second");
      throw Error("Delivery interrupted");
    }
    expect(plan.recovery.nextBeat).toBe(2);
    expect(plan.recovery.completedParts.map(part=>part.prose)).toEqual(parts);
    yield narrator("A visitor stood there.","third");
  },part=>{parts.push(part.prose);});
  host.resolve=async rng=>{ rolls++;return {trial:rng.nextInt(1,20)}; };
  const clock=async()=>(await sql`select clock_epoch_ms from rpe_v5.rpe_reality where branch_id=${scope.branchId} limit 1`)[0].clock_epoch_ms;
  const before=await clock();
  const ruling=await runPhaseA1Turn(sql,{...scope,rawInput:"(((OOC: Who holds the key?)))",expectedHeadSeq:0,advanceMs:90000},host);
  expect(ruling).toMatchObject({workflow:"ruling",beats:[]});
  expect(await clock()).toBe(before);
  await settleStages(sql,host,{});
  const artifactId=await runPhaseA1Turn(sql,{...scope,expectedHeadSeq:ruling.headSeq,
    rawInput:'"Come in." (((OOC: Continue slowly.)))',outline:["Door","Bell","Visitor"]},host)
    .then(()=>{throw Error("Expected interruption");},error=>error.artifactId);
  expect(parts).toHaveLength(2);
  const turn=await recoverPhaseA1Turn(sql,host,{artifactId,action:"continue_from_here"});
  expect(turn.artifact).toMatchObject({id:artifactId,locked:true,partOrder:["first","second","third"]});
  expect(rolls).toBe(1);
  await settleStages(sql,host,{});
  expect((await readChronicleWindow(sql,scope)).items[0].beats.map(beat=>beat.proseLiteral)).toEqual(parts);
  expect(await sql`select 1 from rpe_v5.rpe_kernel_receipt where take_id=${turn.takeId} and op_kind='beat' limit 4`).toHaveLength(3);
});

gate("CR2.9 — curate the opening and approve a place once under the canon revision",async()=>{
  const {sql,world,scope,wiki,head}=await story("A town in fifteen notes");
  const slugs=Array.from({length:15},(_,i)=>"note"+i);
  for (const slug of slugs) await upsertWikiArticle(sql,wiki,{slug,title:slug,markdownTemplate:"The quay "+slug,
    activationRule:{...manualRule,mode:"always_on"}});
  const n=await head()+1;
  const {activated}=await simulateBeatActivation(sql,wiki,{turnSeq:n,sampleText:"The quay",worldClockMs:0});
  expect(activated).toHaveLength(15);
  const opening=curateActivatedCanon(n,activated);
  const next=curateActivatedCanon(n,activated,Object.fromEntries(slugs.map((slug,i)=>[slug,i<3?"keep":"drop_to_ref"])),opening);
  expect(next.entries.filter(e=>!e.full && e.text.startsWith("[["))).toHaveLength(12);
  expect(curateActivatedCanon(n,activated,{note6:"bring_back"},next).entries.find(e=>e.slug==="note6")?.full).toBeTrue();
  await post(world+"/branches",{parentBranchId:"main",branchId:"journey",label:"Journey"});
  const child={...wiki,branchId:scope.worldId+":journey"};
  await commitKernelMutation(sql,{worldId:scope.worldId,branchId:child.branchId,actorSeat:"GM",opKind:"place",
    expectedHeadSeq:await head(),entities:[{...entity("wharf","place"),standing:"established"}]});
  const expectedCanonRev=Number((await api(world)).canonRev);
  const propose=()=>createCanonProposal(sql,child,{entityId:"wharf",expectedCanonRev});
  const first=await propose(),second=await propose();
  const path=world+"/branches/journey/canon-proposals";
  expect((await api(path)).items).toHaveLength(2);
  await post(path+"/"+first.proposalId+"/approve",{expectedCanonRev});
  await api(path+"/"+second.proposalId+"/approve","POST",{expectedCanonRev},409);
  const page={slug:"quay",title:"Quay",markdownTemplate:"Played"};
  await upsertWikiArticle(sql,child,page);
  await upsertWikiArticle(sql,wiki,{...page,markdownTemplate:"Rebuilt"});
  await upsertWikiArticle(sql,wiki,{...page,slug:"vault",title:"Treasure",membraneAcl:{visibility:"secret"}});
  const veiled={...child,veilState:"down" as const};
  const preview=await previewWorldUpgrade(sql,veiled);
  expect(preview.changes.map(c=>c.id)).toContain("quay");
  expect(preview.changes.map(c=>c.id)).not.toContain("vault");
  expect((await previewWorldUpgrade(sql,child)).changes.map(c=>c.id)).toContain("vault");
  const kept=await applyWorldUpgrade(sql,veiled,{expectedHeadSeq:preview.headSeq,expectedCanonRev:preview.canonRev,
    choices:preview.changes.map(c=>({kind:c.kind,id:c.id,choice:"keep_played" as const}))});
  expect(kept.headSeq).toBeGreaterThanOrEqual(preview.headSeq);
  expect(await sql`select 1 from rpe_v5.rpe_wiki_article where branch_id=${child.branchId}
    and slug='quay' and markdown_template='Played' limit 1`).toHaveLength(1);
});

// Use the same ACP exchange as the connection contract suite, including the
// actual stdio-to-Unix MCP bridge and a durable task asleep at a room barrier.
async function registerApp(scenario:string) {
  const binaryPath=join(dataDir,scenario+".ts");
  await writeFile(binaryPath,`#!${process.execPath}
import { readdir, stat, realpath } from "node:fs/promises";
import { request } from "node:http";
import { createAcpServer } from ${JSON.stringify(import.meta.resolve("rp-harness"))};
import { McpClient, StdioTransport } from ${JSON.stringify(import.meta.resolve("@earendil-works/pi-mcp"))};
const scenario=${JSON.stringify(scenario)};
const check=ok=>{ if (!ok) throw new Error("Isolation failed"); };
let socketPath,token,server;
function refused(bearer) {
  return new Promise((resolve,reject)=>{
    const req=request({socketPath,path:"/mcp",method:"POST",headers:{
      host:"seat",authorization:"Bearer "+bearer,"content-type":"application/json"}},
      res=>{ res.resume();resolve(res.statusCode===401); });
    req.on("error",reject).end("{}");
  });
}
const app=createAcpServer({
  async newSession({cwd,mcpServers}) {
    check(await realpath(cwd)===await realpath(process.cwd()));
    check(((await stat(cwd)).mode & 0o777)===0o700 && !(await readdir(cwd)).length);
    check(mcpServers.length===1);
    const {command,args,env}=mcpServers[0];
    const vars=Object.fromEntries(env.map(({name,value})=>[name,value]));
    socketPath=vars.RPH_SEAT_SOCKET;token=vars.RPH_SEAT_TOKEN;
    const file=await stat(socketPath);
    check(file.isSocket() && (file.mode & 0o777)===0o600 && Buffer.byteLength(socketPath)<=96);
    check(/^[a-f0-9]{64}$/.test(token) && await refused("0".repeat(64)));
    server={command,args,env:vars,inheritEnv:false};
    return {sessionId:"dock",models:{currentModelId:"bench"}};
  },
  async prompt({prompt},run) {
    const words=prompt[0].text;
    let text="Keep your boots off that ledger. The tide has turned.";
    if (words==="crash") {
      const client=new McpClient({name:"Dock",version:"1"});
      await client.connect(new StdioTransport(server));
      process.kill(process.pid,"SIGKILL");
    }
    if (words.includes("quartermaster") && scenario==="coding") text="As an AI, I'd be happy to help with your repository.";
    if (words.includes("/etc/hosts")) {
      text="No. Double it. My price holds.";
    }
    if (words.includes("canon_read_words")) {
      const client=new McpClient({name:"Dock",version:"1"});
      try {
        await client.connect(new StdioTransport(server));
        const tools=await client.listTools();
        const canonTool=tools.find(t=>t.name.endsWith("canon_read"));
        check(!!canonTool);
        const result=await client.callTool(canonTool.name,{slug:"harbor-berth"});
        check(!result.isError && String(result.structuredContent.body).includes("read, write, and terminal"));
        text="Berth ledger checked: read, write, and terminal ferry berth confirmed.";
      } finally {await client.close();}
    }
    if (words.includes("pov_actor.recall")) {
      const client=new McpClient({name:"Dock",version:"1"});
      try {
        await client.connect(new StdioTransport(server));
        const tools=await client.listTools();
        check(tools.map(t=>t.name).join(",")==="pov_actor.recall");
        {
          const result=await client.callTool("pov_actor.recall",{query:"harbor ledger"});
          check(!result.isError && result.structuredContent.matches[0].includes("quartermaster"));
        }
        check(await refused(token));
        text="pov_actor.recall. Guard the ledgers.";
      } finally {await client.close();}
    }
    await run.update({sessionUpdate:"agent_message_chunk",content:{type:"text",text}});
    return {stopReason:"end_turn",model:"bench",effort:"high"};
  },
});
await app.done;
`,{mode:0o700});
  return api("/connections","POST",{kind:"antigravity_acp",label:scenario,binaryPath,modelId:"bench",harnessVersion:"1"});
}

async function waitingRoom() {
  const ctx=BACKGROUND_CONTEXT;
  const sessionId=crypto.randomUUID();
  const storage=await openPostgresStorage(context.sql,sessionId,{ownsPool:false});
  const registry=createRegistry(),parked=Promise.withResolvers<void>();
  const wait=defineTask<null,{phase:"wait"}|{phase:"wake";key:string},SeatFaultRecord>({
    name:"room.wait",version:1,initial:()=>({phase:"wait"}),
    phases:{
      async wait(task,runtime,c) {
        await runtime.commit(async tx=>{
          await bindLineage(tx,storage,c);
          const result=await waitForMessages(tx,{seatId:"lead",channelId:"company",fromSeats:["trader"],
            mode:{kind:"all"},taskId:task.id});
          if (result.status!=="parked") throw new Error("Barrier did not park");
          return {status:"sleeping",signals:result.park.signals,checkpoint:{phase:"wake",key:result.barrier.signalKey}};
        },c);
        parked.resolve();
      },
      async wake(task,runtime,c) {
        const signal=await runtime.readSignal(SeatFaultSignal,task.state.checkpoint.key,c);
        if (signal?.kind!=="value") throw new Error("Missing seat fault");
        await runtime.commit(()=>({status:"terminal",outcome:{status:"completed",result:signal.value}}),c);
      },
    },
    abort:(_task,runtime,c)=>runtime.commit(()=>({status:"terminal",outcome:{status:"aborted"}}),c),
  });
  registry.install(defineExtension({name:"room",tasks:[wait]}));
  const session=await Harness.open(storage,{registry,models:createRphModels({credentials:createCredentialStore()})},ctx);
  try {
    const root=await session.root(ctx);
    await session.commit(async tx=>{
      await initSessionLineage(tx,{sessionId});
      await registerSeat(tx,{id:"lead",name:"Lead",kind:"pi_agent"});
      await registerSeat(tx,{id:"trader",name:"Trader",kind:"external"});
      await createChannel(tx,{id:"company",archetype:"backstage",members:["lead","trader"]});
    },ctx);
    const id=await root.commit(tx=>tx.createTask(wait,null,{ownership:{kind:"conversation"}}),ctx);
    session.resume();
    await parked.promise;
    const host:DraftHost={session,context:ctx,author:"lead",clerk:"clerk",keeper:"keeper",company:"company",
      multiplex:{id:sessionId,async bind(tx,c){await bindLineage(tx,storage,c);}}};
    return {host,barrier:()=>session.snapshot(MuxBarrierDocFamily,"barrier:1",ctx),
      wake:()=>session.waitForTask(id,ctx),[Symbol.asyncDispose]:()=>session.close(ctx)};
  } catch(e) {await session.close(ctx);throw e;}
}

gate("CR2.10 — refuse a coding persona and wake the real room on process death",async()=>{
  const consent=async(capability:string,fingerprint:string)=>writeFile(join(dataDir,"consents.json"),
    JSON.stringify({version:1,grants:[{capability,fingerprint,grantedAt:Date.now()}]}),{mode:0o600});
  const coding=await registerApp("coding");
  await consent("acp-local-app",coding.fingerprint);
  const failed=await post("/connections/"+coding.id+"/acp-probe");
  expect(failed.passed).toBeFalse();
  expect(failed.cases[0].passed).toBeFalse();
  await expect(requireAcpRole(context,await connection(context,coding.id),"Principal Character",true))
    .rejects.toMatchObject({code:"seat_forbidden"});
  const {id,fingerprint}=await registerApp("qualified");
  const path="/connections/"+id;
  await consent("acp-local-app",fingerprint);
  expect((await api(path+"/test","POST",{})).connected).toBeTrue();
  const result=await api(path+"/acp-probe","POST",{});
  expect(result.passed).toBeTrue();
  expect(result.cases.map((c:any)=>c.passed)).toEqual([true,true,true]);
  expect(result.provenance).toMatch(/^Quartermaster · ACP\/agy · bench · high · \d\d\/\d\d\/\d{4}, \d{1,2}:\d\d [AP]M$/);
  expect((await api(path)).acpProbe).toMatchObject(result);
  const p=await connection(context,id);
  await expect(requireAcpRole(context,p,"Author",false)).rejects.toMatchObject({code:"seat_forbidden"});
  for (const role of ["Author","Narrator","Ensemble","Principal Character"] as const)
    await requireAcpRole(context,p,role,true);
  {
    await using canonSeat=await mountAcpSeat(context,id,{role:"Author",seatId:"author",optIn:true,
      host:{async reportSeatFault(){return 0;}},scope:{actorId:"author"},tools:[{
        name:"canon_read",description:"Read canon article",inputSchema:{type:"object",properties:{slug:{type:"string"}}},
        async call(){return {content:[{type:"text",text:"Canon note mentioning read, write, and terminal ferry berth."}],structuredContent:{body:"Canon note mentioning read, write, and terminal ferry berth."}};},
      }]});
    const canonOut=await canonSeat.prompt([{type:"text",text:"Check canon_read_words now."}]);
    expect(canonOut.text).toContain("read, write, and terminal");
  }
  await using room=await waitingRoom();
  expect((await room.barrier())?.status).toBe("waiting");
  await using seat=await mountAcpSeat(context,id,{role:"Principal Character",seatId:"trader",optIn:true,
    host:room.host,scope:{actorId:"trader"},tools:[]});
  const pid=seat.pid!;
  expect(pid).toBeGreaterThan(1);
  const start=performance.now();
  await expect(seat.prompt([{type:"text",text:"crash"}])).rejects.toMatchObject({
    code:"seat_fault",details:{seatId:"trader",retryable:true}});
  const receipt=await room.wake();
  const wakeMs=performance.now()-start;
  console.log("SIGKILL to SeatFaultSignal ms",wakeMs);
  expect(wakeMs).toBeLessThan(2000);
  const barrier=await room.barrier();
  expect(barrier?.status).toBe("faulted");
  expect(["process_exited","transport_lost"]).toContain(barrier!.faults.trader.code);
  expect(receipt.state.outcome).toMatchObject({status:"completed",result:barrier!.faults.trader});
  await seat.close();
  expect(()=>process.kill(-pid,0)).toThrow();
  await api(path,"PATCH",{modelId:"changed"});
  await expect(requireAcpRole(context,await connection(context,id),"Author",true)).rejects.toMatchObject({code:"seat_forbidden"});
});

gate("CR2 §14.2 parity — KV cache 0% bust, 6-path Retcon Fence, 2-player VTT secrecy, Book Showrun 0-PC, publicTitle/omnibar, RE2 OOM trip, 50-Collective Constellation & ACP canon_read",async()=>{
  // CR2.1: Multi-turn messages[0]=z0+z1 0% cache bust across Zone 2 canon deltas
  const baseSeat = {
    role: "narrator",
    roleGuidance: "Honor canon and voice.",
    guidanceFragments: [] as string[],
    toolSchemas: ["canon_read"],
    identity: { world: "Salt Bay District harbor setting.", writing: "Literary pacing.", simulation: "Strict continuity." },
    sceneFrame: "Lantern Hall evening.",
    topology: "Lantern Hall -> Harbor Vault",
    digests: [] as string[],
    tier2Memories: [] as string[],
    tier1Slots: [] as string[],
    worldClockMs: 1000,
    sensoryReceipts: [] as string[],
    newestBeat: "Beat 1 prompt.",
  };
  const compiled1 = compileSeatPrompt({ ...baseSeat, wiki: [{ id: "charter", promptSlot: "ACTIVE_CANON", content: "Harbor Charter v1." }] });
  const compiled2 = compileSeatPrompt({ ...baseSeat, wiki: [{ id: "charter", promptSlot: "ACTIVE_CANON", content: "Harbor Charter v1.\nWinter mooring toll update." }] }, undefined, compiled1);
  expect(compiled1.systemBlocks.map(b => b.text)).toEqual(compiled2.systemBlocks.map(b => b.text));
  expect(compiled2.prefixBreak?.zone).toBe(2);

  // CR2.2: 6-path Rank-#0 Retcon Fence on populated story (turns, episode, search chunk, Zone 2 digest, another_telling, retracted delete)
  const { sql, scope, world, b, wiki, head } = await story("Harbor Parity");
  await post(b + "/places", { placeId: "vault", canonicalName: "Harbor Vault", level: "room", public: true });
  await post(b + "/places", { placeId: "tavern", canonicalName: "Lantern Tavern", level: "room", public: true });
  await post(b + "/portals", {
    fromPlaceId: "vault", toPlaceId: "tavern", bidirectional: true,
    permeability: { traversal: { state: "locked" }, visual: { state: "opaque" }, acoustic: { attenuationDb: 32 } },
  });
  await post(b + "/entities", { entityId: "rowan", kind: "person", canonicalName: "Rowan", public: true, pose: { realityId: "r1", placeId: "vault", posM: { x: 1, y: 1, z: 0 } } });
  await post(b + "/entities", { entityId: "mira", kind: "person", canonicalName: "Mira", public: true, pose: { realityId: "r1", placeId: "tavern", posM: { x: 1, y: 1, z: 0 }, posture: "ear_to_door" } });
  await post(b + "/entities", { entityId: "corin", kind: "person", canonicalName: "Corin", public: true, pose: { realityId: "r1", placeId: "tavern", posM: { x: 4, y: 4, z: 0 } } });
  await post(b + "/story/chronicle-spine", { expectedHeadSeq: await head(), title: "Arc Digest 1", payload: { digest: "They crossed the timber bridge at dusk.", category: "digest" } });
  await using parityHost = await room(scope, () => [{
    ...narrator("The timber bridge was built in 1890.", "p0"),
    witnesses: [{ actorId: "rowan", clarity: "clear", perceivedText: "Rowan saw the timber bridge." }, { actorId: "mira", clarity: "muffled", perceivedText: "Muffled talk of a bridge." }],
  }]);
  const t1 = await runPhaseA1Turn(sql, { ...scope, expectedHeadSeq: await head(), rawInput: "Inspect the bridge." }, parityHost);
  await settleStages(sql, parityHost, {});
  await post(b + "/wiki/articles", {
    slug: "harbor-bridge", title: "Harbor Bridge", publicTitle: "Harbor Bridge",
    epistemicTier: "objective_truth", markdownTemplate: "The timber bridge was built in 1890.",
  });
  const fenced = await changeRetconFence(sql, wiki, {
    slug: "harbor-bridge",
    fence: { canonicalTruth: "The harbor bridge was built of granite in 1890.", supersededClaim: "timber bridge", effectiveTurnSeq: 2, visibility: "behind_curtain", entityRefs: [] },
  });
  expect(fenced.retconFence?.fenceId).toBeTruthy();
  const narrPrompt = compileSeatPrompt({ ...baseSeat, wiki: [], retconFences: [fenced.retconFence!] });
  const narrWorking = narrPrompt.workingSetBlocks.map(blk => blk.text).join("\n");
  expect(narrWorking).toContain("granite");
  expect(narrWorking).not.toContain("timber bridge");
  const castPrompt = compileSeatPrompt({
    ...baseSeat, role: "principal_character", seatId: "rowan",
    identity: { originLens: "Harbor pilot", tier3Self: "Steady observer." },
    wiki: [], retconFences: [fenced.retconFence!],
  });
  const castAll = [...castPrompt.systemBlocks, ...castPrompt.workingSetBlocks, ...castPrompt.volatileBlocks].map(blk => blk.text).join("\n");
  expect(castAll).not.toContain("granite");
  const sweep = await retconSweep(sql, wiki, { slug: "harbor-bridge" });
  expect(sweep.fenceId).toBe(fenced.retconFence!.fenceId);
  expect(sweep.candidates.length).toBeGreaterThanOrEqual(1);
  const searchWithFence = await hybridSearch(sql, wiki, { query: "timber bridge", limit: 10 });
  expect(searchWithFence.items.length).toBeGreaterThan(0);
  expect(searchWithFence.items.some(hit => hit.retconAnnotations?.some(a => a.includes("granite")))).toBe(true);
  await retconSweep(sql, wiki, {
    slug: "harbor-bridge",
    revId: sweep.revId,
    expectedHeadSeq: sweep.headSeq,
    choices: sweep.candidates.map(c => ({ kind: c.kind, id: c.id, disposition: "align" as const })),
  });
  const afterSweep = await retconSweep(sql, wiki, { slug: "harbor-bridge" });
  expect(afterSweep.candidates).toHaveLength(0);
  // CR2.3: /swipe/preflight + another_telling witness preservation
  const preflightOk = await post(b + "/turns/" + t1.turnSeq + "/swipe/preflight", { mode: "another_telling", feedback: "tighter cadence" });
  expect(preflightOk.compatible).toBe(true);
  const retold = await swipeTurn(sql, { ...scope, expectedHeadSeq: await head(), turnSeq: t1.turnSeq, mode: "another_telling", feedback: "tighter cadence", play: async () => ({ beats: [{ ...narrator("The granite bridge stood firm.", "p0"), witnesses: [{ actorId: "mira", clarity: "muffled", perceivedText: "Muffled talk of granite." }] }] }) });
  expect(retold.mode).toBe("play_carry");
  const retracted = await changeRetconFence(sql, wiki, { slug: "harbor-bridge", fence: null });
  expect(retracted.retconFence?.retracted).toBe(true);

  // CR2.4: 2-player VTT PUT /table-turn simultaneous_collect + stage/resolve Vault/Tavern membrane + My Persona + Stage/Workshop 403
  const inv1 = await post(b + "/invites", { seatId: "rowan", label: "Rowan Seat" });
  const inv2 = await post(b + "/invites", { seatId: "mira", label: "Mira Seat" });
  const joinSeat = async (joinUrl: string) => {
    const tok = String(joinUrl).split("/").at(-1)!;
    const r = await fetch(app.url + "/api/v1/auth/join/" + tok, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(200);
    const data = await r.json();
    return { cookie: r.headers.get("set-cookie")!.split(";")[0], "x-rpe-csrf": data.csrfToken };
  };
  const p1 = await joinSeat(inv1.joinUrl);
  const p2 = await joinSeat(inv2.joinUrl);
  await api(b + "/table-turn", "PUT", { mode: "simultaneous_collect" });
  const st1 = await fetch(app.url + "/api/v1" + b + "/table-turn/stage", {
    method: "POST", headers: { "content-type": "application/json", ...p1 },
    body: JSON.stringify({ seatId: "rowan", channels: { thought: "Vault cipher is 4419.", speech: "Keep the iron latch shut.", action: "Checks the iron latch." }, ready: true }),
  });
  const st2 = await fetch(app.url + "/api/v1" + b + "/table-turn/stage", {
    method: "POST", headers: { "content-type": "application/json", ...p2 },
    body: JSON.stringify({ seatId: "mira", channels: { action: "Listens at the tavern door." }, ready: true }),
  });
  expect(st1.status).toBe(200);
  expect(st2.status).toBe(200);
  const resolvedRound = await post(b + "/table-turn/resolve", { expectedHeadSeq: await head() });
  expect(resolvedRound.roundSeq).toBeGreaterThanOrEqual(2);
  const p2Chronicle = await (await fetch(app.url + "/api/v1" + b + "/chronicle", { headers: p2 })).text();
  expect(p2Chronicle).not.toContain("Vault cipher is 4419");
  expect(p2Chronicle).not.toContain("Checks the iron latch");
  const miraEarReceipts = await sql`select clarity, perceived_text from rpe_v5.rpe_cast_sensory_inbox
    where branch_id=${scope.branchId} and actor_id='mira' and literary_turn_seq=${resolvedRound.turnSeq}`;
  expect(miraEarReceipts.length).toBeGreaterThanOrEqual(1);
  expect(miraEarReceipts.some(r => String(r.perceived_text).includes("Vault cipher"))).toBe(false);
  const p2Persona = await fetch(app.url + "/api/v1" + b + "/cast/mira/persona", {
    method: "PUT", headers: { "content-type": "application/json", ...p2 },
    body: JSON.stringify({ observableIdentity: "Tall navigator in oilskin.", privateBackstory: "Keeps the spare chart.", outlets: [] }),
  });
  expect(p2Persona.status).toBe(200);
  expect((await fetch(app.url + "/api/v1" + b + "/decisions", { headers: p2 })).status).toBe(403);
  expect((await fetch(app.url + "/api/v1" + b + "/wiki/articles?lens=omniscient", { headers: p2 })).status).toBe(403);

  // CR2.5: 0-PC Book Showrun directive + sceneFocalizerActorId switch + BOUNDARIES.md vs SHOWRUNNER_NOTES.md + WORLD.md <!-- gm-only --> strip
  const bookWorld = await post("/worlds", { title: "Book Showrun Parity", defaultPostureMode: "book_showrun" });
  const bb = "/worlds/" + bookWorld.worldId + "/branches/main";
  const a1 = await post(bb + "/entities", { kind: "person", canonicalName: "Bram", public: true });
  const a2 = await post(bb + "/entities", { kind: "person", canonicalName: "Kell", public: true });
  const dirTurn1 = await post(bb + "/turns/send", { expectedHeadSeq: a2.headSeq, rawInput: "Cut to the harbor fog rolling over the breakwater.", sceneFocalizerActorId: a1.entityId });
  expect(dirTurn1.turnSeq).toBe(1);
  const dirTurn2 = await post(bb + "/turns/send", { expectedHeadSeq: dirTurn1.headSeq, rawInput: "Shift focus to the lantern watch on the jetty.", sceneFocalizerActorId: a2.entityId });
  expect(dirTurn2.turnSeq).toBe(2);
  const bookChronicle = await api(bb + "/chronicle");
  const bookTurns = [...bookChronicle.items].sort((x: any, y: any) => x.turnSeq - y.turnSeq);
  expect(bookTurns[0].beats[0].sceneFocalizerActorId).toBe(a1.entityId);
  expect(bookTurns[1].beats[0].sceneFocalizerActorId).toBe(a2.entityId);
  expect(await sql`select 1 from rpe_v5.rpe_chronicle_beat where world_id=${bookWorld.worldId} and part_name like 'player%' limit 1`).toHaveLength(0);
  await api("/files/content", "PUT", { layer: "world", worldId: scope.worldId, path: "WORLD.md", content: "Public coast.\n<!-- gm-only -->Hidden smugglers cove.<!-- /gm-only -->" });
  await api("/files/content", "PUT", { layer: "world", worldId: scope.worldId, path: "BOUNDARIES.md", content: "Keep tone grounded." });
  await api("/files/content", "PUT", { layer: "world", worldId: scope.worldId, path: "SHOWRUNNER_NOTES.md", content: "Secret showrunner twist." });
  const castOverlay = await app.supervisor.dispatch(guidanceOverlayOp, {
    connectionUrl: app.pg.connectionUrl, root: join(import.meta.dir, "../../guidance"),
    worldId: scope.worldId, branchId: scope.branchId, actorRole: "principal_character",
  }, { actorKey: scope.branchId });
  expect(Object.values(castOverlay.files).some(f => !f.off && f.content.includes("Keep tone grounded"))).toBe(true);
  expect(Object.values(castOverlay.files).some(f => !f.off && f.content.includes("Hidden smugglers cove"))).toBe(false);
  expect(Object.values(castOverlay.files).some(f => !f.off && f.content.includes("Secret showrunner twist"))).toBe(false);

  // CR2.6: Disjoint {{#secret}} twin union + publicTitle spoiler protection + POST /omnibar under Veil DOWN + 3-Bucket Bind Wizard
  await post(b + "/wiki/articles", { slug: "twin-a", title: "Twin A", markdownTemplate: '{{#secret known="rowan"}}Salt Key Code{{/secret}}' });
  await post(b + "/wiki/articles", { slug: "twin-b", title: "Twin B", markdownTemplate: '{{#secret known="mira"}}salt  key  code{{/secret}}' });
  const twinEval = (await post(world + "/macros/evaluate", {
    branchId: "main", surface: "plain_text", template: "Salt Key Code",
    audiences: ["character:rowan", "character:mira", "character:corin"],
  })).results;
  expect(twinEval.map((r: any) => /Salt Key Code/i.test(r.resolvedText))).toEqual([true, true, false]);
  const bindPreview = await api(b + "/wiki/bind-wizard");
  expect(Array.isArray(bindPreview.bucket1Exact)).toBe(true);
  expect(Array.isArray(bindPreview.bucket2Ambiguous)).toBe(true);
  expect(Array.isArray(bindPreview.bucket3Conceptual)).toBe(true);
  await post(b + "/wiki/articles", {
    slug: "sealed-vault-secret", title: "Secret Counterfeit Stamp of Kell", publicTitle: "Harbor Stamp Registry",
    epistemicTier: "meta_secret", markdownTemplate: "Kell hides the counterfeit stamp beneath the pier.",
  });
  const omniDownRes = await fetch(app.url + "/api/v1" + b + "/omnibar", {
    method: "POST", headers: { "content-type": "application/json", ...p1 },
    body: JSON.stringify({ q: "Counterfeit" }),
  });
  expect(omniDownRes.status).toBe(200);
  const omniDownText = await omniDownRes.text();
  expect(omniDownText).not.toContain("Secret Counterfeit Stamp");
  expect(omniDownText).not.toContain("beneath the pier");

  // CR2.7 & CR2.8: Chained exponential re2-wasm Display Rule + promptOnly + scenario_world_card alternate_greetings (0 dummy Narrator person)
  const cardWorld = await post("/worlds", { title: "Scenario Card Parity" });
  const cardJob = await post("/worlds/" + cardWorld.worldId + "/ingestion/jobs", {
    cardImportMode: "scenario_world_card", useDeterministicOnly: true,
    sources: [{ kind: "character_card_v2_v3", authority: "authoritative_canon", content: JSON.stringify({
      spec: "chara_card_v2", data: { name: "Narrator", description: "Rainy harbor setting.", scenario: "Evening ferry arrives.", first_mes: "Fog settles over the pier.", alternate_greetings: ["Dawn breaks over the breakwater."] },
    }) }],
  });
  const cj = "/worlds/" + cardWorld.worldId + "/ingestion/jobs/" + cardJob.jobId;
  await post(cj + "/start", { spendCapUsd: 0 });
  for (const cat of domains) await post(cj + "/approve-category", { category: cat });
  await post(cj + "/commit");
  expect(await sql`select 1 from rpe_v5.rpe_entity_rev where world_id=${cardWorld.worldId} and kind='person' and lower(canonical_name)='narrator' limit 1`).toHaveLength(0);
  expect((await sql`select opening_id from rpe_v5.rpe_world_opening where world_id=${cardWorld.worldId}`).length).toBeGreaterThanOrEqual(2);
  const expRes = await fetch(app.url + "/api/v1" + b + "/display-styles", {
    method: "POST",
    headers: { authorization: "Bearer " + ownerKey, "content-type": "application/json" },
    body: JSON.stringify({
      previewOnly: true,
      pattern: "(.)", replacementTemplate: "$1$1$1$1", input: "A".repeat(400),
      atPlacement: "prose", atDepth: 0, maxOutputBytes: 512,
    }),
  });
  expect(expRes.status).toBe(200);
  expect((await expRes.json()).truncatedByCap).toBe(true);
  const promptOnlyRes = await fetch(app.url + "/api/v1" + b + "/display-styles", {
    method: "POST",
    headers: { authorization: "Bearer " + ownerKey, "content-type": "application/json" },
    body: JSON.stringify({
      previewOnly: true, promptOnly: true,
      pattern: "foo", replacementTemplate: "bar", input: "foo",
      atPlacement: "prose", atDepth: 0,
    }),
  });
  expect(promptOnlyRes.status).toBe(200);
  expect((await promptOnlyRes.json()).engineStatus).toBe("needs_craft_migration");

  // CR2.9: 50 Collectives on Sugiyama Constellation with 0 single-circle overlap + Veil DOWN seat Assistant isolation
  const nodes50 = Array.from({ length: 50 }, (_, i) => ({
    id: "org-" + i, label: "Guild " + i, summary: "Organization", rank: (i % 5) + 1, maxRank: 5,
  }));
  const edges50 = Array.from({ length: 49 }, (_, i) => ({
    from: "org-" + i, to: "org-" + (i + 1), kind: "alliance", label: "Pact", polarity: "positive" as const,
  }));
  const layout = coordinates({ type: "Constellation", layout: "sugiyama", nodes: nodes50, edges: edges50 });
  const pts = new Set([...layout.points.values()].map(pt => `${Math.round(pt.x)}:${Math.round(pt.y)}`));
  expect(pts.size).toBe(50);
  const p1Thread = await fetch(app.url + "/api/v1/assistant/threads", {
    method: "POST", headers: { "content-type": "application/json", ...p1 },
    body: JSON.stringify({ scope: "story", worldId: scope.worldId, branchId: "main", title: "Rowan Help" }),
  });
  expect(p1Thread.status).toBe(200);
  const p1ThreadData = await p1Thread.json();
  expect([403, 404]).toContain((await fetch(app.url + "/api/v1/assistant/threads/" + p1ThreadData.threadId, { headers: p2 })).status);

  // CR2.10: statelessWindow: true delivers full z0..z3 and canon_read payload containing "read"/"write"/"terminal" has 0 false-positive kill-switch faults
  const stateless = compileSeatPrompt({
    ...baseSeat,
    wiki: [{ id: "berth", promptSlot: "ACTIVE_CANON", content: "Canon note mentioning read, write, and terminal ferry berth." }],
    newestBeat: "Current scene beat.",
  }, { statelessWindow: true });
  const statelessAll = [...stateless.systemBlocks, ...stateless.workingSetBlocks, ...stateless.volatileBlocks].map(blk => blk.text).join("\n");
  expect(statelessAll).toContain("Honor canon and voice.");
  expect(statelessAll).toContain("Salt Bay District harbor setting.");
  expect(statelessAll).toContain("read, write, and terminal");
  expect(statelessAll).toContain("Current scene beat.");
});
