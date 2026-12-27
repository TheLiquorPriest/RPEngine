// API §§1,11.8,14.2, CORE §16.2. The owner holds sign-in continuations.
// RPH session workers handle connected models through the host model contract.
import { str, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { empty, id, invalid, label, route, type Context, type Route } from "../server/wire";
import { catalogPage, connection, create, discover, fallback, list, patch, profile, remove, save } from "./connections";
import { startAcpHeadlessLogin, completeAcpHeadlessLogin, readAcpAuthStatus, readAcpQuotaUsage } from "./headless";
import { enumerate, refused, testProvider } from "./models";
import { probe, testAcp } from "./probe";
import { cancelSignIns, signInRoutes } from "./signin";
export { ensureAcpSchema } from "./store";
export { resolveConnectionModel, preserveRefusal } from "./models";

const root="/connections",item=root+"/:id";
const test=obj({modelId:opt(label)});
async function checkConnection(c:Context,modelId:string|undefined,format:boolean) {
  const p=await connection(c);
  return p.kind==="antigravity_acp" ? testAcp(c,{...p,modelId:modelId ?? p.modelId},format) : testProvider(c,p,format,modelId);
}
export const connectionsAcpRoutes:Route[]=[
  route("GET",root,"owner_any_veil",empty,c=>list(c)),
  route("POST",root,"owner",create,save,"main"),
  route("GET",item,"owner_any_veil",empty,async c=>(await list(c,c.params.id))[0]),
  route("PATCH",item,"owner",patch,async(c,q)=>{
    const saved=await save(c,q);
    cancelSignIns(c.owner!.daemon,c.params.id);
    return saved;
  },"main"),
  route("DELETE",item,"owner",empty,async c=>{
    const deleted=await remove(c);
    cancelSignIns(c.owner!.daemon,c.params.id);
    return deleted;
  },"main"),
  route("GET",item+"/models","owner_any_veil",obj({...catalogPage,live:opt(oneOf(["true","false","1","0"]))}),async(c,q)=>
    enumerate(c,await connection(c),q.live!=="false" && q.live!=="0",undefined,q)),
  route("POST",root+"/models","owner",discover,async(c,q)=>{
    if (q.connectionId) {
      if (q.kind || q.provider || q.baseUrl || q.apiKey) invalid();
      const p=await connection(c,q.connectionId);
      return enumerate(c,{...p,modelId:q.modelId ?? p.modelId,pricing:q.pricing ?? p.pricing,prices:q.prices ?? p.prices},q.live ?? true,undefined,q);
    }
    const {kind,provider,baseUrl,modelId,pricing,prices,apiKey}=q;
    if (apiKey && (kind==="oauth" || kind==="antigravity_acp")) invalid();
    return enumerate(c,profile({kind:kind ?? "api_key",provider,label:provider ?? kind ?? invalid(),baseUrl,modelId,pricing,prices}),
      q.live ?? true,apiKey,q);
  },"main"),
  ...signInRoutes,
  route("POST",item+"/acp-login/start","owner_any_veil",empty,startAcpHeadlessLogin,"main"),
  route("POST",item+"/acp-login/complete","owner_any_veil",obj({loginId:id,code:str({minLength:1})}),completeAcpHeadlessLogin,"main"),
  route("GET",item+"/acp-login/status","owner_any_veil",empty,readAcpAuthStatus,"terminal"),
  route("GET",item+"/acp-usage","owner_any_veil",empty,readAcpQuotaUsage,"terminal"),
  route("POST",item+"/test","owner",test,(c,q)=>checkConnection(c,q.modelId,false),"main"),
  route("POST",item+"/test-format","owner",test,(c,q)=>checkConnection(c,q.modelId,true),"main"),
  route("POST",item+"/acp-probe","owner",obj({modelId:opt(label),harnessVersion:opt(label)}),probe,"main"),
  route("GET",root+"/refused-requests/:reqId","owner_any_veil",empty,refused),
  route("POST",item+"/d61-fallback","owner",obj({fallbackConnectionId:opt(id)}),(c,q)=>fallback(c,q.fallbackConnectionId),"main"),
];
