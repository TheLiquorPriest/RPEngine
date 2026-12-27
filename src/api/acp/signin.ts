// CONTRACT §4.2, API §11.8. Pi owns login and refresh. Each HTTP request waits
// for a public step only, never for the user or the out-of-band browser callback.
import { obj, opt, str } from "@earendil-works/pi-schema";
import { builtinProviders, createRphModels, type SignInStep } from "rp-harness";
import { TrackedTimerRegistry } from "../../supervisor";
import { conflict, empty, id, invalid, key, route, type Context, type Route } from "../server/wire";
import { cancelAcpLogin } from "./headless";
import { connection, type Connection } from "./connections";
import { credentials, deviceId, readSecrets } from "./store";

type State=SignInStep|{type:"waiting"|"failed"};
class Flow {
  private readonly timer=new TrackedTimerRegistry();
  private readonly stop=new AbortController();
  private current:State={type:"waiting"};
  private change=Promise.withResolvers<void>();
  private reply?: (answer:string)=>void;
  private stepId=key();
  private auth?:Extract<SignInStep,{type:"authorize_url"|"device_code"}>;
  readonly flowId=key();

  constructor(readonly owner:string,readonly revision:string,expire:()=>void) {
    this.timer.scheduleTimeout(expire,15*60_000);
  }
  fail() {
    this.stop.abort();
    this.publish({type:"failed"});
  }
  close() {
    this.timer[Symbol.dispose]();
    this.fail();
  }
  private publish(next:State) {
    if (next.type==="device_code" || next.type==="authorize_url") this.auth=next;
    if (next.type==="failed" || next.type==="complete") this.auth=undefined;
    this.current=next;
    this.stepId=key();
    this.change.resolve();
    this.change=Promise.withResolvers<void>();
  }
  status() {
    return {flowId:this.flowId,stepId:this.stepId,step:this.current,authorization:this.auth};
  }
  async next() {
    if (this.current.type==="waiting") {
      const wait=Promise.withResolvers<void>();
      const timer=this.timer.scheduleTimeout(()=>wait.resolve(),250);
      try {await Promise.race([this.change.promise,wait.promise]);}
      finally {this.timer.cancel(timer);}
    }
    return this.status();
  }
  answer(stepId:string,answer:string) {
    if (stepId!==this.stepId || !this.reply || this.current.type!=="prompt_code") conflict();
    const prompt=this.current.prompt;
    if (prompt.type==="select" && !prompt.options.some(o=>o.id===answer)) invalid();
    const resolve=this.reply;
    this.reply=undefined;
    this.publish({type:"waiting"});
    resolve(answer);
    return this.next();
  }
  async run(c:Context,p:Connection) {
    const models=createRphModels({credentials:credentials(c,p.id,p.provider,p.revision)});
    models.setProvider(builtinProviders().find(provider=>provider.id===p.provider) ?? invalid());
    const device=await deviceId(c,p.id,p.revision);
    const signal=this.stop.signal;
    await models.signIns(p.provider,{
      signal,getDeviceId:()=>device,
      notify:step=>{if (!signal.aborted) this.publish(step);},
      prompt:async({prompt})=>{
        const {signal:active=signal,...display}=prompt;
        active.throwIfAborted();
        const response=Promise.withResolvers<string>();
        const cancel=()=>response.reject(active.reason);
        active.addEventListener("abort",cancel,{once:true});
        this.reply=response.resolve;
        this.publish({type:"prompt_code",prompt:display});
        try {return await response.promise;}
        finally {
          active.removeEventListener("abort",cancel);
          if (this.reply===response.resolve) {
            this.reply=undefined;
            if (!signal.aborted) this.publish({type:"waiting"});
          }
        }
      },
    });
  }
}
const active=new WeakMap<object,Map<string,Flow>>();
export function cancelSignIns(daemon:object,id?:string) {
  cancelAcpLogin(daemon,id);
  const flows=active.get(daemon);
  if (flows) for (const [name,flow] of flows) if (!id || id===name) {
    flows.delete(name);
    flow.close();
  }
}
async function get(c:Context) {
  const p=await connection(c);
  if (p.kind!=="oauth") invalid();
  const daemon=c.owner!.daemon;
  const flows=active.get(daemon) ?? new Map<string,Flow>();
  active.set(daemon,flows);
  const existing=flows.get(p.id);
  const owner=c.viewer.sessionId ?? "owner";
  if (existing && (existing.owner!==owner || existing.revision!==p.revision)) conflict();
  return {p,flows,existing,owner};
}
const path="/connections/:id/signin";
export const signInRoutes:Route[]=[
  route("GET",path,"owner",empty,async c=>{
    const {existing,p}=await get(c);
    if (existing) return existing.status();
    const signedIn=(await readSecrets(c))?.connections?.[p.id]?.credential?.type==="oauth";
    return {step:{type:signedIn ? "complete" : "idle"}};
  }),
  route("POST",path+"/start","owner",empty,async c=>{
    const {flows,p,existing,owner}=await get(c);
    if (!existing && flows.size>=64) invalid("Finish another sign-in first.");
    existing?.close();
    const flow=new Flow(owner,p.revision,()=>{
      if (flows.get(p.id)===flow) cancelSignIns(c.owner!.daemon,p.id);
    });
    flows.set(p.id,flow);
    void flow.run(c,p).catch(()=>{if (flows.get(p.id)===flow) flow.fail();});
    return flow.next();
  },"main"),
  route("POST",path+"/finish","owner",obj({flowId:id,stepId:id,value:opt(str()),code:opt(str())}),async(c,q)=>{
    const {existing}=await get(c);
    if (!existing || existing.flowId!==q.flowId) conflict();
    if (q.value!==undefined && q.code!==undefined) invalid();
    return existing.answer(q.stepId,q.value ?? q.code ?? invalid());
  },"main"),
];
