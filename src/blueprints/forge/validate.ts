// CORE §9.1, UX §§4.2–4.3. Validate authoring data and every nested action
// before allowing the batch arena to evaluate an otherwise inert declaration.
import { compile } from "@earendil-works/pi-schema";
import { HOST_SLOT_ALLOWED_AUDIENCES, validateViewSpec, type BlueprintAudience, type ViewNode } from "../viewspec";
import { creativeExports, defineBlueprint, type BlueprintBundle, type BlueprintViewSpecTemplate } from "../sdk/schema";
import { compileGuest, topologicalRanks, type BlueprintExecutor } from "../sdk/runtime";

export function lookupPath(source: unknown, path: string): unknown {
  let node = source;
  if (path) for (const key of path.split(".")) {
    if (!node || typeof node !== "object" || !Object.hasOwn(node,key)) return;
    node = (node as Record<string,unknown>)[key];
  }
  return node;
}

// Bind only existing display fields. In particular a value may never supply an
// action, a path, an identifier, a node type or a viewer permission.
export function bindValue(nodes: ViewNode[], target: string, value: unknown) {
  const parts = target.split("."), key = parts.pop()!;
  const parent = lookupPath(nodes,parts.join("."));
  const dial = parent && typeof parent === "object" && "type" in parent && parent.type === "CycleDial"
    && ["segments","currentPhaseLabel","nextThresholdLabel"].includes(key);
  const strip = key === "label" && parts.at(-2) === "badges" && lookupPath(nodes,[...parts.slice(0,-2),"type"].join(".")) === "BadgeStrip";
  if (!parent || typeof parent !== "object" || !Object.hasOwn(parent,key) ||
    !dial && !strip && !/^(?:value|delta|body|current|max|filled|vagueText|subtitle|note|summary|text|after|before)$/.test(key) &&
    (parts.at(-1)!=="cells" && parts.at(-1)!=="metrics")) throw new TypeError("Invalid display binding");
  (parent as Record<string,unknown>)[key] = value;
}

export function validatePanel(spec: BlueprintViewSpecTemplate, verbs: Record<string,BlueprintAudience>,
  audiences: readonly BlueprintAudience[] = spec.audiences) {
  const {hostSlot,nodes,title} = spec;
  const result = validateViewSpec({ hostSlot,nodes:[{type:"EmptyNotice",title,body:title},...nodes] },
    { hostSlot,audiences,verbAudience:name=>Object.hasOwn(verbs,name) ? verbs[name] : undefined });
  if (!result.ok) throw new TypeError(result.errors.join(" "));
}

function unique(ids: string[]) {
  if (new Set(ids).size!==ids.length) throw new TypeError("Duplicate Blueprint definition");
}

export async function validateBlueprintBundle(bundle: BlueprintBundle, executor: BlueprintExecutor,
  peers: readonly BlueprintBundle[] = [], signal?: AbortSignal) {
  const b = defineBlueprint(bundle);
  topologicalRanks([...peers.filter(p=>p.id!==b.id),b]);
  unique([...b.components.map(d=>d.componentId),...b.relations.map(d=>d.relationId)]);
  unique(b.archetypes.map(a=>a.archetypeId));
  unique(b.verbs.map(v=>v.name));
  unique(b.hooks.map(h=>h.hookId));
  unique(b.viewSpecs.map(v=>v.specId));
  unique(b.guidanceFragments.map(f=>f.fragmentId));
  unique((b.salienceEmitters ?? []).map(e=>e.emitterId));
  const fields = new Map(b.components.map(d=>[d.componentId,compile(d.schema)]));
  for (const relation of b.relations) compile(relation.schema);
  for (const a of b.archetypes) for (const [key,value] of Object.entries(a.defaultComponents)) {
    if (!fields.get(key)?.check(value)) throw new TypeError("Invalid archetype default " + key);
  }
  for (const hook of b.hooks) {
    if ((hook.event==="onClockTick")!==!!hook.scheduleId) throw new TypeError("Clock hooks require a schedule");
  }
  for (const v of b.verbs) {
    compile(v.inputSchema);
    compile(v.outputSchema);
  }
  const verbs = Object.fromEntries(b.verbs.map(v=>[v.name,v.audience]));
  for (const v of b.verbs) verbs["bp."+b.id+"."+v.name] = v.audience;
  for (const spec of b.viewSpecs) {
    if (spec.audiences.some(a=>!HOST_SLOT_ALLOWED_AUDIENCES[spec.hostSlot].includes(a)))
      throw new TypeError("Audience outside host slot");
    validatePanel(spec,verbs);
    const targets = structuredClone(spec.nodes);
    unique((spec.bindings ?? []).map(b=>b.target));
    for (const binding of spec.bindings ?? []) {
      const field = b.components.find(d=>d.componentId===binding.componentId);
      if (!field || field.audiences && spec.audiences.some(a=>!field.audiences!.includes(a)))
        throw new TypeError("Component not available to this panel");
      bindValue(targets,binding.target,lookupPath(targets,binding.target));
    }
  }
  await compileGuest(executor,b,signal);
  return { valid:true,creativeExports:creativeExports(b) };
}
