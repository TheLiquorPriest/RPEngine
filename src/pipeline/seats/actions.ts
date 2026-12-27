// CORE §16.3. The host supplies its branch catalog. A wake projects only
// the actor's allowed names and never imports the HTTP layer into the pipeline.
import type { SeatRole } from "../../kernel/types";
import type { BranchRef } from "../phase-a/store";

type Project=(role:SeatRole)=>string[];
type Resolver=(branch:BranchRef)=>Promise<Project>;
const hosts=new WeakMap<object,Resolver>();
const conversations=new WeakMap<BranchRef,Promise<Project>>();

export function installActionProjection(daemon:object,resolve:Resolver) {
  hosts.set(daemon,resolve);
}
export async function standingActions(branch:BranchRef & {daemon:object},role:SeatRole) {
  const resolve=hosts.get(branch.daemon);
  if (!resolve) throw new Error("The action catalog is unavailable for this session.");
  let projections=conversations.get(branch);
  if (!projections) {
    projections=resolve(branch);
    conversations.set(branch,projections);
    void projections.catch(()=>conversations.delete(branch));
  }
  return (await projections)(role);
}
