// UX §13.6 and API §13.1. Default to perceived evidence. Private reads
// exist only in the keyed complete view and are cancelled when it closes.
import { useState } from "preact/hooks";
import type { CastBeliefRevision as Belief, CastSeatConfig, CharacterGender, Tier1WorkingSlot, Tier3GrowthProposal } from "../../kernel/types";
import { genderLabel } from "../components/Gender";
import { usePages, PageButtons } from "../workshop/state";
import { enc, query, type Person, type Page } from "./client";
import { human, title, Status, useStage, useStageRead } from "./state";
import { WhoKnows, type Evidence, type Memory } from "./EpistemicInspector";

type Relationship={summary:string;trust:number;affection:number;leverage:string};
type PublicMind={
  actorId:string;asOfStateSeq:number;identity:{displayName:string;gender?:CharacterGender};
  subjectiveRelationships:Relationship[];sharedMemories:{memoryId:string;subjectiveText:string}[];nextCursor:string|null;
};
type FullMind={
  actorId:string;asOfStateSeq:number;livedElapsedMs:number;
  identity:{displayName:string;gender?:CharacterGender;voiceFingerprint:string;persona?:CastSeatConfig["playerPersona"];
    presence:{locationBreadcrumb:{name:string}[];seatTier:string;carriedItems:{name:string}[]}};
  activeMind:{tier1Slots:Tier1WorkingSlot[];pendingGrowthProposals:Tier3GrowthProposal[];tier3Summary:string};
  subjectiveRelationships:Record<string,Relationship>;
  knowledge:{grounded:Belief[];believesWronglyWarped:Belief[];rumor:Belief[];blindTo:string[];nextCursor:string|null};
  livedMemories:{items:Memory[];nextCursor:string|null;pendingSensoryCount:number;privateDesk:{docPath:string;bytes:number}[]};
};
type Dossier=PublicMind|FullMind;
// UX §14.2. This is accumulated duration across realities, independent of
// any calendar. Preserve sub-hour time when recalibrating whole units.
const hour=3_600_000,day=24*hour,year=365*day;
export function LivedTime({elapsed,root,head}:{elapsed:number;root?:string;head?:number}) {
  const {veilOpen,readOnly,save,busy}=useStage();
  const realities=useStageRead<Page<unknown>>(elapsed===0 ? "realities?limit=2" : undefined);
  const [draft,edit]=useState<{years:string;days:string;hours:string;rest:number;head:number}>();
  if (!elapsed && !draft && (realities.data?.items.length ?? 0)<2)
    return realities.error ? <Status read={realities} label="Lived Time"/> : null;
  const units={years:Math.floor(elapsed/year),days:Math.floor(elapsed%year/day),hours:Math.floor(elapsed%day/hour)};
  const total=draft && (+draft.years*year + +draft.days*day + +draft.hours*hour + draft.rest);
  return <section class="stack">
    <h4>Lived Time</h4>
    <span>{Object.entries(units).map(([unit,n])=>n+" "+(n===1 ? unit.slice(0,-1) : unit)).join(" · ")}
      {elapsed>0 && elapsed<hour && " (under an hour)"}</span>
    {root && head!=null && veilOpen && !readOnly && (draft ?
      <form class="stack" onSubmit={async e=>{
        e.preventDefault();
        if (head===draft.head && Number.isSafeInteger(total) && await save(root+"/settings",{livedElapsedMs:total,expectedHeadSeq:draft.head},
          "Lived time updated ✓","PATCH")) edit(undefined);
      }}>
        <div class="row">{(["years","days","hours"] as const).map(unit=>
          <label key={unit}>{title(unit)}<input type="number" min="0" step="1" required disabled={busy}
            value={draft[unit]} onInput={e=>edit({...draft,[unit]:e.currentTarget.value})}/></label>)}</div>
        <small>One year is 365 days. Minutes and seconds stay unchanged.</small>
        {head!==draft.head && <small role="alert">Lived time may have changed. Cancel to review the latest baseline.</small>}
        <div class="row"><button class="primary" disabled={busy || head!==draft.head || !Number.isSafeInteger(total)}>Save</button>
          <button type="button" disabled={busy} onClick={()=>edit(undefined)}>Cancel</button></div>
      </form> :
      <button disabled={busy} onClick={()=>edit({years:String(units.years),days:String(units.days),
        hours:String(units.hours),rest:elapsed%hour,head})}>Edit lived time</button>)}
  </section>;
}
type Self=Pick<CastSeatConfig["geologicalSelf"],"ideal"|"coreConvictions"|"scarsAndTraumas"|"instinctiveReflexes">;
const disposition=["Firsthand Witnessed","Told","Suspects","Believes False Version","Unaware"];
function bucket(claim:Belief) {
  if (claim.stance==="deceived" || claim.stance==="rationalizing" || claim.retconDisposition==="permitted_character_error" ||
    claim.divergenceNote || claim.warpedFromBeliefRevId) return 3;
  if (claim.stance!=="certain") return 2;
  if (claim.epistemicMode==="firsthand") return 0;
  if (["hearsay","testimony"].includes(claim.epistemicMode)) return 1;
  return 2;
}
function Lines({text}:{text?:string}) {
  return <>{text?.split(/\s+·\s+|\n{2,}/).map(line=><p class="st-prose">{line}</p>)}</>;
}
function Knowledge({data}:{data:FullMind}) {
  const {knowledge:k,livedMemories}=data;
  const groups=disposition.map(()=>[] as {text:string;fact?:Evidence}[]);
  for (const b of [...k.grounded,...k.rumor,...k.believesWronglyWarped]) {
    groups[bucket(b)].push({text:b.claimMd,fact:b.subjectKind==="wiki" ?
      {wikiSlug:b.subjectId.replace(/^wiki:/,"")} : {claimId:b.rootClaimId ?? b.beliefRevId}});
  }
  for (const m of livedMemories.items) {
    const p=m.provenance;
    const group=p.fidelityState==="warped" ? 3 : p.epistemicChain.mode==="firsthand" ? 0 :
      p.epistemicChain.mode==="heard" ? 1 : 2;
    const receipt=p.sourceReceiptIds[0];
    groups[group].push({text:m.subjectiveText,fact:receipt ? {receiptId:receipt} : undefined});
  }
  for (const ref of k.blindTo) {
    const slug=ref.startsWith("wiki:") && ref.slice(5);
    groups[4].push({text:slug ? human(slug,"Protected entry") : "Protected information",
      fact:slug ? {wikiSlug:slug} : undefined});
  }
  return <>{groups.map((rows,i)=><section key={i}>
    <h4>{disposition[i]}</h4>
    {rows.length ? rows.map(row=><article><Lines text={row.text}/>
      {row.fact && <WhoKnows key={JSON.stringify(row.fact)} fact={row.fact}/>}</article>) : <small>None recorded on this page.</small>}
  </section>)}</>;
}

type Zone="z0"|"z1"|"z2"|"z3";
const zones:Record<Zone,string>={z0:"Static",z1:"Session",z2:"Scene",z3:"Current Turn"};
const checks={fourthWallHits:"Fourth-wall hits",unexpandedMacros:"Unexpanded macros",foreignPersonaHits:"Foreign persona hits"};
type Preview={zones:Record<Zone,{tokens:number;percentage:number}>;totalTokens:number;
  activated?:{slug?:string;title?:string;tokens?:number;reason?:string}[];
  remembered?:{memoryId?:string;summary?:string;title?:string;tokens?:number}[];
  dropped?:{slug?:string;title?:string;reason?:string}[];
  withheldItems?:{slug?:string;title?:string;reason?:string}[];
  sections:{"cast-stakes"?:string;"z3.beat.0"?:string};membraneAudit?:Partial<Record<keyof typeof checks,string[]>>};
const reasons=new Map([
  ["inline_budget","Outside the context budget"],["outlet_only","Available through an outlet only"],
  ["inclusion_group","Another entry in this group was chosen"],["cooldown","Used too recently"],
  ["probability","Skipped by the chance rule"],["continuity_retcon","Replaced by a continuity change"],
  ["protected_mystery","Protected mystery"],["curtain","Hidden from this character"],
  ["epistemic_ceiling","Outside this character’s knowledge"],["trigger_miss","No matching trigger"],
]);
function ContextDisclosure({activated,remembered,dropped,withheldItems}:Preview) {
  const [open,expand]=useState(false);
  if (!activated && !remembered && !dropped && !withheldItems) return null;
  const active=(activated?.length ?? 0)+(remembered?.length ?? 0);
  const filtered=(dropped?.length ?? 0)+(withheldItems?.length ?? 0);
  function group(label:string,items?:{title?:string;slug?:string;summary?:string;tokens?:number;reason?:string}[]) {
    if (!items?.length) return null;
    return <section class="stack"><h4>{label}</h4>
      {items.map((item,i)=>{
        const fallback=label==="Remembered" ? "Memory" : "World Book entry";
        const name=item.title || item.summary || (item.slug && title(item.slug));
        return <article key={i}>
          <strong>{human(name,fallback)}</strong>
          {item.tokens!=null && <small> · {item.tokens.toLocaleString()} tokens</small>}
          {item.reason && <p>{reasons.get(item.reason) ?? title(item.reason)}</p>}
        </article>;
      })}
    </section>;
  }
  return <details onToggle={e=>expand(e.currentTarget.open)}>
    <summary>Activated &amp; filtered context ({active} active · {filtered} filtered)</summary>
    {open && <div class="stack">
      {group("Activated",activated)}{group("Remembered",remembered)}
      {group("Dropped",dropped)}{group("Withheld",withheldItems)}
      {!active && !filtered && <small>No matching context.</small>}
    </div>}
  </details>;
}
function Waking({root}:{root:string}) {
  const read=useStageRead<Preview>(root+"/waking-context-preview?peek=true");
  const p=read.data;
  if (!p) return <Status read={read} label="Waking Context Preview"/>;
  const keys=Object.keys(zones) as Zone[],audit=Object.keys(checks) as (keyof typeof checks)[];
  const clean=audit.every(k=>Array.isArray(p.membraneAudit?.[k]) && p.membraneAudit[k]!.length===0);
  return <section class="st-panel stack">
    <h3>Waking Context Preview</h3>
    <strong>{p.totalTokens.toLocaleString()} tokens</strong>
    <div class="mind-ratio" aria-hidden="true">{keys.map(k=><span style={{width:(p.zones[k]?.percentage ?? 0)+"%"}}/>)}</div>
    <div class="mind-zones">{keys.map(k=><div key={k}><strong>{zones[k]}</strong>
      <small>{p.zones[k] ? p.zones[k].tokens.toLocaleString()+" ("+p.zones[k].percentage.toFixed(1)+"%)" : "Unavailable"}</small></div>)}</div>
    <div class="mind-audit" role="status" aria-busy={read.pending}>
      <div class="row">
        <strong data-tone={clean ? "pos" : "warn"}>{clean ? "✓ No leaks found" : "▲ Preview withheld"}</strong>
        <button disabled={read.pending} onClick={read.refresh}>{read.pending ? "Checking…" : "Retry"}</button>
      </div>
      <dl>{audit.map(k=>{
        const hits=p.membraneAudit?.[k];
        return <><dt>{checks[k]}</dt><dd>{Array.isArray(hits) ? hits.length : "Unavailable"}</dd></>;
      })}</dl>
    </div>
    {clean && <>
      <h4>Current stakes</h4><Lines text={p.sections["cast-stakes"] || "No stakes supplied."}/>
      <h4>Arrival</h4><Lines text={p.sections["z3.beat.0"] || "No arrival supplied."}/>
      <ContextDisclosure {...p}/>
    </>}
  </section>;
}

function Contents({actorId,complete,people}:{actorId:string;complete:boolean;people:readonly Person[]}) {
  const {go,asOfTurnSeq,asOfStateSeq,readOnly}=useStage();
  const at=asOfTurnSeq!=null ? asOfStateSeq : undefined;
  const memories=usePages(),claims=usePages();
  const [q,search]=useState("");
  const root="cast/"+enc(actorId);
  const read=useStageRead<Dossier>(query(root+"/mind-dossier",{peek:complete ? "true" : undefined,
    asOfStateSeq:at,asOfTurnSeq:at==null ? asOfTurnSeq : undefined,
    cursor:memories.cursor,knowledgeCursor:claims.cursor,q:q.trim() || undefined,limit:20}),undefined,q ? 200 : 0);
  const d=read.data;
  const filter=complete && <input type="search" aria-label="Search memories and knowledge" placeholder="Search memories and knowledge"
    value={q} onInput={e=>{search(e.currentTarget.value);memories.reset();claims.reset();}}/>;
  if (!d) return <>{filter}<Status read={read} label="Mind dossier"/></>;
  if (d.actorId!==actorId || complete!==("activeMind" in d) || at!=null && d.asOfStateSeq!==at)
    return <p role="alert">This view changed. <button onClick={read.refresh}>Retry</button></p>;
  const full="activeMind" in d ? d : undefined;
  const identity=full?.identity,now=full?.activeMind;
  const gender=d.identity.gender ?? people.find(person=>person.entityId===actorId)?.gender;
  let self:Partial<Self>|undefined;
  if (now) {
    try {self=JSON.parse(now.tier3Summary);}
    catch {return <p role="alert">The character summary could not be read. <button onClick={read.refresh}>Retry</button></p>;}
  }
  const edges=Object.entries(d.subjectiveRelationships);
  const desk=full?.livedMemories.privateDesk.filter(doc=>doc.docPath!=="migration/v4.json") ?? [];
  return <>
    {filter}<h2>{human(d.identity.displayName)}</h2>
    <section class="st-panel stack"><h3>{full ? "1. Identity, Voice & Presence" : "Known identity"}</h3>
      <strong>{human(d.identity.displayName)}</strong>
      {gender && <p>Gender · {genderLabel(gender)}</p>}
      {identity && <>
        <Lines text={identity.persona?.observableIdentity}/>
        <h4>Voice</h4><Lines text={identity.voiceFingerprint || "No voice recorded."}/>
        <h4>Presence</h4>
        <p>{identity.presence.locationBreadcrumb.map(h=>human(h.name)).join(" → ") || "Location unknown"}</p>
        {full && <LivedTime elapsed={full.livedElapsedMs} root={root} head={full.asOfStateSeq}/>}
        {identity.presence.carriedItems.map(i=><p>{human(i.name)}</p>)}
        {identity.persona?.privateBackstory && <details><summary>Private background</summary>
          <Lines text={identity.persona.privateBackstory}/></details>}
      </>}
    </section>
    {now && <section class="st-panel stack"><h3>2. Active Mind &amp; Trajectory</h3>
      {now.tier1Slots.length ? now.tier1Slots.map(s=><article key={s.slotId}><strong>{title(s.kind)}</strong>
        <Lines text={s.text}/></article>) : <small>No active stakes recorded.</small>}
      {self?.ideal && <Lines text={self.ideal}/>}
      {(["coreConvictions","scarsAndTraumas","instinctiveReflexes"] as const).map(k=>!!self?.[k]?.length &&
        <article><h4>{title(k)}</h4>{self[k]?.map(text=><Lines text={text}/>)}</article>)}
      {now.pendingGrowthProposals.map(p=><article><strong>{title(p.field)}</strong><Lines text={p.proposedText}/></article>)}
    </section>}
    <section class="st-panel stack"><h3>{full ? "3. Subjective Relationships" : "Your relationship"}</h3>
      {edges.length ? edges.map(([id,edge])=>{
        const name=people.find(p=>p.entityId===id)?.canonicalName;
        return <article key={id}>
          {full && <button onClick={()=>go("cast",id)}>{human(name,"Open related character")} →</button>}
          <Lines text={edge.summary}/>
          <dl><dt>Trust</dt><dd>{edge.trust}</dd><dt>Affection</dt><dd>{edge.affection}</dd>
            {edge.leverage && <><dt>Leverage</dt><dd>{edge.leverage}</dd></>}</dl>
        </article>;
      }) : <p>No known relationships.</p>}
    </section>
    {full && <section class="st-panel stack"><h3>4. Knowledge, Secrets &amp; Blind Spots</h3>
      <Knowledge data={full}/><PageButtons {...claims} next={full.knowledge.nextCursor}/>
    </section>}
    <section class="st-panel stack"><h3>{full ? "5. Lived Memories & Clean Private Desk" : "Shared memories"}</h3>
      {!!full?.livedMemories.pendingSensoryCount && <small>{full.livedMemories.pendingSensoryCount} impressions awaiting memory.</small>}
      {("sharedMemories" in d ? d.sharedMemories : d.livedMemories.items).map(m=><Lines key={m.memoryId} text={m.subjectiveText}/>)}
      {!("sharedMemories" in d ? d.sharedMemories : d.livedMemories.items).length && <p>No memories here yet.</p>}
      <PageButtons {...memories} next={"sharedMemories" in d ? d.nextCursor : d.livedMemories.nextCursor}/>
      {full && <><h4>Private Desk</h4>
        {desk.map(doc=>
          <article><strong>{human(doc.docPath,"Private note")}</strong> <small>{doc.bytes.toLocaleString()} bytes</small></article>)}
        {!desk.length && <small>No private notes.</small>}</>}
    </section>
    {full && !readOnly && <Waking root={root}/>}
  </>;
}

export function CastMindDossier({actorId,people}:{actorId:string;people:readonly Person[]}) {
  const {veilOpen,principalKind,readOnly,asOfTurnSeq}=useStage();
  const [peek,set]=useState(false);
  const owner=principalKind==="owner";
  const complete=owner && (readOnly ? asOfTurnSeq!=null && !!veilOpen : !!veilOpen || peek);
  return <section class="mind-dossier stack">
    <header class="row"><strong>{complete ? "Complete Mind" : "As you know them"}</strong>
      {owner && !readOnly && !veilOpen && <button aria-pressed={peek} onClick={()=>set(!peek)}>{peek ? "Return to POV" : "Peek Complete Mind"}</button>}
    </header>
    <Contents key={String(complete)} {...{actorId,people,complete}}/>
  </section>;
}
