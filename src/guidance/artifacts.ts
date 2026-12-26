// CORE §§1.3, 3.1, 11.1, CONTRACT §3.3. Resolve one frozen branch cut, then
// combine at most one surviving file at each writable level over shipped text.
import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { mapping, parseFrontmatter, parseYaml, type Fields } from "rp-harness";
import { lineage, readCut, type Cut, type Database } from "../kernel/cow/read";
import { BoundedLru } from "../supervisor/lru";

export const layers = ["shipped","user_global","world","branch"] as const;
export type Layer = typeof layers[number];
export type Part = {layer:Layer;content:string;off:boolean;mode:"append"|"replace"};
const craft = ["WORLD.md","BOUNDARIES.md","SHOWRUNNER_NOTES.md","WRITING.md","SIMULATION.md"];
const defaults = "chat-defaults/";
const physical = craft.map(path=>defaults+path);
export function logicalPath(path:string) {
  return physical.includes(path) ? path.slice(defaults.length) : path;
}
export function spellings(path:string) {
  const key = logicalPath(path);
  return craft.includes(key) ? [key,defaults+key] : [key];
}
export function safePath(path:string) {
  return path.normalize("NFC")===path && !path.includes("..") && !/[\\:\x00-\x1f\x7f]/.test(path)
    && path.split("/").every(part=>part.trim().length && part!=="." && !part.toLowerCase().startsWith(".rph-cas-"));
}

async function readDisk(root:string,path:string) {
  try {
    const base=await realpath(root);
    const file=join(base,path);
    if (!(await lstat(file)).isFile() || await realpath(file)!==file) throw new TypeError("Invalid guidance path");
    return await readFile(file,"utf8");
  } catch (e) {
    if (["ENOENT","ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) return null;
    throw e;
  }
}
export async function shipped(root:string,path:string) {
  if (!safePath(path)) throw new TypeError("Invalid guidance path");
  for (const name of spellings(path)) {
    const content = await readDisk(root,name);
    if (content!=null) return content;
  }
  return null;
}

type DefaultFile = {path:string;content:string};
const catalog = new BoundedLru<string,DefaultFile[]>({maxBytes:4*1024*1024,maxEntries:4,
  sizeOf:rows=>rows.reduce((n,r)=>n+128+2*(r.path.length+r.content.length),0)});
const pending = new BoundedLru<string,Promise<DefaultFile[]>>({maxEntries:4,maxBytes:4096,sizeOf:()=>1024});
export async function shippedFiles(root:string) {
  const saved=catalog.get(root) ?? pending.get(root);
  if (saved) return saved;
  const task=(async()=>{
    const files:DefaultFile[]=[];
    for await (const path of new Bun.Glob("**/*").scan({cwd:root,dot:true,onlyFiles:true,followSymlinks:false})) {
      const content=await readDisk(root,path);
      if (content!==null) files.push({path,content});
    }
    catalog.set(root,files);
    return files;
  })();
  pending.set(root,task);
  try { return await task; } finally { pending.delete(root); }
}

export function artifactCut(sql:Database,w:string,b:string,asOfStateSeq?:number,asOfTurnSeq?:number) {
  return b ? readCut(sql,{worldId:w,branchId:b,asOfStateSeq,asOfTurnSeq}) : undefined;
}

function scopedLayers(sql:Database,w:string,cut?:Cut) {
  return sql`select 'global' layer,'' world_id,'' branch_id,null::bigint max_seq,0::bigint ord
    ${w ? sql`union all select 'world',${w},'',null,0` : sql``}
    ${cut ? sql`union all select 'branch',${w},branch_id,max_seq,ord from (${lineage(sql,cut)}) l` : sql``}`;
}

// Seek names before reading payloads. Each lineage slice uses the lookup
// index and contributes at most a page. Put legacy spellings in the same
// page as their logical path even when they sort on opposite sides of it.
export async function artifactPage(sql:Database,w:string,cut:Cut|undefined,after:string) {
  const names=await sql<{path:string}[]>`with levels as (${scopedLayers(sql,w,cut)}),
    directory as (
      select d.rel_path as path from levels l cross join lateral (
        select distinct a.rel_path from rpe_v5.rpe_guidance_artifact a
        where (a.layer,a.world_id,a.branch_id)=(l.layer,l.world_id,l.branch_id)
          and a.rel_path>${after} and a.rel_path<>all(${physical}::text[])
        order by a.rel_path limit 64
      ) d union all
      select substr(p.name,${defaults.length+1}::int) from unnest(${physical}::text[]) p(name)
      where exists (select 1 from levels l join rpe_v5.rpe_guidance_artifact a
        using(layer,world_id,branch_id) where a.rel_path=p.name limit 1)
    )
    select distinct path from directory where path>${after} order by path limit 64`;
  return names.map(n=>n.path);
}

// A tombstone wins BEFORE filtering so a fork can reset an inherited branch
// override without resurrecting the frozen parent copy. Keep the physical
// shipped filename available to the editor while resolving both spellings.
export function overrides(sql:Database,w:string,cut?:Cut,path?:string|string[]) {
  const levels=scopedLayers(sql,w,cut);
  const canonical=sql`case when a.rel_path=any(${physical}::text[]) then substr(a.rel_path,${defaults.length+1}::int) else a.rel_path end`;
  // Point reads (editor, prompt config, Table Pact) seek the most recent
  // revision of each spelling at each cut, even after years of edits.
  const entries=path ? sql`cross join unnest(${Array.isArray(path) ? path.flatMap(spellings) : spellings(path)}::text[]) as name(rel_path)
    cross join lateral (
      select f.* from rpe_v5.rpe_guidance_artifact f
      where (f.layer,f.world_id,f.branch_id,f.rel_path)=(l.layer,l.world_id,l.branch_id,name.rel_path)
        and f.state_seq<=coalesce(l.max_seq,9223372036854775807)
      order by f.state_seq desc,f.updated_at desc,f.artifact_id desc limit 1
    ) a` : sql`join rpe_v5.rpe_guidance_artifact a using(layer,world_id,branch_id)
      where (l.max_seq is null or a.state_seq<=l.max_seq)`;
  return sql`select case layer when 'global' then 'user_global' else layer end layer,world_id,branch_id,
    path,content,off_flag as off,mode,base_shipped_sha256 from (
    select distinct on (layer,path) x.* from (
    select a.*,l.ord,${canonical} as path from (${levels}) l ${entries}
    ) x order by layer,path,ord desc,state_seq desc,updated_at desc,artifact_id desc
  ) chosen where not deleted and quarantine_reason is null`;
}

function mergeFields(base:Fields,patch:Fields):Fields {
  const next:Fields=Object.assign(Object.create(null),base);
  for (const [key,value] of Object.entries(patch)) {
    if (value===null) delete next[key];
    else next[key]=mapping(value) ? mergeFields(mapping(next[key]) ? next[key] : {},value) : value;
  }
  return next;
}
export function appendContent(path:string,base:string,text:string) {
  if (!base || !text) return base || text;
  if (/\.ya?ml$/i.test(path)) return JSON.stringify(mergeFields(parseYaml(base),parseYaml(text)),null,2);
  const joinText=(a:string,b:string)=>a && b ? a.replace(/\n+$/,"")+"\n\n"+b.replace(/^\n+/,"") : a || b;
  if (!base.startsWith("---") && !text.startsWith("---")) return joinText(base,text);
  const a=parseFrontmatter(base),b=parseFrontmatter(text);
  const header=mergeFields(a.header,b.header);
  return (Object.keys(header).length ? "---\n"+JSON.stringify(header,null,2)+"\n---\n" : "")+joinText(a.body,b.body);
}

export function compositionMode(part:Pick<Part,"off"|"layer"|"mode">) {
  return part.off ? "suppressed" : part.layer==="shipped" ? "inherited" :
    part.mode==="replace" ? "full_override" : "append_supplement";
}
export function resolveParts(path:string,parts:Part[],current?:string|null): Part|undefined {
  let result:Part|undefined = current==null ? undefined : {layer:"shipped",off:false,mode:"replace",content:current};
  for (const part of parts.toSorted((a,b)=>layers.indexOf(a.layer)-layers.indexOf(b.layer))) {
    const inherit = !part.off && !result?.off && (part.mode ?? "append")==="append";
    result={...part,mode:part.mode ?? "append",content:inherit && result ? appendContent(path,result.content,part.content) : part.content};
  }
  return result;
}

export async function resolveArtifact(sql:Database,w:string,cut:Cut|undefined,path:string,current?:string|null) {
  const rows=await sql<Part[]>`select layer,content,off,mode from (${overrides(sql,w,cut,path)}) f limit 3`;
  return resolveParts(path,rows,current);
}
