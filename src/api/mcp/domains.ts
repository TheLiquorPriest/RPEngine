// API §§12.2,14.1. Encode the shared projection in the RPH MCP transport.
import { mcpResult, type McpActionRegistry } from "rp-harness";
import { failure, bytes, invalid, type Route } from "../server/wire";
import type { Scope } from "../actions/actions";
import { projectActionsForSeat, previews, previewGroup } from "../actions/registry";
import type { active } from "../actions/blueprints";

// MCP carries the JSON twice. Keep a complete keyset page that fits both
// representations, resuming at the last record actually delivered.
function encode(name:string,data:unknown) {
  const page=data && typeof data==="object" && !Array.isArray(data) ? {...data} : {items:data};
  const result=mcpResult(page);
  if (Buffer.byteLength(JSON.stringify(result))<=bytes) return result;
  const key=name==="cast_mind.list_cast_roster" || name==="world_graph.list_entities" ? "entityId" :
    name==="artifacts.list_artifacts" ? "artifactId" : undefined;
  if (!key || !("items" in page) || !Array.isArray(page.items)) invalid("Choose a smaller page.");
  const items=page.items;
  let lo=0,hi=items.length;
  const partial=(n:number)=>mcpResult({...page,items:items.slice(0,n),nextCursor:items[n-1][key]});
  while (hi-lo>1) {
    const n=Math.floor((lo+hi)/2);
    if (Buffer.byteLength(JSON.stringify(partial(n)))>bytes) hi=n;
    else lo=n;
  }
  return lo ? partial(lo) : invalid("This record is too large for a single page.");
}

export function registerDomains(registry:McpActionRegistry,s:Scope,routes:Route[],mounts:Awaited<ReturnType<typeof active>>) {
  for (const action of projectActionsForSeat(s,routes,mounts).values()) {
    const dot=action.name.indexOf(".");
    const metadata={...action.metadata,...previews.has(action.name) && {group:previewGroup},
      ...!action.readOnly && !action.name.startsWith("turns.") && {previewLabel:"Test Preview"}};
    registry.registerDomainActions(action.name.slice(0,dot),[{
      name:action.name.slice(dot+1),title:action.title,description:action.description,
      inputSchema:action.inputSchema as {type:"object"},annotations:{readOnlyHint:action.readOnly},
      ...Object.keys(metadata).length>0 && {_meta:metadata},
      async call(args,{signal}) {
        try {
          return encode(action.name,await action.run(args,signal));
        } catch (e) {
          signal.throwIfAborted();
          const response=failure(e,error=>s.context.owner?.flightLog?.error({area:"runtime",event:"mcp.action_failed",
            message:"An action could not be completed.",data:{action:action.name,kind:error instanceof Error ? error.name : "unknown"}}));
          const {error}=await response.json() as {error:{code:string;message:string;details?:object}};
          return {...mcpResult({error:{...error,status:response.status}}),isError:true};
        }
      },
    }]);
  }
}
