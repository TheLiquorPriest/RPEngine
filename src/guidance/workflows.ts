// CORE §§6.4, 11.1 and CONTRACT §8.2. Bind the effective Markdown file to SessionContract.setWorkflow.
import { arr, bool, compile, num, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { mapping, parseFrontmatter } from "rp-harness";
import type { Cut, Database } from "../kernel/cow/read";
import { resolveArtifact, shipped } from "./artifacts";

const name=str({minLength:1,pattern:"^[a-zA-Z0-9_.:@/-]+$"});
const rule=obj({
  id:name,kind:name,mustLock:opt(bool()),requiresFreshLock:opt(name),before:opt(arr(name)),
  when:opt(obj({field:name,op:oneOf(["eq","gt","gte","lt","lte"]),value:union([num(),str(),bool()])})),
});
const validator=compile(rule);
export type WorkflowObligation=Static<typeof rule>;
export interface WorkflowObligations {workflow:string;required:WorkflowObligation[]}
export const workflowPath=(path:string)=>/^workflows\/[a-zA-Z0-9_.-]+\.md$/.test(path);
export class WorkflowValidationError extends Error {
  readonly code="schema_invalid";
  readonly status=422;
  constructor(readonly details:{line:number;field:string;remedy:string}) {
    super(details.remedy);
    this.name="ApiFault";
  }
}

export function parseWorkflow(content:string,workflow:string):WorkflowObligations {
  function invalid(field:string,remedy:string):never {
    const line=content.split("\n").findIndex(s=>s.trim().replace(/^-\s*/,"").startsWith(field+":"));
    throw new WorkflowValidationError({line:line<0 ? 1 : line+1,field,remedy});
  }
  let parsed;
  try { parsed=parseFrontmatter(content); }
  catch { return invalid("frontmatter","Check the YAML indentation and close the frontmatter with --- ."); }
  const h=parsed.header;
  if (!/^\uFEFF?---[ \t]*\r?\n/.test(content)) invalid("frontmatter","Start the workflow with YAML frontmatter.");
  for (const key of ["off","disabled","enabled"]) if (h[key]!==undefined && typeof h[key]!=="boolean")
    invalid(key,"Use true or false.");
  if (h.situations!==undefined && (!Array.isArray(h.situations) || h.situations.some(s=>typeof s!=="string" || !s.trim())))
    invalid("situations","List the workflow situations by name.");
  if (h.when!==undefined && typeof h.when!=="string") invalid("when","Describe when the workflow applies.");
  const sources=["obligations","requiredArtifacts","requires"].filter(k=>Object.hasOwn(h,k));
  if (sources.length>1) invalid(sources[1],"Declare the requirements in one list.");
  const field=sources[0] ?? "obligations";
  let list=h[field] ?? [];
  if (field==="requires" && mapping(list) && Object.keys(list).length===1 && list.outline==="locked")
    list=[{id:"plan@1",kind:"BeatOutline",mustLock:true,requiresFreshLock:"plan@1"}];
  if (!Array.isArray(list) || h[field]===null) return invalid(field,"Use a list of artifact requirements, or [] for none.");
  const required:WorkflowObligation[]=[];
  for (const item of list) {
    if (!mapping(item)) return invalid(field,"Each requirement needs an artifact ID and kind.");
    const {anchor,fresh,locked,...rest}=item;
    if (anchor!==undefined && rest.id!==undefined || locked!==undefined && rest.mustLock!==undefined ||
      fresh!==undefined && (fresh!=="current" || rest.requiresFreshLock!==undefined))
      invalid(field,"Use a single artifact identifier, lock flag and freshness rule.");
    const value={...rest,id:anchor ?? rest.id,...locked!==undefined && {mustLock:locked},
      ...fresh==="current" && {requiresFreshLock:anchor ?? rest.id}};
    if (!validator.check(value)) return invalid(field,"Check the artifact ID, kind, lock, before list and condition.");
    if (value.when && value.when.op!=="eq" && typeof value.when.value!=="number") invalid("when","Use a number for this comparison.");
    if (required.some(r=>r.id===value.id)) invalid(field,"Give each required artifact a unique ID.");
    if (value.before && new Set(value.before).size!==value.before.length) invalid("before","Remove repeated gate names.");
    required.push(value);
  }
  return {workflow,required};
}

export async function resolveWorkflow(sql:Database,root:string,cut:Cut,workflow:string) {
  const path="workflows/"+workflow+".md";
  if (!workflowPath(path)) throw new TypeError("Invalid workflow name");
  const part=await resolveArtifact(sql,cut.worldId,cut,path,await shipped(root,path));
  if (!part || part.off) throw new Error("Workflow not found");
  const obligations=parseWorkflow(part.content,workflow);
  if (parseFrontmatter(part.content).disabled) throw new Error("Workflow not found");
  return {...obligations,content:part.content,layer:part.layer};
}
