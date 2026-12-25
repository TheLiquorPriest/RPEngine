// CORE §13.3, API §12.4. Only the local administrator can approve an exact
// argument vector. Never interpret a configuration value as command text.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { arr, compile, str } from "@earendil-works/pi-schema";
import { cleanMessage } from "../log/redact";

export async function localJson(path:string) {
  let data:string;
  try { data=await readFile(path,"utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code==="ENOENT") return; throw e; }
  const value=JSON.parse(data);
  if (!value || typeof value!=="object" || Array.isArray(value)) throw Error("Check "+basename(path)+".");
  return value;
}
export function fault(code:string,message:string) {
  return Object.assign(Error(message),{name:"ApiFault",code});
}
const vector=compile(arr(str(),{minItems:1}));
export async function restartCommand(dataDir:string) {
  const argv=(await localJson(join(dataDir,"config.json")))?.update?.restartCommand;
  if (argv===undefined) return;
  const parsed=vector.validate(argv);
  if (!parsed.ok || !parsed.value[0].trim() || parsed.value.some(arg=>arg.includes("\0")) ||
    /^(?:(?:ba|da|z|k|c|tc|fi|a)?sh|cmd(?:\.exe)?|powershell|pwsh)$/i.test(basename(parsed.value[0])))
    throw fault("schema_invalid","Set the restart command to a program and its separate arguments in config.json.");
  return {argv:parsed.value,configFingerprint:createHash("sha256").update(JSON.stringify(parsed.value)).digest("hex")};
}
export async function approvedRestart(dataDir:string) {
  const command=await restartCommand(dataDir);
  if (!command) return;
  const consent=await localJson(join(dataDir,"consents.json"));
  if (consent?.version!==1 || !Array.isArray(consent.grants) ||
    !consent.grants.some((g:Record<string,unknown>)=>g?.capability==="restart-command" &&
      g.configFingerprint===command.configFingerprint && g.fingerprint===command.configFingerprint))
    throw fault("owner_consent_required","Review the restart command on the server and run rpe allow restart-command.");
  return command.argv;
}
// Drain until EOF even if the child emits much more than a pipe can hold.
// Copy into fixed storage so a small suffix never pins a large source buffer.
export async function drainStderr(stream:AsyncIterable<Uint8Array>,mirror=false) {
  const tail=new Uint8Array(4096);
  let used=0;
  for await (const chunk of stream) {
    if (mirror) process.stderr.write(chunk);
    const suffix=chunk.subarray(Math.max(0,chunk.length-tail.length));
    const keep=Math.min(used,tail.length-suffix.length);
    tail.copyWithin(0,used-keep,used);
    tail.set(suffix,keep);
    used=keep+suffix.length;
  }
  const detail=new TextDecoder().decode(tail.subarray(0,used)).trim();
  return cleanMessage(detail.length>2000 ? detail.slice(-2000) : detail);
}
export async function runProgram(argv:string[],signal:AbortSignal,label:string) {
  // Bun.spawn takes argv directly (shell: false). A local backup must never
  // inherit a remote CLI destination from the operator's environment.
  const options={shell:false,stdin:"ignore",stdout:"ignore",stderr:"pipe",signal,
    env:{...process.env,RPE_URL:undefined,RPE_TOKEN:undefined}} as const;
  const child=Bun.spawn(argv,options);
  const [code,detail]=await Promise.all([child.exited,drainStderr(child.stderr)]);
  if (code!==0) throw Error(detail ? label+" failed: "+detail : label+" failed. Check the server log.");
}
