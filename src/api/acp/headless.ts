// CONTRACT §11.5, API §14.2. RPH owns the isolated CLI and its credentials.
// RPE binds each continuation to a daemon, connection revision and viewer.
import { cancelAcpHeadlessLogin, completeAcpHeadlessLogin as completeLogin, configFingerprint,
  ensureAcpIsolatedDirs, readAcpAuthStatus as authStatus, readAcpQuotaUsage as quotaUsage,
  startAcpHeadlessLogin as startLogin } from "rp-harness/acp";
import { flightLog } from "../../kernel/log";
import { TrackedTimerRegistry } from "../../supervisor";
import { conflict, denied, invalid, missing, type Context } from "../server/wire";
import { acpConfig, connection } from "./connections";
import { consentRequired, hasConsent } from "./store";

function failure():never {
  invalid("The connected app could not complete the request. Check its installation and sign-in status.");
}
async function approved(c:Context) {
  const dataDir=c.owner?.dataDir ?? c.dataDir ?? denied();
  const p=await connection(c);
  if (p.kind!=="antigravity_acp") invalid();
  if (!await hasConsent(dataDir,"acp-local-app",configFingerprint(acpConfig(p,dataDir)))) consentRequired();
  c.signal.throwIfAborted();
  return {revision:p.revision,options:{connectionId:p.id,rootDir:dataDir,binaryPath:p.binaryPath}};
}
async function verify(c:Context,revision:string) {
  if ((await connection(c)).revision!==revision) conflict();
  c.signal.throwIfAborted();
}

type Login={
  owner?:string;
  revision:string;
  loginId?:string;
  submitted?:boolean;
  stop:AbortController;
  timer:TrackedTimerRegistry;
};
const pending=new WeakMap<object,Map<string,Login>>();

function cancel(flow:Login) {
  flow.timer[Symbol.dispose]();
  if (flow.loginId) void cancelAcpHeadlessLogin(flow.loginId).catch(()=>{
    flightLog.error({area:"runtime",event:"acp.login.cancel_failed",message:"The connected app could not close a sign-in."});
  });
  // Also interrupt a launch still awaiting its URL or a submitted code.
  flow.stop.abort();
}
export function cancelAcpLogin(daemon:object,connectionId?:string) {
  const flows=pending.get(daemon);
  if (flows) for (const [name,flow] of flows) if (connectionId===undefined || connectionId===name) {
    flows.delete(name);
    cancel(flow);
  }
}

export async function startAcpHeadlessLogin(c:Context) {
  const {daemon,lifetimeSignal}=c.owner ?? denied();
  const {options,revision}=await approved(c);
  const name=options.connectionId,flows=pending.get(daemon) ?? new Map<string,Login>();
  pending.set(daemon,flows);
  cancelAcpLogin(daemon,name);
  const flow:Login={owner:c.viewer.sessionId,revision,stop:new AbortController(),timer:new TrackedTimerRegistry()};
  flows.set(name,flow);
  const signal=lifetimeSignal ? AbortSignal.any([flow.stop.signal,lifetimeSignal]) : flow.stop.signal;
  const abort=()=>flow.stop.abort();
  c.signal.addEventListener("abort",abort,{once:true});
  try {
    const {loginId,authUrl,isolatedProfilePath,expiresAt}=await startLogin({...options,signal}).catch(failure);
    flow.loginId=loginId;
    await verify(c,revision);
    if (flows.get(name)!==flow || signal.aborted || expiresAt<=Date.now()) conflict();
    flow.timer.scheduleTimeout(()=>{
      if (flows.get(name)===flow) cancelAcpLogin(daemon,name);
    },expiresAt-Date.now());
    return {loginId,authUrl,isolatedProfilePath};
  } catch (error) {
    if (flows.get(name)===flow) flows.delete(name);
    cancel(flow);
    throw error;
  } finally {
    // The returned continuation outlives the request that displayed the URL.
    c.signal.removeEventListener("abort",abort);
  }
}

export async function completeAcpHeadlessLogin(c:Context,q:{loginId:string;code:string}) {
  const flows=pending.get(c.owner?.daemon ?? denied()),name=c.params.id;
  const flow=flows?.get(name);
  if (!flows || !flow || flow.owner!==c.viewer.sessionId || flow.loginId!==q.loginId) missing();
  const {revision}=await approved(c);
  if (flows.get(name)!==flow || flow.submitted || revision!==flow.revision) conflict();
  if (!q.code.trim() || /[\x00-\x1f\x7f-\x9f]/.test(q.code)) invalid();
  flow.submitted=true;
  flow.timer[Symbol.dispose]();
  const abort=()=>flow.stop.abort();
  c.signal.addEventListener("abort",abort,{once:true});
  try {
    const {signedIn,accountLabel,isolatedProfilePath}=await completeLogin({loginId:q.loginId,authCode:q.code}).catch(failure);
    await verify(c,revision);
    if (flows.get(name)!==flow) conflict();
    return {signedIn,accountLabel,isolatedProfilePath};
  } finally {
    c.signal.removeEventListener("abort",abort);
    if (flows.get(name)===flow) flows.delete(name);
  }
}

export async function readAcpAuthStatus(c:Context) {
  const {options,revision}=await approved(c);
  const {signedIn,accountLabel,isolatedProfilePath}=await authStatus({...options,signal:c.signal}).catch(failure);
  await verify(c,revision);
  return {signedIn,accountLabel,isolatedProfilePath};
}
export async function readAcpQuotaUsage(c:Context) {
  const {options,revision}=await approved(c);
  const {appDataDir}=await ensureAcpIsolatedDirs(options.rootDir,options.connectionId).catch(failure);
  const {windows}=await quotaUsage({...options,signal:c.signal}).catch(failure);
  await verify(c,revision);
  return {windows,isolatedProfilePath:appDataDir};
}
