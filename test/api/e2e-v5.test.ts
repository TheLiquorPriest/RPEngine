// Milestone A, API §§1, 3–6, 8. Exercise the default server, built Studio and PostgreSQL
// projections through authenticated HTTP, using a local embedding fixture for vector search.
import { testLimitMs } from "../../scripts/test/limits";
import { createTestServerDatabaseUrl } from "../helpers/pg-v5";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRpeV5Server } from "../../src/api";
import { secretDigest } from "../../src/macros/secrets/twins";
import { enqueueSensoryReceipt, listPendingSensoryReceipts } from "../../src/minds/membrane";
import { proposeTier3Growth } from "../../src/minds/growth";
import { activateBeatCanon } from "../../src/wiki/activation";
import { indexSearchChunk } from "../../src/wiki/search";

const dataDir = await mkdtemp(join(tmpdir(),"v5-e2e-"));
const ownerKey = crypto.randomUUID(), owner = { authorization:"Bearer "+ownerKey };
const down = { ...owner,"x-rpe-veil":"down" };
type Headers = Record<string,string>;
let server: Awaited<ReturnType<typeof createRpeV5Server>>;
beforeAll(async () => {
  server = await createRpeV5Server({ dataDir,ownerKey,port:0,databaseUrl: await createTestServerDatabaseUrl(),services:{
    async embedQuery(_context,query) {
      if (query === "sea") return { modelSlug:"chart",values:[1,0,0] };
    },
  } });
}, testLimitMs);
afterAll(async () => {
  try { await server?.close(); }
  finally { await rm(dataDir,{ recursive:true,force:true }); }
}, testLimitMs);

async function request(path: string, body?: unknown, headers: Headers = owner, status = 200, method = body ? "POST" : "GET") {
  const response = await fetch(server.url+"/api/v1"+path,{
    method, headers:{ ...headers,"content-type":"application/json" }, body:JSON.stringify(body),
  });
  const result = await response.json() as any;
  expect(response.status,method+" "+path+" "+(result.error?.code ?? "")).toBe(status);
  return result;
}
async function table() {
  const { worldId } = await request("/worlds",{ title:"Windward" });
  const world = "/worlds/"+worldId, branch = world+"/branches/main";
  const { token } = await request(branch+"/invites",{ seatId:"ivy",label:"Ivy" });
  const session = await fetch(server.url+"/api/v1/auth/join/"+token,{
    method:"POST",headers:{ "content-type":"application/json" },body:"{}",
  });
  expect(session.status).toBe(200);
  await session.arrayBuffer();
  const player = { cookie:session.headers.get("set-cookie")!.split(";")[0],"x-rpe-csrf":session.headers.get("x-rpe-csrf")! };
  return { worldId,world,branch,player,branchId:worldId+":main",realityId:"r1" };
}

test("default PG 17 startup serves the built Studio and both referenced bundles",async () => {
  expect((await request("/status")).storage.pgVersion).toMatch(/^17\./);
  const page = await fetch(server.url+"/ui/");
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain("<title>RPE Studio</title>");
  for (const ext of ["css","js"]) {
    const path = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].find(m => m[1].endsWith("."+ext))![1];
    const asset = await fetch(new URL(path,page.url));
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toContain(ext === "css" ? "css" : "javascript");
    expect((await asset.bytes()).length).toBeGreaterThan(0);
  }
});

test("authoring previews, marked articles, normalized twins, rewind, immutable prose and visible symbols",async () => {
  const { worldId,branchId,world,branch,player } = await table();
  const articles = branch+"/wiki/articles", macros = world+"/macros";
  const evaluate = (template:string) => request(macros+"/evaluate",{ template,branchId:"main",surface:"plain_text",
    audiences:["omniscient","spoiler_safe","character:ivy","character:ash"],cacheZone:1 });
  const draws = '{{roll("2d6")}} {{pick("red","blue")}} {{random("sun","moon")}}';
  const first = (await evaluate(draws)).results;
  expect(first).toEqual((await evaluate(draws)).results);
  expect(first[0].resolvedText).toMatch(/^([2-9]|1[0-2]) (red|blue) (sun|moon)$/);
  expect(first[0].diagnostics.map((d:any) => d.code)).toContain("WARN_MACRO_CACHE_ZONE_BREACH");
  const banned = (await evaluate('{{setvar("foo","value")}}')).results[0];
  expect(banned.diagnostics[0]).toMatchObject({ code:"ERR_MACRO_MUTATION_FORBIDDEN",color:"red" });
  await request(macros+"/evaluate",{ template:draws,branchId:"main",surface:"committed_prose",audiences:["omniscient"] },owner,422);
  for (const entityId of ["ash","ivy"]) await request(branch+"/entities",{ entityId,kind:"person",canonicalName:entityId });
  await request(articles,{ slug:"vault",title:"Vault",markdownTemplate:"Private" });
  const mark = '{{#secret known="ash" hidden_from="ivy"}}Bronze   Sundial{{/secret}}';
  const text = "# Dock\nAt {{world.title}} "+mark+"\n# Bell\nLater";
  const refOnly = { presencePolicy:"reference_only" as const,boundEntityIds:[],vectorSemanticEnabled:false,audienceLayers:["public_cast" as const] };
  const saved = await request(articles,{ slug:"coast",title:"Coast",markdownTemplate:text,nativeActivation:refOnly });
  const { sql } = server.pg;
  const hash = secretDigest("bronze sundial");
  expect([...await sql`select known_seat_ids,hidden_from_seat_ids from rpe_v5.rpe_secret_twin_hash
    where world_id=${worldId} and branch_id=${branchId} and norm_sha256=${hash}`])
    .toEqual([{ known_seat_ids:["ash"],hidden_from_seat_ids:["ivy"] }]);
  for (const template of [mark,"  BRONZE \n sundial! "]) {
    const results = (await evaluate(template)).results;
    expect(results.map((r:any) => r.resolvedText.toLowerCase().includes("bronze"))).toEqual([true,false,false,true]);
  }
  const inline = (await evaluate("Before bronze sundial after")).results;
  expect(inline[2].resolvedText).toBe("Before  after");
  expect(inline[3].resolvedText).toBe("Before bronze sundial after");
  const ownPreview = await request(macros+"/evaluate",{ branchId:"main",template:"{{self.name}}",audiences:["character:ivy"],
    surface:"plain_text" },player);
  expect(ownPreview.results[0].resolvedText).toBe("ivy");
  const reading = (await evaluate("[[Coast#Dock]]")).results;
  expect(reading[0].resolvedText).toBe("At Windward Bronze   Sundial");
  expect(reading[2].resolvedText.trim()).toBe("At Windward");
  expect(reading[3].sourceChips[0].sourceRef).toBe("wiki:coast");
  for (const markdownTemplate of ['{{#secret known="ash"}}open','{{#secret known=ash}}hidden{{/secret}}'])
    await request(articles+"/coast",{ markdownTemplate },owner,422,"PATCH");
  expect((await request(branch+"/chronicle")).headSeq).toBe(saved.headSeq);
  const symbols = macros+"/autocomplete?branchId=main&surface=plain_text&prefix=";
  const groups = (await request(symbols,undefined,player)).groups;
  expect(groups).toHaveLength(4);
  expect(groups[0].symbols).toContain("name(ivy)");
  expect(groups[0].symbols).not.toContain("name(ash)");
  expect(groups.some((g:any) => g.group === "Wiki Outlets")).toBeFalse();
  await request(articles,{ slug:"copy",title:"Copy",nativeActivation:refOnly,markdownTemplate:"Before bronze sundial after" });
  expect((await request(articles+"/copy",undefined,player)).markdown).toBe("Before  after");
  expect((await request(branch+"/search",{ query:"bronze" },player)).items).toHaveLength(0);
  await request(articles,{ slug:"closed",title:"Closed",nativeActivation:refOnly,
    markdownTemplate:'{{#secret known="ash"}}\n# Quiet\nLost landing\n# End\n{{/secret}}' });
  const section = (await evaluate("[[Closed#Quiet]]")).results;
  expect(section.map((r:any) => r.resolvedText)).toEqual(["Lost landing","","","Lost landing"]);
  const turn1 = await request(branch+"/turns/send",{ expectedHeadSeq:(await request(branch+"/chronicle")).headSeq,rawInput:"Tide rises." });
  await request(articles+"/coast",{ markdownTemplate:"New beach" },owner,200,"PATCH");
  const { compare } = await request(articles+"/coast?compareTurnSeq="+turn1.turnSeq);
  expect(compare.markdown).toContain("Bronze");
  expect(compare).toMatchObject({ slug:"coast",title:"Coast",asOfTurnSeq:turn1.turnSeq });
  expect((await evaluate("Bronze sundial")).results[2].resolvedText).toBe("Bronze sundial");
}, testLimitMs);

test("RRF, HNSW and absent embeddings, Wiki sections and beat simulation share all three lenses",async () => {
  const { worldId,branchId,realityId,branch,player } = await table();
  const articles = branch+"/wiki/articles", simulation = branch+"/wiki/simulate-activation", search = branch+"/search";
  const mark = '{{#secret known="ivy"}}peridot{{/secret}}';
  await request(articles,{ slug:"east",title:"East",markdownTemplate:"# Port\n{{world.title}} "+mark,
    nativeActivation:{ presencePolicy:"when_connected_to_scene",boundEntityIds:[],
      customKeywordRule:{ matchMode:"any",terms:["drift"],caseSensitive:false,wholeWord:true },
      vectorSemanticEnabled:false,audienceLayers:["public_cast"] } });
  await request(articles,{ slug:"ledger",title:"Ledger",markdownTemplate:"Hidden figure",
    nativeActivation:{ presencePolicy:"when_connected_to_scene",boundEntityIds:[],
      customKeywordRule:{ matchMode:"any",terms:["cipher"],caseSensitive:false,wholeWord:true },
      vectorSemanticEnabled:false,audienceLayers:["gm"] } });
  expect((await request(simulation,{ sampleText:"cipher" })).activated[0].slug).toBe("ledger");
  expect((await request(simulation,{ sampleText:"cipher" },down)).activated).toHaveLength(0);
  const saved = await request(articles,{ slug:"route",title:"Route",markdownTemplate:"[[East#Port]]",
    nativeActivation:{ presencePolicy:"when_connected_to_scene",boundEntityIds:["gate"],
      vectorSemanticEnabled:false,audienceLayers:["public_cast"] } });
  const scope = { worldId,branchId,realityId }, { sql } = server.pg;
  const queryEmbedding = { modelSlug:"chart",values:[1,0,0] };
  await indexSearchChunk(sql,{ ...scope,stateSeq:saved.headSeq,worldClockMs:0,layer:2,sourceKind:"beat",
    sourceId:"log",bodyText:"Sea log",membraneAcl:{ visibility:"public" },embedding:queryEmbedding });
  await request(search,{ query:"sea",queryEmbedding },owner,422);
  const first = await request(search,{ query:"East",limit:1 });
  expect(first.nextCursor).toBeString();
  const second = await request(search,{ query:"East",limit:1,cursor:first.nextCursor });
  expect(second.items[0].chunkId).not.toBe(first.items[0].chunkId);
  await request(search,{ query:"East",cursor:"bad" },owner,422);
  const dense = await request(search,{ query:"sea" });
  expect(dense.modalitiesUsed).toEqual(["lexical_trgm","semantic","coordinates","causal_graph"]);
  expect(dense.items[0].ranks.semantic).toBe(1);
  const lenses: Record<string,string>[] = [{ lens:"omniscient" },{ lens:"spoiler_safe" },{ lens:"character",characterSeatId:"ivy" }];
  for (const lens of lenses) {
    const sees = lens.lens !== "spoiler_safe";
    const hits = await request(search,{ ...lens,query:"peridot" });
    expect(hits.modalitiesUsed).toHaveLength(3);
    expect(hits.items.length > 0).toBe(sees);
    const east = await request(articles+"/east?"+new URLSearchParams(lens));
    expect(east.backlinks).toContainEqual({ slug:"route",title:"Route",sectionAnchor:"Port" });
    const article = await request(articles+"/route?"+new URLSearchParams(lens));
    expect(article.markdown).toContain("Windward");
    expect(article.markdown.includes("peridot")).toBe(sees);
    const headers = lens.lens === "omniscient" ? owner : lens.lens === "spoiler_safe" ? down :
      { ...owner,"x-rpe-step-into-seat":"ivy" };
    const beat = await request(simulation,{ sampleText:"drift",presentEntityIds:["gate"] },headers);
    expect(beat.activated.map((a:any) => a.trigger).sort()).toEqual(["graph_bound","keyword"]);
    expect(beat.zone2Tokens).toBeGreaterThan(0);
    expect(beat.delivery.entries.every((a:any) => a.full && a.text.includes("peridot") === sees)).toBeTrue();
  }
  for (const [path,body] of [[articles+"/east?lens=omniscient",undefined],
    [search,{ lens:"omniscient",query:"peridot" }],[simulation,{ lens:"omniscient",sampleText:"drift" }]] as const)
    expect((await request(path,body,player,403)).error.code).toBe("seat_forbidden");
  await request(simulation,{ sampleText:"drift",lens:"character" },owner,422);
  const persisted = await activateBeatCanon(sql,{ ...scope,principal:{ principalKind:"owner",authenticated:true,veilPolicy:"open",allowedPostures:["play"] } },
    { sampleText:"drift",turnSeq:saved.headSeq,worldClockMs:0,audience:"public_cast" });
  expect(persisted.activated[0]).toMatchObject({ slug:"east",trigger:"keyword" });
  expect((await request(simulation,{ sampleText:"" })).activated).toEqual([]);
  await request(branch+"/turns/send",{ expectedHeadSeq:saved.headSeq,rawInput:"Wait." });
  expect((await request(simulation,{ sampleText:"drift" })).activated[0]).toMatchObject({ slug:"east",trigger:"keyword" });
}, testLimitMs);

test("portal paths, five-channel turns and four-lens memories respect the authenticated seat",async () => {
  const { worldId,branchId,branch,player } = await table();
  for (const placeId of ["hall","gate","court"]) await request(branch+"/places",{ placeId,canonicalName:placeId });
  const entities = branch+"/entities", actor = branch+"/cast/ivy", send = branch+"/turns/send";
  for (const [entityId,placeId,x] of [["ash","hall",0],["ivy","hall",1],["elm","gate",1],["fir","court",1]] as const)
    await request(entities,{ kind:"person",entityId,canonicalName:entityId,public:true,speakerColor:entityId==="ash" ? "#369" : "#654",
      pose:{ realityId:"r1",placeId,posM:{ x,y:0,z:0 },facingDeg:entityId==="elm" ? 0 : 180 } });
  for (const [fromPlaceId,toPlaceId,attenuationDb] of [["hall","gate",30],["gate","court",12]] as const)
    await request(branch+"/portals",{ fromPlaceId,toPlaceId,permeability:{ traversal:{ state:"open" },visual:{ state:"clear" },
      acoustic:{ attenuationDb } } });
  const envelope = branch+"/places/hall/sensory-envelope?";
  const zones = (await request(envelope+"focusActorId=ash")).zones;
  expect(zones.map((z:any) => [z.actorId,z.clarity,z.effectiveDb,z.sightlineCone.visible])).toEqual([
    ["ivy","clear",62,true],["elm","out_of_earshot",22,true],["fir","out_of_earshot",2,true],
  ]);
  const seq = (await request(branch+"/chronicle")).headSeq;
  const ruling = await request(send,{ expectedHeadSeq:seq,rawInput:"(((OOC)))" });
  expect(ruling).toMatchObject({ clockAdvanceMs:0,beats:[],workflowKind:"ruling" });
  const rawInput = '**"Echo" lantern** [farther] <thinking>discard</thinking><font color="#369">“Echo”</font> (((OOC: quiet)))';
  const turn = await request(send,{ expectedHeadSeq:ruling.headSeq,rawInput },{ ...owner,"x-rpe-step-into-seat":"ash" });
  expect(turn.beats[0]).toMatchObject({ proseLiteral:"Echo",speakerSpans:[{ start:0,end:4,speakerEntityId:"ash",speakerColor:"#369" }] });
  const history = await request(branch+"/chronicle",undefined,player);
  expect(JSON.stringify(history)).not.toMatch(/lantern|farther|discard|font|quiet/);
  expect(history.items[0].beats[0].speakerSpans).toEqual(turn.beats[0].speakerSpans);
  const heard = (await request(branch+"/search",{ query:"Echo",speakerIds:["ash"] },player)).items[0];
  expect(heard.ranks.causal_graph).toBe(1);
  expect(heard.receiptIds).toEqual([turn.receiptId]);
  expect(heard.witnessIds).toEqual(["ivy"]);
  expect(heard.receiptDiffs).toBeUndefined();
  expect((await request(envelope+"focusTurnSeq="+turn.turnSeq+"&focusBeatIndex=0")).zones).toEqual(zones);
  expect((await request(actor+"/encode-now",{})).encoded).toBe(0);
  const proposal = await proposeTier3Growth(server.pg.sql,{ worldId,branchId,actorId:"ivy",callerRole:"Keeper",
    field:"conviction",turnSeq:turn.headSeq,proposedText:"Listen",justification:"Echo",supportingMemoryIds:[] });
  const open = await request(actor+"/mind?blindScope=all_tracked");
  expect(open.rightNow.pendingGrowthProposals[0].proposalId).toBe(proposal.proposalId);
  expect(open.whatTheyKnow.blindTo).toBeArray();
  const own = await request(actor+"/mind",undefined,player);
  expect(own.whatTheyKnow.blindTo).toBeUndefined();
  expect(own.rightNow.pendingGrowthProposals).toBeUndefined();
  expect(own.whatTheyKnow.facts.some((f:any) => f.text === "Echo")).toBeTrue();
  expect(own.whatTheyRemember.items.find((m:any) => m.subjectiveText === "Echo")?.provenance.epistemicChain.mode).toBe("firsthand");
  expect(own.inTheWorld.locationBreadcrumb[0].entityId).toBe("hall");
  await request(actor+"/growth/"+proposal.proposalId,{ decision:"accept" });
  await request(actor+"/growth/"+proposal.proposalId,{ decision:"accept" },owner,404);
  expect((await request(actor+"/mind")).rightNow.tier3.coreConvictions).toEqual(["Listen"]);
  const veiled = await request(actor+"/mind",undefined,down);
  expect(veiled).toMatchObject({ actorId:"ivy",inTheWorld:{ realityId:"r1" } });
  expect(veiled.rightNow).toBeUndefined();
  expect(veiled.whatTheyKnow).toBeUndefined();
  expect(veiled.whatTheyRemember).toBeUndefined();
  expect(JSON.stringify(veiled)).not.toMatch(/Listen|Echo/);
  expect((await request(branch+"/cast/ash/mind",undefined,player,403)).error.code).toBe("seat_forbidden");
  const aside = await request(send,{ expectedHeadSeq:(await request(branch+"/chronicle")).headSeq,
    rawInput:'**ash**\n"North"' },player);
  expect(aside.beats[0].speakerSpans[0].speakerEntityId).toBe("ivy");
  await request(actor+"/desk/notes",{ contentMd:"Keep watch." },player,200,"PUT");
  expect((await request(actor+"/desk",undefined,player)).items[0].docPath).toBe("notes");
  expect((await request(actor+"/desk/notes",undefined,player)).contentMd).toBe("Keep watch.");
  expect((await request(branch+"/cast/ash/desk/notes",undefined,player,403)).error.code).toBe("membrane_forbidden");
  await request(actor+"/desk/notes",{},player,200,"DELETE");
  await request(actor+"/desk/notes",undefined,player,404);
}, testLimitMs);

test("selective B2, forked minds, swipe and continuation survive independent branch edits",async ()=>{
  const { world,branch,branchId,worldId,player,realityId }=await table();
  await request(branch+"/places",{ placeId:"cove",canonicalName:"Cove" });
  for (const entityId of ["ivy","ash"]) await request(branch+"/entities",{ entityId,kind:"person",
    canonicalName:entityId,pose:{ placeId:"cove",realityId } });
  const desk="/cast/ash/desk/log",mind="/cast/ash/mind",turn=branch+"/turns/1";
  const initial=await request(branch+desk,{ contentMd:"Before" },owner,200,"PUT");
  const {sql}=server.pg,key={ worldId,branchId,actorId:"ash",realityId };
  const earlier=await enqueueSensoryReceipt(sql,{ ...key,turnSeq:0,beatIndex:0,clarity:"clear",perceivedText:"Earlier" });
  const headBeforeSend=(await request(branch+"/chronicle")).headSeq;
  const answer=await request(branch+"/turns/send",{ expectedHeadSeq:headBeforeSend,channels:{ speech:"Hail the ferry" } },player);
  expect(answer).toMatchObject({ turnSeq:1,settlement:"settled",phaseB1Status:"settled",phaseB2Status:"settled" });
  expect((await listPendingSensoryReceipts(sql,key)).map(r=>r.sensoryId)).toEqual([earlier.sensoryId]);
  expect((await request(branch+mind)).whatTheyRemember.items.some((m:any)=>m.subjectiveText.includes("Hail the ferry"))).toBeTrue();
  const fork=await request(world+"/branches",{ parentBranchId:"main",label:"A different night" });
  const child=world+"/branches/"+fork.branchId;
  await request(branch+desk,{ contentMd:"After" },owner,200,"PUT");
  expect((await request(child+desk)).contentMd).toBe("Before");
  expect((await request(child+mind)).whatTheyRemember.items.some((m:any)=>m.subjectiveText.includes("Hail the ferry"))).toBeTrue();
  await request(branch+"/entities/ivy",{ canonicalName:"Ivy" },owner,200,"PATCH");
  const article=await request(branch+"/wiki/articles",{ slug:"boat",title:"Boat",markdownTemplate:"Outer bank" });
  const swipe=await request(turn+"/swipe",{ mode:"another_telling",expectedHeadSeq:article.headSeq });
  expect(swipe.takeId).not.toBe(answer.takeId);
  const continuation=await request(turn+"/continue",{ expectedHeadSeq:(await request(branch+"/chronicle")).headSeq });
  expect(continuation.settlement).toBe("settled");
  expect((await request(branch+"/chronicle")).items[0].turnSeq).toBe(1);
  expect((await request(branch+desk)).contentMd).toBe("After");
},45000);

test("deleting the latest turn rolls back its mind and later private desk revisions",async ()=>{
  const { branch,player,realityId }=await table();
  await request(branch+"/places",{ placeId:"jetty",canonicalName:"Jetty" });
  for (const entityId of ["ivy","ash"]) await request(branch+"/entities",{ entityId,kind:"person",
    canonicalName:entityId,pose:{ placeId:"jetty",realityId } });
  const desk=branch+"/cast/ash/desk/log",mind=branch+"/cast/ash/mind";
  const before=await request(desk,{ contentMd:"First" },owner,200,"PUT");
  await request(branch+"/turns/send",{ channels:{ speech:"Wait" },expectedHeadSeq:before.headSeq },player);
  expect((await request(mind)).whatTheyRemember.items.length).toBe(2);
  const after=await request(desk,{ contentMd:"Second" },owner,200,"PUT");
  const drop=await request(branch+"/turns/1",{ expectedHeadSeq:after.headSeq },owner,200,"DELETE");
  expect(drop.headSeq).toBe(before.headSeq);
  expect((await request(desk)).contentMd).toBe("First");
  expect((await request(mind)).whatTheyRemember.items).toHaveLength(0);
}, testLimitMs);
