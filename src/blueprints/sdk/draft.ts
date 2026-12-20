// CORE §§7.1, 9.1, API ch. 7 and UX §§4, 7.5. Translate offline edits into
// typed declarations. Compile both local and Architect proposals in the guest arena.
import { arr, bool, int, num, obj, opt } from "@earendil-works/pi-schema";
import { defineAsyncOp } from "../../supervisor";
import { validateBlueprintBundle } from "../forge/validate";
import type { BlueprintExecutor } from "./runtime";
import { BlueprintBundleSchema, defineBlueprint, text, type BlueprintBundle, type BlueprintComponentSpec, type BlueprintHookSpec,
  type BlueprintVerbSpec, type BlueprintViewSpecTemplate } from "./schema";

function nextVersion(version:string) {
  const [,major,minor,patch]=/^(\d+)\.(\d+)\.(\d+)/.exec(version)!;
  return [major,minor,BigInt(patch)+1n].join(".");
}

const readable=(id:string)=>id.replace(/([a-z0-9])([A-Z])/g,"$1 $2").replace(/[_-]+/g," ").replace(/^./,c=>c.toUpperCase());
const token=(s:string)=>s.replace(/[^A-Za-z0-9]/g,"").toLowerCase();
function identifier(input:string) {
  const words=input.match(/[a-zA-Z][a-zA-Z0-9_-]*/g);
  if (!words?.length) throw new TypeError("Invalid rule name");
  const name=words.length===1 ? words[0] : words.map((w,i)=>i ? w[0].toUpperCase()+w.slice(1) : w.toLowerCase()).join("");
  if (Object.hasOwn(Object.prototype,name) || name==="prototype") throw new TypeError("Invalid rule name");
  return name;
}

// Accept names on either side of a noun, including quoted multiword labels.
function nameOf(line:string,noun:RegExp,fallback?:string) {
  const [,quoted]=/["“'’\x60]([^"”'’\x60]+)["”'’\x60]/.exec(line) ?? [];
  const [left,right=""]=line.split(noun);
  const after=right.trim().replace(/^(?:(?:called|named|for|showing|to show|labelled|labeled|of|with|a|an|the|number|numeric|string|integer|text|boolean)\s+)+/i,"")
    .split(/\s+(?:to|on|in|at|for|from|with|that|which|when|as|by|into|using|and|every|after|before|per|is|should|priority|schedule|approval)\b|[=.:,]/i)[0].trim();
  const before=left.trim().replace(/^(?:(?:please|add|change|create|include|show|display|track|amend|update|set|make|new|a|the|an|component|number|numeric|string|integer|text|boolean)\b\s*)+/i,"").trim();
  const usable=after && !/^(?:to|on|in|at|with|when|that|as|for|from|by|every|named|called|priority|schedule)\b/i.test(after);
  return identifier(quoted || (usable ? after : before) || fallback || "");
}

function property(line:string) {
  if (/\b(?:boolean|toggle|flag|yes or no)\b/i.test(line)) return bool();
  if (/\b(?:string|text|note)\b/i.test(line)) return text;
  if (/\b(?:integer|whole number)\b/i.test(line)) return int();
  return num();
}
type Property = ReturnType<typeof property>;
function properties(c:BlueprintComponentSpec) {
  return c.schema.properties as Record<string,Property>|undefined;
}
function field(b:BlueprintBundle,line:string) {
  const target=b.components.find(c=>line.split(/[^\w-]/).some(word=>token(word)===token(c.componentId)));
  const explicit=/\b(?:on|in|to|for)\s+(?:the\s+)?(?:component\s+)?([a-z][\w-]*)/i.exec(line)?.[1]
    ?? /\bcomponent\s+([a-z][\w-]*)\s+(?:field|property)\b/i.exec(line)?.[1];
  const componentId=target?.componentId ?? (explicit && !/^(?:a|an|number|string|text|integer|boolean)$/i.test(explicit)
    ? identifier(explicit) : b.components[0]?.componentId ?? "record");
  const c=b.components.find(c=>c.componentId===componentId);
  const name=nameOf(line,/\b(?:field|property|attribute)\b/i);
  const schema=property(line);
  if (!c) b.components.push({componentId,schema:obj({[name]:opt(schema)})});
  else {
    const fields=properties(c);
    if (!fields || c.schema.type!=="object") throw new TypeError("Invalid component for this field");
    const key=Object.keys(fields).find(k=>token(k)===token(name)) ?? name;
    c.schema={...c.schema,properties:{...fields,[key]:schema}};
  }
  return readable(componentId)+" · "+readable(name);
}

function policy(line:string) {
  if (/\bpreview(?:_before_commit)?\b/i.test(line)) return "preview_before_commit";
  if (/\bauto(?:matic(?:ally)?)?\b/i.test(line)) return "auto";
  if (/\b(?:owner[_ -]confirm|confirm(?:ation)?|approval)\b/i.test(line)) return "owner_confirm";
}

// Generated rules own a typed value on the selected entity. Never overwrite
// another component or require a fabricated value for an unrelated field.
function tracker(b:BlueprintBundle,key:string,schema:Property) {
  const componentId=key+"Record";
  const current=b.components.find(c=>c.componentId===componentId);
  if (!current) b.components.push({componentId,schema:obj({[key]:schema}),audiences:["gm_steward"]});
  else if (!Bun.deepEquals(current.schema,obj({[key]:schema}))) throw new TypeError("Invalid tracker name");
  return componentId;
}
function delta(line:string) {
  const raw=/\bby\s+(-?\d+(?:\.\d+)?)/i.exec(line)?.[1];
  const amount=raw===undefined ? 1 : Number(raw);
  if (!Number.isFinite(amount)) throw new TypeError("Invalid increment");
  return /\b(?:decrease|reduce|decrement|subtract|lower|lose)\b/i.test(line) ? -amount : amount;
}
function addVerb(b:BlueprintBundle,line:string,name:string,key=name,schema:Property=num()) {
  const prior=b.verbs.find(v=>token(v.name)===token(name));
  const approvalPolicy=policy(line);
  if (prior && approvalPolicy) {
    prior.approvalPolicy=approvalPolicy;
    return prior.title;
  }
  const title=readable(name);
  const componentId=tracker(b,key,schema);
  const numeric=schema.type==="number" || schema.type==="integer";
  const value=numeric ? "args.value ?? ((bp.component(args.entityId,"+JSON.stringify(componentId)+")?.["+
    JSON.stringify(key)+"] ?? 0) + ("+delta(line)+"))" : "args.value";
  const verb:BlueprintVerbSpec={
    name:prior?.name ?? name,title,description:title+" · "+readable(key),
    inputSchema:obj({entityId:text,value:numeric ? opt(schema) : schema}),outputSchema:obj({[key]:schema}),
    audience:prior?.audience ?? "gm_steward",approvalPolicy:approvalPolicy ?? prior?.approvalPolicy ?? "preview_before_commit",
    wordedStepTemplate:title,wordedReceiptTemplate:title+" · {{output."+key+"}}",
    handlerSource:"const data={["+JSON.stringify(key)+"]:"+value+"}; return {output:data,componentWrites:[{entityId:args.entityId,componentId:"+
      JSON.stringify(componentId)+",data}],emitEvents:[{entityId:args.entityId,type:"+JSON.stringify(name)+",data}]};",
  };
  if (prior) Object.assign(prior,verb);
  else b.verbs.push(verb);
  return title;
}

function hook(b:BlueprintBundle,line:string) {
  const phase=/\b(?:onClockTick|clock tick|hourly|daily|each tick)\b/i.test(line) ? "onClockTick" :
    /\b(?:onTurnClose|turn close|end of (?:each |every |the )?turn|each turn|every turn)\b/i.test(line) ? "onTurnClose" :
    /\b(?:onEvent|event)\b/i.test(line) ? "onEvent" : undefined;
  const clean=line.replace(/\b(?:onClockTick|onTurnClose|onEvent|clock tick|turn close)\b/ig,/\bhook\b/i.test(line) ? " " : "hook").trim();
  const name=nameOf(clean,/\bhook\b/i,(phase ?? "onEvent")+"Count");
  const prior=b.hooks.find(h=>token(h.hookId)===token(name));
  const event=phase ?? prior?.event ?? "onEvent";
  const priority=Number(/\bpriority\s+(-?\d+)/i.exec(line)?.[1] ?? prior?.priority ?? 0);
  const hookId=prior?.hookId ?? name;
  const scheduleId=event==="onClockTick" ? /\bschedule\s+([\w-]+)/i.exec(line)?.[1] ?? prior?.scheduleId ?? hookId : undefined;
  const eventFilter=event==="onEvent" ? /\b(?:when|event type|listen for)\s+([\w.-]+)/i.exec(line)?.[1] ?? prior?.eventFilter : undefined;
  let handlerSource=prior?.handlerSource;
  if (!handlerSource || /\bby\s+-?\d/.test(line)) {
    const componentId=tracker(b,hookId,num());
    handlerSource="const ids=event.entityId ? [event.entityId] : entities.map(e=>e.entityId);"+
      "const componentId="+JSON.stringify(componentId)+",key="+JSON.stringify(hookId)+";"+
      "return {componentWrites:ids.map(entityId=>({entityId,componentId,data:{[key]:(bp.component(entityId,componentId)?.[key] ?? 0)+("+
      delta(line)+")}})),wordedSummary:"+JSON.stringify(readable(hookId))+"};";
  }
  const next:BlueprintHookSpec={hookId,event,priority,minGranularity:prior?.minGranularity ?? "narrative",handlerSource,
    ...scheduleId && {scheduleId},...eventFilter && {eventFilter}};
  if (prior) b.hooks[b.hooks.indexOf(prior)]=next;
  else b.hooks.push(next);
  return readable(hookId);
}

function panel(b:BlueprintBundle,line:string) {
  const kind=/\bcallout\b/i.test(line) ? "Callout" : /\bkey[ -]?value(?:[ -]?list)?\b/i.test(line) ? "KeyValueList" : "MetricRow";
  const noun=/\b(?:metric(?:[ -]?row)?|callout|key[ -]?value(?:[ -]?list)?)\b/i;
  const name=nameOf(line,noun.test(line) ? noun : /\b(?:track|show|display|add)\b/i);
  const label=readable(name);
  const found=b.components.flatMap(c=>!c.audiences || c.audiences.includes("gm_steward") ?
    Object.entries(properties(c) ?? {}).filter(([k,s])=>token(k)===token(name) &&
      (s?.type==="string" || kind!=="Callout" && (s?.type==="number" || s?.type==="integer")))
      .map(([path])=>({componentId:c.componentId,path})) : [])[0];
  let binding=found;
  if (!binding) {
    const schema=kind==="Callout" ? text : num();
    const verbName="set_"+name;
    if (b.verbs.some(v=>v.name===verbName)) throw new TypeError("Invalid panel field");
    addVerb(b,line,verbName,name,schema);
    binding={componentId:name+"Record",path:name};
  }
  const specId=name+kind;
  const spec:BlueprintViewSpecTemplate={hostSlot:"gm.desk.panel",audiences:["gm_steward"],title:label,specId,
    nodes:[kind==="MetricRow" ? {type:kind,items:[{label,value:0}]} :
      kind==="Callout" ? {type:kind,tone:/\bwarn(?:ing)?\b/i.test(line) ? "warn" : "info",title:label,body:label} :
      {type:kind,entries:[{label,value:label}]}],
    bindings:[{...binding,target:kind==="MetricRow" ? "0.items.0.value" : kind==="Callout" ? "0.body" : "0.entries.0.value"}]};
  const index=b.viewSpecs.findIndex(s=>s.specId===specId);
  if (index<0) b.viewSpecs.push(spec);
  else b.viewSpecs[index]=spec;
  return label;
}

function transform(b:BlueprintBundle,line:string) {
  if (/\b(?:verb|action)\b/i.test(line)) {
    const name=nameOf(line,/\b(?:verb|action)\b/i);
    return addVerb(b,line,name);
  }
  if (/\b(?:hook|onClockTick|onTurnClose|onEvent)\b/i.test(line)) return hook(b,line);
  if (/\b(?:metric(?:[ -]?row)?|callout|key[ -]?value(?:[ -]?list)?)\b/i.test(line)) return panel(b,line);
  if (/\b(?:field|property|attribute)\b/i.test(line)) return field(b,line);
  const level=/\b(off|narrative|detailed|simulation)\b/i.exec(line)?.[1].toLowerCase();
  if (level) {
    b.defaultGranularity=level as BlueprintBundle["defaultGranularity"];
    return "Tracking · "+readable(level);
  }
  if (/\bhard[ _-]stop|stop before release|log[ _-]and[ _-]reconcile|\breconcile\b/i.test(line)) {
    b.defaultRuleBindingPolicy=/\bstop\b|hard_stop/i.test(line) ? "hard_stop_before_release" : "log_and_reconcile";
    return "Rule handling · "+readable(b.defaultRuleBindingPolicy);
  }
  if (/^(?:please )?(?:track|show|display|add)\b/i.test(line)) return panel(b,line);
  throw new TypeError("Invalid offline amendment");
}

function structure({semver,title,description,...rest}:BlueprintBundle) { return rest; }

async function draftChange(input:{bundle:BlueprintBundle;instruction:string;peers?:BlueprintBundle[];proposal?:string},
  executor:BlueprintExecutor,signal:AbortSignal) {
  const {bundle:base,instruction,proposal}=input;
  let bundle:BlueprintBundle,summary:string;
  if (proposal!==undefined) {
    const json=proposal.trim().replace(/^\x60{3}(?:json)?\s*/i,"").replace(/\s*\x60{3}$/,"");
    const response=JSON.parse(json);
    bundle=defineBlueprint(response.bundle ?? response);
    if (bundle.id!==base.id) throw new TypeError("Invalid rule identity");
    summary=bundle.title;
  } else {
    bundle=structuredClone(base);
    summary=instruction.split(/\s*(?:[;\n]+|(?:,?\s+and\s+|,\s+)(?=add |create |set |change |show |update ))\s*/i)
      .filter(s=>s.trim()).map(s=>transform(bundle,s.trim())).join(" · ");
  }
  if (Bun.deepEquals(structure(bundle),structure(base))) throw new TypeError("Invalid amendment without a structural change");
  if (!proposal || Bun.semver.order(bundle.semver,base.semver)<=0) bundle.semver=nextVersion(base.semver);
  const validation=await validateBlueprintBundle(bundle,executor,input.peers,signal);
  return {bundle,validation,summary,source:proposal===undefined ? "deterministic_ast" as const : "architect" as const};
}

export const draftBlueprintChangeOp = defineAsyncOp({
  name:"blueprint.draftChange",plane:"worker-blueprint",moduleUrl:import.meta.url,
  timeoutMs:30000,memoryBudgetMiB:32,maxInputBytes:4194304,
  inputSchema:obj({bundle:BlueprintBundleSchema,instruction:text,proposal:opt(text),peers:opt(arr(BlueprintBundleSchema))}),
  fn:(ctx,q)=>draftChange(q,{execute:ctx.guard},ctx.signal),
});
