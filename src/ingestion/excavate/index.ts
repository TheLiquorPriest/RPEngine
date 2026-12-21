// CORE §§4.2, 5 and 10.1. Structural excavation never infers attendance
// from a mention. A reported message and its spin are separate from the event.
import { batch, type ModelExtractor } from "../model";
import { compileMacro } from "../../macros/parser/cache";
import { kernelValidators } from "../../kernel/types";
import { StatCompiler } from "../stage1/mechanics";
import { Identity, IntakeError, type Chunk, type Extraction, type Fields,
  type Proposal, type RumorTransmissionGraph } from "../stage1/model";

function aliases(raw:unknown) {
  return (Array.isArray(raw) ? raw : Identity.people(raw)).map(a=>{
    const alias=typeof a==="string" ? {alias:a,kind:"nickname",knownByScope:"public"} : a;
    if (!kernelValidators.eraAlias.check(alias)) IntakeError.invalid("Check the alias and its era.");
    return alias;
  });
}
function safeLiteral(s:string,chat:boolean) {
  return compileMacro(chat ? s.replace(/\*\*[\s\S]*?\*\*/g,""):s).nodes.flatMap(n=>n.kind==="text" ? [n.value]:[]).join("")
    .replace(/<\/?font\b[^>]*>/gi,"").trim();
}
function rumor(d:Fields,chat:boolean):RumorTransmissionGraph {
  const {from,to,hops=1}=d;
  const message=safeLiteral(d.message ?? d.text ?? "",chat), spin=safeLiteral(d.spin ?? "",chat);
  if (!from || !to || !message || !Number.isSafeInteger(hops) || hops<1) IntakeError.invalid("Check the reported message and its speakers.");
  return {from,to,hops,message,spin};
}
function excavate(chunk:Chunk,extra:Extraction) {
  const {converted:d,citation,authority}=chunk;
  const out:Proposal[]=[];
  const add=(kind:Proposal["kind"],payload:Fields,other:Partial<Proposal>={})=>{
    out.push({kind,payload,citation,authority,...other});
  };
  const ids=new Map<string,string>();
  const people=new Map<string,Fields>();
  function person(name:string,actorId?:string,other:Fields={}) {
    const id=actorId ?? ids.get(name) ?? Identity.key(name);
    ids.set(name,id);
    people.set(id,{...people.get(id),name,entityId:id,...other});
    return id;
  }
  const place=(name:string)=>add("place",{name,entityId:Identity.key(name)});
  const mechanics=(row:Fields)=>{
    const stats=StatCompiler.map(row);
    add("mechanics",stats,{actorId:stats.entityId});
  };
  if (d.stats) mechanics(d.stats);
  for (const stat of extra.stats ?? []) mechanics(stat);
  for (const f of d.fields ?? []) add("field",f);
  if (d.guidance) {
    for (const page of d.guidance) add("guidance",page);
    for (const opening of d.openings) add("opening",opening);
    return out;
  }
  if (d.article) add("wiki",d.article);
  if (d.name) {
    const id=person(d.name,d.actorId,{aliases:aliases(d.card?.aliases ?? d.aliases),
      speakerColor:d.card?.speakerColor ?? d.speakerColor,dossier:d.card?.dossier});
    if (d.card) {
      for (const [i,g] of (d.card.greetings ?? []).entries())
        add("opening",{label:d.name+" "+(i+1),modePreset:"play",proseTemplate:g.template,sortOrder:i,actorId:id});
      if (d.card.dossier) add("wiki",{slug:"cast-"+id,title:d.name,markdownTemplate:d.card.dossier,
        entityId:id,collectionId:"cast",collectionTitle:"Cast"});
    }
  }
  for (const p of extra.people ?? []) person(p.name,p.actorId,{aliases:aliases(p.aliases)});
  for (const name of extra.places ?? []) place(name);
  const events=extra.events ?? [];
  const witnesses=new Set<string>();
  const identify=(name:string)=>ids.get(name) ?? (people.has(name) ? name:person(name));
  const attend=(name:string)=>witnesses.add(identify(name));
  for (const name of [...d.witnesses ?? [],...d.explicitAttendance ? []:extra.witnesses ?? []]) attend(name);
  let location=d.place,cause=d.causedBySceneId;
  const rumors:RumorTransmissionGraph[]=[...d.rumors ?? [],...extra.rumors ?? []].map(r=>rumor(r,d.chat));
  const claims:NonNullable<Extraction["claims"]>=[...d.claims ?? [],...extra.claims ?? []];
  const spans=new Map<object,Chunk["citation"]>();
  let start=0;
  const threads:string[]=[...d.openThreads ?? [],...extra.openThreads ?? []];
  const unknowns:string[]=[...d.protectedUnknowns ?? [],...extra.protectedUnknowns ?? []];
  const narrative:string[]=[];
  if (!d.article && !d.stats && !d.card) for (const raw of String(d.literal ?? "").split(/\r?\n/)) {
    const line=raw.replace(/^\s*(?:[#>-]+\s*|\*(?!\*)\s+)?/,"").trim();
    if (!line) continue;
    const tag=line.match(/^(present|attendance|witnesses|cast|character|person|place|location|scene|rumou?r|claim|fact|canon|promise|open thread|thread|horizon|protected unknown|unknown|stats?|cause)\s*:\s*(.+)$/i);
    const field=tag?.[1].toLowerCase(), value=tag?.[2] ?? line;
    if (field==="present" || field==="attendance" || field==="witnesses") {
      if (!d.explicitAttendance) Identity.people(value).forEach(attend);
    }
    else if (field==="cast" || field==="person" || field==="character") {
      const [name,...aka]=value.split(/\s+(?:aka|alias(?:es)?[:=]?)\s+|\s*\|\s*/i);
      person(name,undefined,{aliases:aliases(aka.flatMap(Identity.people))});
    } else if (field==="place" || field==="location") location=value;
    else if (field==="promise" || field==="thread" || field==="open thread" || field==="horizon") threads.push(value);
    else if (field==="protected unknown" || field==="unknown") unknowns.push(value);
    else if (field==="stats" || field==="stat") {
      let row;
      try { row=JSON.parse(value); } catch { return IntakeError.invalid("Check the JSON in the stat block."); }
      if (!row || typeof row!=="object" || Array.isArray(row)) IntakeError.invalid("Supply a stat block.");
      mechanics(row);
    }
    else {
      const report=value.match(/^(.+?)\s+(?:told|->|→)\s+([^:]+):\s*(.+?)(?:\s*\|\s*(?:spin:?\s*)?(.+))?$/i);
      const fact=value.match(/^(.+?)\s*(?:=|\bis\b|\bwas\b|:)\s*(.+?)\.?$/i);
      if (report) rumors.push(rumor({from:report[1],to:report[2],message:report[3],spin:report[4]},d.chat));
      else if (field==="cause") cause=value;
      else if (["claim","fact","canon"].includes(field ?? "") || fact && !field && !d.name &&
          (authority==="authoritative_canon" || authority==="unreliable_testimony")) {
        const claim={subject:fact?.[1] ?? value,value:fact?.[2] ?? value,actorId:d.actorId};
        claims.push(claim);
        if (chunk.kind==="novels") {
          const pos=chunk.passage.indexOf(line,start);
          if (pos>=0) {
            const left=citation.byteRange[0]+Buffer.byteLength(chunk.passage.slice(0,pos));
            spans.set(claim,{...citation,byteRange:[left,left+Buffer.byteLength(line)]});
            start=pos+line.length;
          }
        }
      } else if (field!=="scene") narrative.push(line);
    }
  }
  for (const subject of unknowns) add("unknown",{subject},{subject,value:"?"});
  for (const text of threads) add("thread",{text});
  for (const claim of claims) {
    const actorId=claim.actorId ?? d.actorId ?? (d.name && ids.get(d.name));
    add("claim",{...claim,text:claim.subject+" = "+claim.value,actorId},{actorId,subject:claim.subject,
      value:claim.value,citation:spans.get(claim) ?? citation,
      severity:claim.severity ?? (authority==="unreliable_testimony" ? "soft":"none")});
  }
  if (location) place(location);
  for (const r of rumors) {
    r.from=identify(r.from);
    r.to=identify(r.to);
  }
  const text=narrative.join("\n");
  if (text && authority==="unreliable_testimony") {
    add("claim",{text,actorId:d.actorId},{actorId:d.actorId,subject:text,value:text,severity:"soft"});
  } else if (events.length && !d.stats && !d.card && !d.article) {
    const eventIds=new Set(events.map(e=>e.sceneId));
    if (eventIds.size!==events.length || [...extra.attendanceGraph ?? [],...extra.rumorTransmissionGraph ?? []]
      .some(edge=>!eventIds.has(edge.sceneId))) IntakeError.invalid("An attendance record needs a unique event.");
    for (const event of events) {
      const roster=extra.attendanceGraph?.find(a=>a.sceneId===event.sceneId);
      const present=d.explicitAttendance ? [...witnesses]:roster ? roster.witnesses.map(identify):events.length===1 ? [...witnesses]:[];
      const reports=(extra.rumorTransmissionGraph ?? []).filter(a=>a.sceneId===event.sceneId).map(a=>{
        const report=rumor(a,d.chat);
        return {...report,from:identify(report.from),to:identify(report.to)};
      });
      if (event===events[0]) reports.push(...rumors);
      if (event.place) place(event.place);
      add("scene",{chat:d.chat,text:safeLiteral(event.text,d.chat),place:event.place ?? location,clockMs:event.clockMs ?? d.clockMs ?? chunk.ordinal,
        sourceSceneId:event.sceneId,causedBySceneId:event.causedBySceneId ?? cause,witnesses:[...new Set(present)],rumors:reports},
        {dependents:present.length+reports.length});
    }
  } else if (text || rumors.length) {
    add("scene",{chat:d.chat,text,place:location,clockMs:d.clockMs ?? chunk.ordinal,sourceSceneId:d.sceneId ?? citation.chapterOrMsg,
      causedBySceneId:cause,witnesses:[...witnesses],rumors},{dependents:witnesses.size+rumors.length});
  } else if (cause!=null) {
    add("claim",{text:String(cause)},{subject:"cause:"+cause,value:String(cause),severity:"causal_break"});
  }
  if (!d.article && !d.card && authority!=="unreliable_testimony" && (d.secret || d.outlets?.length || d.record)) {
    const outlet=d.outlets?.[0];
    const markdownTemplate=d.record || outlet ? d.template:compileMacro(d.template).nodes.flatMap(n=>
      n.kind==="secret" ? [d.template.slice(n.start,n.end)]:[]).join("\n");
    add("wiki",{slug:"entry-"+citation.sourceId+"-"+chunk.ordinal,title:citation.chapterOrMsg,markdownTemplate,
      collectionId:outlet ? Identity.key(outlet):citation.sourceId,promptSlot:outlet ? "OUTLET:"+outlet:"ACTIVE_CANON"});
  }
  for (const [actorId,p] of people) add("person",p,{actorId});
  return out;
}

export class Excavation {
  static async batch(jobId:string,rows:Chunk[],signal:AbortSignal,model?:ModelExtractor) {
    return await batch(rows,signal,async (chunk,s)=>{
      const extra=model && !chunk.converted.guidance ? await model.excavate(chunk,jobId+":chunk:"+chunk.ordinal,s) : {};
      return excavate(chunk,extra);
    });
  }
}
