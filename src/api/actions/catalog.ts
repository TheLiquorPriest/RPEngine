// API §14.2. The roster, Studio and external clients share names and ceilings.
import { obj, opt } from "@earendil-works/pi-schema";
import type { SeatRole } from "../../kernel/types";
import { SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";
import { id, invalid, route, type Context, type Route } from "../server/wire";
import { previews, previewGroup, projectActionsForSeat, type Action } from "./registry";
import { active } from "./blueprints";
import { characterWords } from "./projection";

function description(action:Action) {
  return action.readOnly || action.name.startsWith("turns.") ? action.description :
    action.description+" Test Preview shows the result without saving.";
}

const categories=[
  {id:"previews",label:previewGroup,summary:"Check what would happen before changing the world or starting a turn.",domains:[]},
  {id:"world_graph",label:"World & Places",summary:"Explore people, places, possessions, paths and exhibits.",domains:["world_graph","artifacts"]},
  {id:"cast_mind",label:"Cast & Minds",summary:"Manage the cast, working memories, relationships and beliefs.",domains:["cast_mind"]},
  {id:"wiki",label:"World Books",summary:"Organize sources and choose when articles come to mind.",domains:["wiki"]},
  {id:"promises",label:"Promises & Realities",summary:"Track obligations, advance clocks and move between realities.",domains:["promises","realities"]},
  {id:"guidance",label:"Guidance",summary:"Review and revise instructions and workflows.",domains:["guidance"]},
  {id:"blueprints",label:"Blueprints",summary:"Discover installed workspaces and the actions they provide.",domains:["blueprints"]},
  {id:"chronicle",label:"Story & Chronicle",summary:"Review the story and direct play.",domains:["chronicle","turns"]},
];
export async function buildActionCatalog(c:Context,routes:Route[],scoped:boolean) {
  const cast=c.viewer.principalKind==="seat_player" || !!c.viewer.seatId || c.viewer.veilPolicy!=="open";
  const mounts=scoped ? await active(c) : [];
  const roles=cast ? ["Principal Character"] as const : Object.keys(SEAT_EPISTEMIC_MATRIX) as SeatRole[];
  const available=new Map<string,{action:Action;audiences:SeatRole[]}>();
  for (const role of roles) {
    const actions=projectActionsForSeat({context:c,principal:"catalog",role,internal:true},routes,[]);
    for (const [name,action] of actions) {
      const current=available.get(name);
      if (current) current.audiences.push(role);
      else available.set(name,{action,audiences:[role]});
    }
  }
  const groups=categories.flatMap(({domains,...group})=>{
    const actions=[...available.values()].filter(({action})=>previews.has(action.name) ? group.id==="previews" : domains.includes(action.name.split(".")[0]))
      .map(({action:a,audiences})=>({id:a.name.split(".")[1],label:a.title,description:description(a),readOnly:a.readOnly,
        ...!a.readOnly && !a.name.startsWith("turns.") && {previewLabel:"Test Preview"},audiences,technicalId:a.name})).sort((a,b)=>a.label.localeCompare(b.label));
    return actions.length ? [{...group,actions}] : [];
  });
  const actions=projectActionsForSeat({context:c,principal:"catalog",role:cast ? "Principal Character" : undefined},routes,mounts);
  const blueprints=mounts.flatMap(m=>{
    const verbs=m.bundle!.verbs.flatMap(v=>{
      const technicalId="bp."+m.blueprintId+"."+v.name,a=actions.get(technicalId);
      return a ? [{id:v.name,title:a.title,description:description(a),audience:v.audience,readOnly:a.readOnly,...!a.readOnly && {previewLabel:"Test Preview"},technicalId}] : [];
    });
    return !cast || verbs.length ? [{blueprintId:m.blueprintId,title:cast ? characterWords(m.bundle!.title,"") : m.bundle!.title,
      semver:m.semver,verbs}] : [];
  });
  return {groups,blueprints};
}
export function catalogRoute(routes:()=>Route[]) {
  return route("GET","/actions/catalog","play",obj({worldId:opt(id),branchId:opt(id)}),async(c,q)=>{
    if (q.branchId && !q.worldId && !c.viewer.worldId) invalid("Select a world for this branch.");
    return buildActionCatalog(c,routes(),!!(q.worldId || c.viewer.worldId));
  },"main");
}
