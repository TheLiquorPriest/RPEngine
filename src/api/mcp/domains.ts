// API §§12.2,14.1. Encode the shared projection in the RPH MCP transport.
import { mcpResult, type McpActionRegistry } from "rp-harness";
import { ApiFault, bytes, invalid, type Route } from "../server/wire";
import { EffortLocked, type Scope } from "../actions/actions";
import { projectActionsForSeat } from "../actions/registry";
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
    registry.registerDomainActions(action.name.slice(0,dot),[{
      name:action.name.slice(dot+1),title:action.title,description:action.description,
      inputSchema:action.inputSchema as {type:"object"},annotations:{readOnlyHint:action.readOnly},
      ...action.metadata && {_meta:action.metadata},
      async call(args,{signal}) {
        try {
          return encode(action.name,await action.run(args,signal));
        } catch (e) {
          if (e instanceof ApiFault || e instanceof EffortLocked || e instanceof Error && "code" in e &&
            ["player_agency_violation","effort_locked","seat_forbidden","schema_invalid","membrane_forbidden","head_seq_conflict"].includes(String(e.code))) {
            const details=e instanceof ApiFault ? e.details : undefined;
            const status=details?.badRequest ? 400 : e.code==="not_found" ? 404 : e.code==="head_seq_conflict" ? 409 :
              ["effort_locked","seat_forbidden","membrane_forbidden","player_agency_violation"].includes(String(e.code)) ? 403 : undefined;
            return {...mcpResult({error:{code:e.code,message:e.message,status,details}}),isError:true};
          }
          throw e;
        }
      },
    }]);
  }
}
