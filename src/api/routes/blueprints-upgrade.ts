// API §§2, 7, 11.10. Keep authorization at the edge and all writes on the owning operation's plane.
import { arr, bool, compile, int, map, num, obj, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import { blueprintGranularitySchema,ruleBindingPolicySchema } from "../../kernel/types";
import { readMigrationReport, importLorebooksToWiki, crystallizeLegacyMinds } from "../../kernel";
import { readCut } from "../../kernel/cow/read";
import { ALL_FIRST_PARTY_BLUEPRINTS, FIRST_PARTY_BLUEPRINT_MAP, STARTER_WORLD_MANIFESTS,
  BlueprintAudienceSchema, BlueprintBundleSchema, BlueprintEventSchema, ViewSpecDocumentSchema,
  VIEW_SPEC_HOST_SLOTS, approvalPolicySchema, bindHostSlotViewSpecs, readBlueprintMounts, readBlueprintArchetypes,
  mountFirstPartyOp, configureBlueprintOp, validateBlueprintOp, blueprintSandboxOp, previewBlueprintEvolutionOp,
  commitBlueprintEvolutionOp, seedBlueprintFromFrictionOp, type BlueprintBundle, type BlueprintMount,
  type BlueprintConfig, type HostSlot } from "../../blueprints";
import { branch, denied, empty, head, id, invalid, label, missing, page, ref, revision, route, slice, world,
  type Context, type Route, conflict, ApiFault } from "../server/wire";
import { human, display, invoke, changes, pov } from "../server/blueprint";

const collection = branch+"/blueprints", bp = collection+"/:bpId";
const options = (c:Context)=>({signal:c.signal,actorKey:c.b});
async function request(c:Context,q:{expectedHeadSeq?:number;realityId?:string}) {
  const h=await head(c,q);
  if (q.expectedHeadSeq!=null && h.n!==q.expectedHeadSeq) conflict();
  return {...ref(c),connectionUrl:c.connectionUrl,realityId:h.r,expectedHeadSeq:h.n,actorSeat:c.viewer.seatId ?? "owner"};
}
function card(b:BlueprintBundle,m?:BlueprintMount,archetypes=b.archetypes) {
  const pausedHooks=m?.pausedHooks ?? [];
  const approvalPolicy=Object.fromEntries(b.verbs.map(v=>[v.name,m?.verbApprovalPolicies[v.name] ?? v.approvalPolicy]));
  return {blueprintId:b.id,semver:b.semver,title:b.title,summary:b.description,description:b.description,
    source:JSON.stringify(b),mounted:!!m?.bundle,enabled:m?.enabled ?? false,
    granularity:m?.granularity ?? b.defaultGranularity,ruleBindingPolicy:m?.ruleBindingPolicy ?? b.defaultRuleBindingPolicy,
    approvalPolicy,verbApprovalPolicies:approvalPolicy,pausedHooks,hookHealth:pausedHooks.length ? "paused" : "healthy",
    clauses:b.verbs.map(v=>v.description),viewSpecs:[...new Set(b.viewSpecs.map(p=>p.hostSlot))].map(hostSlot=>({
      hostSlot,nodes:b.viewSpecs.filter(p=>p.hostSlot===hostSlot).flatMap(p=>p.nodes),
    })),
    hooks:b.hooks.map(h=>({id:h.hookId,label:human(h.hookId),paused:pausedHooks.includes(h.hookId)})),
    verbs:b.verbs.map(v=>({verb:v.name,label:v.title,audience:v.audience,approvalPolicy:approvalPolicy[v.name]})),
    bestiary:archetypes.map(a=>({title:a.label,summary:human(a.entityKind),archetypeId:a.archetypeId,
      traits:Object.entries(a.defaultComponents).map(([key,value])=>({label:human(key),value:display(value)}))}))};
}
const config=obj({...revision,granularity:opt(blueprintGranularitySchema),ruleBindingPolicy:opt(ruleBindingPolicySchema),
  approvalPolicy:opt(map(approvalPolicySchema)),verbApprovalPolicies:opt(map(approvalPolicySchema)),
  enabled:opt(bool()),pausedHooks:opt(arr(id)),hook:opt(obj({hookOrVerb:id,paused:bool()}))});
const draft=obj({blueprintId:id,semver:label,source:str(),description:opt(str()),viewSpecs:arr(ViewSpecDocumentSchema)});
const forgeFields={...revision,branchId:opt(id),bundle:opt(BlueprintBundleSchema),draft:opt(draft),
  blueprintId:opt(id),semver:opt(label),source:opt(str()),description:opt(str()),viewSpecs:opt(arr(ViewSpecDocumentSchema))};
const evolution=obj({...forgeFields,oldVersion:opt(label),entityOverrides:opt(map(map(unknown()))),
  overrides:opt(arr(obj({entityId:id,field:id,value:unknown()})))});
const sandbox=obj({...forgeFields,entityIds:opt(arr(id)),clockAdvanceMs:opt(num({minimum:0})),
  invocations:opt(arr(obj({tick:int({minimum:1}),verb:id,args:map(unknown())}))),
  ticks:union([int({minimum:1,maximum:200}),arr(obj({clockAdvanceMs:opt(num({minimum:0})),events:opt(arr(BlueprintEventSchema)),
    verbs:opt(arr(obj({blueprintId:id,verb:id,args:unknown(),audience:BlueprintAudienceSchema,entityIds:opt(arr(id))})))}),{minItems:1,maxItems:200})])});
const valid=compile(BlueprintBundleSchema);
function unpack(q:Static<typeof evolution>,bpId?:string) {
  const d=q.draft ?? q;
  let b=q.bundle;
  if (!b && d.source) {
    try { b=JSON.parse(d.source); } catch { invalid("Check the rule source."); }
    if (!b || !valid.check(b) || b.id!==d.blueprintId || !d.semver) invalid();
    const prior=b.viewSpecs;
    b={...b,semver:d.semver,description:d.description || b.description,viewSpecs:d.viewSpecs?.flatMap(doc=>{
      const specs=prior.filter(p=>p.hostSlot===doc.hostSlot);
      if (!specs.length) return [{specId:doc.hostSlot.replaceAll(".","-"),title:b!.title,
        audiences:doc.hostSlot==="play.pov.folio" ? ["pov_actor" as const] : ["gm_steward" as const],...doc}];
      let offset=0;
      return specs.map((spec,i)=>{
        const start=offset;
        offset+=spec.nodes.length;
        return {...spec,nodes:doc.nodes.slice(start,i===specs.length-1 ? undefined : offset)};
      });
    }) ?? prior};
  }
  if (!b || bpId && b.id!==bpId) invalid();
  return b;
}
function forgeRoutes(base:string):Route[] {
  const action=base+"/:bpId";
  return [
    route("POST",base+"/validate","owner",obj(forgeFields),async(c,q)=>{
      const bundle=unpack(q);
      const peers=(await readBlueprintMounts(c.sql,ref(c))).flatMap(m=>m.bundle ? [m.bundle] : []);
      try {
        const result=await c.supervisor.dispatch(validateBlueprintOp,{bundle,peers},options(c));
        return {...result,compiled:true,errors:[]};
      } catch (error) {
        c.signal.throwIfAborted();
        if (!(error instanceof Error)) throw error;
        return {valid:false,compiled:false,errors:[error.message]};
      }
    },"blueprint"),
    route("POST",action+"/sandbox-run","owner",sandbox,async(c,q)=>{
      const blueprintId=c.params.bpId;
      const bundle=q.bundle || q.draft || q.source ? unpack(q,blueprintId) : undefined;
      const b=bundle ?? (await readBlueprintMounts(c.sql,{...ref(c),blueprintId}))[0]?.bundle ??
        FIRST_PARTY_BLUEPRINT_MAP.get(blueprintId) ?? missing();
      const ticks=typeof q.ticks==="number" ? Array.from({length:q.ticks},(_,i)=>({
        clockAdvanceMs:q.clockAdvanceMs,verbs:q.invocations?.filter(v=>v.tick===i+1).map(({verb,args})=>({
          verb,args,blueprintId,audience:b.verbs.find(v=>v.name===verb)?.audience ?? invalid(),
        })),
      })) : q.ticks;
      if (q.invocations?.some(v=>v.tick>ticks.length)) invalid();
      const result=await c.supervisor.dispatch(blueprintSandboxOp,{...await request(c,q),bundle,ticks,entityIds:q.entityIds},options(c));
      if (result.fault) throw new ApiFault("blueprint_budget_fault",result.fault.plainRemediation,{...result.fault});
      return {...result,seed:"0",outcomes:result.ticks.flatMap((t,i)=>t.outcomes.map(o=>({tick:i+1,summary:o.wordedPreview}))),
        beforeAfterDiff:result.ticks.flatMap(t=>t.entityDiffs.flatMap(changes))};
    },"blueprint"),
    ...["preview","commit"].map(mode=>route("POST",action+"/evolve-"+mode,"owner",evolution,async(c,q)=>{
      const bundle=unpack(q,c.params.bpId);
      const entityOverrides:Record<string,Record<string,unknown>>=Object.assign(Object.create(null),q.entityOverrides);
      for (const o of q.overrides ?? []) {
        let value=o.value;
        if (typeof value==="string" && /^[\[{]/.test(value)) {
          try { value=JSON.parse(value); } catch { invalid(); }
        }
        (entityOverrides[o.entityId] ??= Object.create(null))[o.field]=value;
      }
      if (mode==="commit" && q.expectedHeadSeq==null) invalid();
      const ask={...await request(c,q),bundle,entityOverrides};
      if (q.oldVersion && (await readBlueprintMounts(c.sql,{...ref(c),blueprintId:bundle.id}))[0]?.semver!==q.oldVersion) conflict();
      const result=mode==="commit" ? await c.supervisor.dispatch(commitBlueprintEvolutionOp,ask,options(c)) :
        await c.supervisor.dispatch(previewBlueprintEvolutionOp,ask,options(c));
      return {headSeq:result.expectedHeadSeq,...result,oldVersion:result.vOld,newVersion:result.vNew,realityId:ask.realityId,
        wordedSummary:bundle.title+" · "+result.vNew,changes:result.diffs.flatMap(d=>Object.keys(d.after)
          .filter(key=>JSON.stringify(d.after[key])!==JSON.stringify(d.before[key]))
          .map(field=>({entityId:d.entityId,label:human(field),field,before:display(d.before[field]),after:display(d.after[field])})))};
    },"blueprint")),
    route("POST",base+"/seed-from-friction","owner",obj({branchId:opt(id),frictionIds:arr(id,{minItems:1}),title:opt(label)}),async(c,q)=>{
      const bundle=await c.supervisor.dispatch(seedBlueprintFromFrictionOp,{...ref(c),connectionUrl:c.connectionUrl,
        frictionIds:q.frictionIds,title:q.title},options(c));
      const rule=card(bundle);
      return {rule,draft:rule,bundle};
    },"main"),
  ];
}

export const blueprints:Route[]=[
  route("GET","/worlds/starters","owner",empty,async()=>STARTER_WORLD_MANIFESTS.map(
    ({starterId,title,tagline,description,surfaceVoice,blueprintIds,openings})=>({starterId,title,tagline,description,surfaceVoice,blueprintIds,openings}))),
  route("GET",collection,"owner",obj(page),async(c,q)=>{
    const {at,r}=await head(c,q);
    const scope={...ref(c),asOfTurnSeq:at,realityId:r};
    const [mounted,archetypes]=await Promise.all([readBlueprintMounts(c.sql,scope),readBlueprintArchetypes(c.sql,scope)]);
    const catalog=new Map(ALL_FIRST_PARTY_BLUEPRINTS.map(b=>[b.id,b]));
    for (const m of mounted) if (m.bundle) catalog.set(m.blueprintId,m.bundle);
    const rank=(b:BlueprintBundle)=>(mounted.some(m=>m.blueprintId===b.id && m.bundle) ? "0":"1")+b.id;
    const cards=[...catalog.values()].filter(b=>rank(b)>(q.cursor ?? "")).sort((a,b)=>rank(a)<rank(b) ? -1 : 1).map(b=>{
      const m=mounted.find(m=>m.blueprintId===b.id);
      return card(b,m,m?.bundle ? archetypes.filter(a=>a.blueprintId===b.id) : b.archetypes);
    });
    return slice(cards,q.limit ?? 50,x=>(x.mounted ? "0":"1")+x.blueprintId,at,r);
  }),
  route("PATCH",bp+"/config","owner",config,async(c,q)=>{
    const blueprintId=c.params.bpId,ask=await request(c,q);
    const [m]=await readBlueprintMounts(c.sql,{...ref(c),blueprintId,asOfTurnSeq:ask.expectedHeadSeq});
    const bundle=m?.bundle ?? FIRST_PARTY_BLUEPRINT_MAP.get(blueprintId) ?? missing();
    const {hook,approvalPolicy,expectedHeadSeq,realityId,...fields}=q;
    const config:BlueprintConfig={...fields};
    if (approvalPolicy || fields.verbApprovalPolicies)
      config.verbApprovalPolicies={...m?.verbApprovalPolicies,...approvalPolicy,...fields.verbApprovalPolicies};
    if (hook) {
      if (!bundle.hooks.some(h=>h.hookId===hook.hookOrVerb)) invalid();
      const paused=new Set(config.pausedHooks ?? m?.pausedHooks);
      if (hook.paused) paused.add(hook.hookOrVerb);
      else paused.delete(hook.hookOrVerb);
      config.pausedHooks=[...paused];
    }
    const input={...ask,blueprintId,config};
    const result=m?.bundle ? await c.supervisor.dispatch(configureBlueprintOp,input,options(c))
      : await c.supervisor.dispatch(mountFirstPartyOp,input,options(c));
    const [next]=await readBlueprintMounts(c.sql,{...ref(c),blueprintId,asOfTurnSeq:result.headSeq});
    return {...card(bundle,next),...result};
  },"main"),
  route("GET",branch+"/viewspecs/:hostSlot","play",obj({...page,entityId:opt(id),blueprintId:opt(id)}),async(c,q)=>{
    const slot=c.params.hostSlot as HostSlot;
    if (!VIEW_SPEC_HOST_SLOTS.includes(slot)) missing();
    const down=c.viewer.principalKind==="seat_player" || c.viewer.veilPolicy!=="open";
    if (down && (!c.viewer.seatId || slot==="gm.desk.panel" || q.entityId && q.entityId!==c.viewer.seatId)) denied();
    const cut=await readCut(c.sql,{...ref(c),asOfTurnSeq:q.asOfTurnSeq,realityId:q.realityId});
    if (down && cut.realityId!==cut.activeRealityId) denied();
    const entityId=q.entityId ?? await pov(c,cut);
    const views=await bindHostSlotViewSpecs(c.sql,{...ref(c),entityId,blueprintId:q.blueprintId,hostSlot:slot,
      asOfTurnSeq:cut.seq,realityId:cut.realityId,viewerMembrane:{veilState:down ? "down" : "open",povEntityId:entityId,
        audiences:down ? ["pov_actor"] : ["pov_actor","gm_steward","author_horizon","workshop_architect"],
        visibleEntityIds:down && entityId ? [entityId] : undefined}});
    const cards=views.map(v=>({...v,viewSpec:{hostSlot:v.hostSlot,nodes:v.nodes}}));
    const key=(v:typeof cards[number])=>v.blueprintId+":"+v.specId;
    const offset=q.cursor ? cards.findIndex(v=>key(v)===q.cursor)+1 : 0;
    if (q.cursor && !offset) invalid();
    return slice(cards.slice(offset),q.limit ?? 50,key,cut.seq,cut.realityId);
  }),
  route("POST",bp+"/verbs/:verb/invoke","play",obj({...revision,args:map(unknown()),dryRun:opt(bool()),
    audience:opt(BlueprintAudienceSchema),approvalRequestId:opt(id)}),async(c,q)=>
    invoke(c,{...q,blueprintId:c.params.bpId,verb:c.params.verb},{approved:c.viewer.principalKind==="owner" &&
      c.viewer.veilPolicy==="open" && q.dryRun===false && q.expectedHeadSeq!=null}),"blueprint"),
  ...forgeRoutes(world+"/workshop/blueprints"),...forgeRoutes(branch+"/workshop/blueprints"),
  route("GET","/upgrade/report","owner",empty,async c=>{
    const report=await c.owner!.kernel.runAsync(readMigrationReport,{connectionUrl:c.connectionUrl},options(c));
    if (!report) return {status:"not_run",report:null};
    const [row]=await c.sql`select count(*)::int as pending from rpe_v5.rpe_kernel_receipt k where op_kind='v4.cast'
      and not exists (select 1 from rpe_v5.rpe_kernel_receipt d where d.world_id=k.world_id and d.branch_id=k.branch_id
      and d.op_kind='v4.crystallize' and d.target_entity_ids @> k.target_entity_ids)`;
    return {...report,...report.summary,financialAccounts:report.summary.economyAccounts,legacyMinds:row.pending,
      tables:report.tableDigests.map(t=>({...t,sha256:t.targetSha256,verified:t.sourceCount===t.targetCount && t.sourceSha256===t.targetSha256})),
      lorebooks:[]};
  }),
  route("POST","/upgrade/import-lorebooks","owner",obj({worldId:id,branchId:opt(id),...revision,lorebooks:opt(unknown()),
    worldBook:opt(unknown()),lorebookIds:opt(arr(label,{uniqueItems:true,minItems:1}))}),async(c,q)=>{
    if (!q.lorebooks && !q.worldBook) invalid("Choose a lorebook file.");
    if (q.lorebookIds) {
      const books=q.lorebooks;
      if (!Array.isArray(books) || books.length!==q.lorebookIds.length ||
        !q.lorebookIds.every(id=>books.some(b=>String(b?.id ?? b?.name)===id))) invalid("Check your book selection.");
    }
    const result=await c.supervisor.dispatch(importLorebooksToWiki,{...ref(c),connectionUrl:c.connectionUrl,
      expectedHeadSeq:q.expectedHeadSeq,lorebooks:q.lorebooks,worldBook:q.worldBook},options(c));
    const [row]=await c.sql`select coalesce(sum(jsonb_array_length(after_slice->'secrets')),0)::int n from rpe_v5.rpe_kernel_receipt
      where world_id=${c.w} and branch_id=${c.b} and turn_seq=${result.headSeq} and op_kind='wiki.article'`;
    return {...result,importedCollections:result.collections,convertedSecretBlocks:row.n};
  },"main"),
  route("POST","/upgrade/crystallize-minds","owner",obj({worldId:opt(id),branchId:opt(id),...revision}),async(c,q)=>{
    const branches=q.worldId ? [ref(c)] : await c.sql`select distinct world_id as "worldId",branch_id as "branchId"
      from rpe_v5.rpe_kernel_receipt where op_kind='v4.cast' order by 1,2 limit 201`;
    if (branches.length>200) invalid("Select a world to upgrade.");
    let upgradedCast=0;
    for (const b of branches) {
      const result=await c.supervisor.dispatch(crystallizeLegacyMinds,{worldId:b.worldId,branchId:b.branchId,
        connectionUrl:c.connectionUrl,expectedHeadSeq:q.expectedHeadSeq},options(c));
      upgradedCast+=result.processedActors;
    }
    return {upgradedCast,processedActors:upgradedCast};
  },"main"),
];
