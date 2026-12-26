// CORE §§3.4, 6.2, 7.1, 11.1. Keep the editable profile separate from the
// blocks a particular role may receive. History is for owner diagnostics only.
import { arr, bool, compile, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import type { TransactionSql } from "postgres";
import { logicalPath, safePath } from "./artifacts";
import { publicWorld } from "./world";
import type { PromptZoneBlock } from "rp-harness";

const company = {
  Author:"author", "Co-Writer":"co-writer", GM:"gm", "Co-GM":"co-gm", Narrator:"narrator",
  Editor:"editor", Keeper:"keeper", Clerk:"clerk", "Stage Director":"stage-director", Referee:"referee", "Workshop Architect":"workshop-architect",
} as const;
type Role = typeof company[keyof typeof company];
const slugs = new Set<string>(Object.values(company));
export function companyRole(name?:string): Role | undefined {
  if (name && Object.hasOwn(company,name)) return company[name as keyof typeof company];
  return name && slugs.has(name) ? name as Role : undefined;
}

export const studioPath = ".prompts/studio.json";
export const reminderPath = ".prompts/closing-craft-reminder.md";
export const defaultReminderRoles = ["narrator"];
const privateDirection = ["author","gm","narrator"];
const writing = ["author","narrator","editor"];
const simulation = ["author","gm","clerk"];
const key = str({minLength:1,maxLength:128,pattern:"^[a-zA-Z0-9_@.:-]+$"});
const targetRoles = arr(oneOf([...Object.keys(company),...slugs]));
const slot = obj({id:str({minLength:1,maxLength:131,pattern:"^[a-zA-Z0-9_@.:-]+$"}),slot:key,
  zone:oneOf([0,1,2,3]),content:str(),role:opt(oneOf(["system","user","developer","assistant"])),
  volatility:opt(oneOf(["static","session_stable","working_set","volatile"])),orderIndex:opt(int()),roles:opt(targetRoles)});
export const directorNote = obj({scope:oneOf(["scene","chapter","branch"]),text:str()});
const settings = {slots:arr(slot),closingCraftReminder:opt(obj({enabled:opt(bool()),roles:opt(targetRoles)}))};
export const studioInput = obj(settings);
const saved = obj({...settings,previous:opt(arr(slot)),note:opt(directorNote),previous_note:opt(directorNote),
  previousReminder:settings.closingCraftReminder});
const stored = compile(saved);
export type StudioConfig = Static<typeof saved>;
type Slot = Static<typeof slot>;
type Zone = PromptZoneBlock["zone"];
const volatility = ["static","session_stable","working_set","volatile"] as const;

export function validateZoneSectionId(zone:Zone,id:string) {
  const suffix = id.replace(/^(?:z[0-3][.:])+/,"");
  if (!Number.isInteger(zone) || zone<0 || zone>3 || !suffix.trim()) throw new TypeError("Invalid prompt section");
  return "z"+zone+"."+suffix;
}

export function parseStudio(content:string):StudioConfig {
  const parsed:unknown = JSON.parse(content);
  if (!stored.check(parsed)) throw new TypeError("Invalid prompt configuration");
  return parsed;
}

function canonicalRoles(roles:string[]) {
  return [...new Set(roles.map(name=>{
    const role=companyRole(name);
    if (!role) throw new TypeError("Invalid Company role");
    return role;
  }))];
}
export function reminderRoles(config:StudioConfig):Role[] {
  const craft = config.slots.find(s=>s.slot==="POST_HISTORY_CRAFT");
  return canonicalRoles(config.closingCraftReminder?.roles ?? craft?.roles ?? defaultReminderRoles).filter(role=>role!=="gm");
}

export function normalizeSlots(config:StudioConfig) {
  const ids = new Set<string>();
  const reminder=reminderRoles(config);
  let hasClosing=false;
  return config.slots.map(s=>{
    const closing = s.slot==="POST_HISTORY_CRAFT";
    const zone = closing ? 3 : s.zone;
    const id = validateZoneSectionId(zone,s.id);
    if (id.length>131 || ids.has(id) || id==="z"+zone+".director-note" || s.slot==="DIRECTOR_NOTE"
      || (closing ? hasClosing : id==="z3.closing-craft-reminder"))
      throw new TypeError("Invalid or duplicate prompt section");
    ids.add(id);
    if (closing) hasClosing=true;
    const roles = closing ? reminder : s.roles && canonicalRoles(s.roles);
    return {...s,id,zone,...roles && {roles},...closing && {volatility:volatility[3]}};
  });
}

// Enforce the ceiling even if a file editor names additional roles.
export function visibleDocument(path:string,role:Role|undefined,reminder:readonly string[]) {
  const name=path.split("/").at(-1)!.toLowerCase();
  if (name==="writing.md") return !!role && writing.includes(role);
  if (name==="simulation.md") return !!role && simulation.includes(role);
  if (/(^|\/)\.rules\/sovereignty\.md$/i.test(path)) return !!role;
  if (/^showrunner_notes(?:\.md)?$/.test(name) || /^director(?:['’]?s)?[-_]notes?(?:\.(md|json))?$/.test(name))
    return !!role && privateDirection.includes(role);
  if (name==="closing-craft-reminder.md") return !!role && reminder.includes(role);
  if (name==="studio.json") return !!role;
  return true;
}

export function pinRole(name?:string) {
  const slug=name?.split(":")[0].toLowerCase().replace(/[ _]/g,"-");
  return slug==="principal-character" ? "character" : slug==="ensemble-member" ? "ensemble" : slug;
}

// A more specific empty assignment removes an inherited pin.
export async function filePins(tx:TransactionSql,w:string,b:string) {
  const pins=new Map<string,string[]>();
  const precedence=new Map<string,number>();
  let after="pin:";
  for (;;) {
    const rows=await tx`select distinct on (key) key,substr(key,5) path,value,
      case scope when 'branch' then 1 when 'world' then 2 else 3 end as priority from rpe_v5.rpe_system_setting
      where key>${after} and key like 'pin:%' and ((scope='global' and world_id='' and branch_id='')
        or (scope='world' and world_id=${w} and branch_id='')
        or (scope='branch' and world_id=${w} and branch_id=${b}))
      order by key,priority limit 128`;
    for (const {path,value,priority} of rows) {
      if (!safePath(path) || !Array.isArray(value) || value.some(v=>typeof v!=="string"))
        throw new TypeError("Invalid guidance assignment");
      const key=logicalPath(path);
      const rank=priority*2+Number(path!==key);
      if (rank<(precedence.get(key) ?? Infinity)) {
        precedence.set(key,rank);
        pins.set(key,value);
      }
    }
    if (rows.length<128) break;
    after=rows.at(-1)!.key;
  }
  return pins;
}
export function pinnedText(path:string,content:string,role:string) {
  if (!visibleDocument(path,companyRole(role),[]) || path===studioPath || path===reminderPath ||
    path===".agents/"+role+"/system-prompt.md") return "";
  return companyRole(role) ? content : publicWorld(content);
}

export function seatStudio(config:StudioConfig,actorRole?:string,reminder?:string|null) {
  const role = companyRole(actorRole);
  const enabled=config.closingCraftReminder?.enabled!==false && reminder!==null;
  const roles = reminderRoles(config);
  const slots:Slot[] = role ? normalizeSlots(config).filter(s=>
    (s.slot!=="POST_HISTORY_CRAFT" || enabled)
    && (!s.roles || s.roles.includes(role)) && visibleDocument(s.slot,role,roles)) : [];
  const note = role && privateDirection.includes(role) ? config.note : undefined;
  const zone = note && ({branch:1,chapter:2,scene:3} as const)[note.scope];
  const direction = note && note.text && zone ? {id:validateZoneSectionId(zone,"director-note"),zone,
    slot:"DIRECTOR_NOTE",volatility:volatility[zone],role:"system" as const,content:note.text,orderIndex:Number.MAX_VALUE} : undefined;
  const blocks:PromptZoneBlock[] = slots.map(s=>({id:s.id,slot:s.slot,zone:s.zone,content:s.content,role:s.role ?? "system",
    volatility:s.volatility ?? volatility[s.zone],orderIndex:s.orderIndex}));
  if (direction) blocks.push(direction);
  if (enabled && reminder && role && roles.includes(role) && !slots.some(slot=>slot.slot==="POST_HISTORY_CRAFT")) {
    blocks.push({id:validateZoneSectionId(3,"closing-craft-reminder"),zone:3,role:"system",
      slot:"POST_HISTORY_CRAFT",volatility:"volatile",content:reminder,orderIndex:Number.MAX_VALUE});
  }
  return {slots,blocks,note:direction ? {...note,id:direction.id,zone} : undefined,closingCraftReminder:{enabled,roles}};
}
