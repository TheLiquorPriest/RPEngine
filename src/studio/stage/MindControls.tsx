// UX §6.4 and API §5. Distinguish a present stance from its source testimony.
import { useState } from "preact/hooks";
import type { CastBeliefRevision as Claim } from "../../kernel/types";
import { Dialog } from "../components";
import { castInk, clampSpeakerColorOklch, PALETTES, type Voice } from "../tokens";
import { usePages,PageButtons,useRead, ReadStatus } from "../workshop/state";
import { enc, query, type Page, type StageClient } from "./client";
import { human, title, useStage, useStageRead, Status } from "./state";

type Subject={root:string;head:number;actorId:string};
interface Collision {
  actorId:string;displayName:string;tier:string;inCurrentScene:boolean;deltaE:number;
}
type ColorCheck={ok:boolean;minDeltaE:number;thresholdPrincipal:15;thresholdSupporting:8;collisions:Collision[]};
export function Swatch({actorId,speakerColor,save,busy,surfaceVoice,client,checkPath,epoch}:{
  actorId:string; speakerColor?:string; save(hex:string):void; busy:boolean; surfaceVoice?:Voice;
  client:Pick<StageClient,"write">; checkPath:string; epoch:number;
}) {
  const [draft,set]=useState("");
  const active=surfaceVoice ?? (typeof document==="undefined" ? undefined : document.querySelector<HTMLElement>(".studio[data-voice], [data-voice]")?.dataset.voice);
  const palette=active && Object.hasOwn(PALETTES,active) ? PALETTES[active as keyof typeof PALETTES] : PALETTES.parchment;
  const color=draft || castInk(speakerColor) || palette.light["--accent"];
  const check=useRead(async signal=>draft ? client.write<ColorCheck>(checkPath,
    {actorId,candidateHex:draft},signal) : undefined,[client,checkPath,draft,actorId,epoch],draft ? 180 : 0);
  const threshold=(c:Collision)=>c.inCurrentScene || c.tier==="principal" ? 15 : 8;
  const similar=check.data?.collisions.filter(c=>c.actorId!==actorId && c.deltaE<threshold(c))
    .sort((a,b)=>a.deltaE-b.deltaE)[0];
  const invalid=check.data && !check.data.ok && !check.data.collisions.length;
  return <fieldset class="stack"><legend>Dialogue color</legend>
    <div class="row"><label>Speaker swatch<input type="color" disabled={busy} value={color} onInput={e=>set(e.currentTarget.value)}/></label>
      {(["light","dark"] as const).map(mode=>{
        const background=palette[mode]["--bg-canvas"];
        return <p class="st-panel" style={{background,color:clampSpeakerColorOklch(color,background)}}>{title(mode)} · “Listen to the rain.”</p>;
      })}
      {draft && !check.data && <ReadStatus label="World color check" {...check}/>}
      {similar && <p role="status" data-tone="warn">▲ Close to {human(similar.displayName)} with ΔE {similar.deltaE.toFixed(1)}
        {" "}below {threshold(similar)} for {similar.inCurrentScene ? "this scene" : title(similar.tier)}.</p>}
      {invalid && <p role="alert">The color check did not approve this swatch. Choose another color.</p>}
      <button disabled={busy || !draft || !check.data || invalid} onClick={()=>save(color)}>Apply color</button>
    </div>
  </fieldset>;
}

type Impact={episode:{summaryMd:string};solelySupportedBeliefs:Claim[];multiSourceBeliefs:Claim[];
  scarsAndDeskNotes:{text:string;id:string}[];peerHearsayEchoes:{summaryMd:string;episodeId:string}[]};
export function Strike({subject,episodeId,close}:{subject:Subject;episodeId:string;close():void}) {
  const {client,path,save,busy}=useStage(),root=subject.root+"/episodes/"+enc(episodeId);
  const [head]=useState(subject.head);
  const read=useRead(signal=>client.write<Impact>(path(root+"/strike-preview"),{asOfStateSeq:head},signal),[root,client,head]);
  const [choices,set]=useState<Record<string,string>>({}),[notes,remove]=useState<string[]>([]),[peers,cascade]=useState<string[]>([]);
  const toggle=(list:string[],id:string)=>list.includes(id) ? list.filter(v=>v!==id) : [...list,id];
  const data=read.data;
  return <Dialog title="Causal Impact Triage · $0 preview" close={close} busy={busy}>
    {!data ? <ReadStatus label="Affected memories" {...read}/> : <div class="stack">
      <p>{data.episode.summaryMd}</p>
      <h3>Solely Supported Beliefs ({data.solelySupportedBeliefs.length})</h3>
      <small>These revert to the previous supported belief or clear automatically.</small>
      {data.solelySupportedBeliefs.map(b=><p>{b.claimMd}</p>)}
      <h3>Multi-Source / Inferred Beliefs ({data.multiSourceBeliefs.length})</h3>
      {data.multiSourceBeliefs.map(b=><label>{b.claimMd}
        <select value={choices[b.beliefRevId] ?? "keep"} onChange={e=>set({...choices,[b.beliefRevId]:e.currentTarget.value})}>
          <option value="keep">Keep</option><option value="clear">Also strike</option>
          <option value="downgrade_confidence">Keep as hunch</option><option value="mark_disputed">Mark disputed</option>
          <option value="queue_keeper_rewrite">Queue background Keeper rewrite ($)</option>
        </select></label>)}
      <h3>Scars &amp; Private Desk Notes ({data.scarsAndDeskNotes.length})</h3>
      {data.scarsAndDeskNotes.map(n=><label><input type="checkbox" checked={notes.includes(n.id)}
        onChange={()=>remove(toggle(notes,n.id))}/> Remove · {n.text}</label>)}
      <h3>Peer Hearsay &amp; Co-Witnesses ({data.peerHearsayEchoes.length})</h3>
      {data.peerHearsayEchoes.map(n=><label><input type="checkbox" checked={peers.includes(n.episodeId)}
        onChange={()=>cascade(toggle(peers,n.episodeId))}/> Also strike · {n.summaryMd}</label>)}
      <button disabled={busy || subject.head!==head} onClick={async()=>{
        if (await save(root+"/strike",{expectedHeadSeq:head,beliefChoices:choices,cascadeEpisodeIds:peers,removeNoteIds:notes},
          "Memory struck")) close();
      }}>Strike source memory</button>
      {head!==subject.head && <p role="alert">The scene changed. Reopen the preview before deciding.</p>}
    </div>}
  </Dialog>;
}

function ClaimRow({b,subject}:{b:Claim;subject:Subject}) {
  const {busy,save,veilOpen}=useStage(),[text,edit]=useState<string>(),[stance,choose]=useState(b.stance);
  const [episode,inspect]=useState("");
  return <article class="st-panel stack">
    <div class="row"><span class="pill">{title(b.subjectKind)}</span><span class="pill">{title(b.claimFacet)}</span>{(veilOpen || b.stance!=="deceived") && title(b.stance)}</div>
    {text==null ? <><p>{b.claimMd}</p>{veilOpen && <button disabled={busy} onClick={()=>edit(b.claimMd)}>Edit What They Believe</button>}</> :
      <><textarea aria-label="Belief" value={text} onInput={e=>edit(e.currentTarget.value)}/>
        <select aria-label="Stance" value={stance} onChange={e=>choose(e.currentTarget.value as Claim["stance"])}>
          {["certain","suspects","rationalizing","doubts","dismisses","deceived"].map(v=><option value={v}>{title(v)}</option>)}
        </select>
        <button disabled={busy || !text.trim()} onClick={async()=>{
          if (await save(subject.root+"/beliefs",{expectedHeadSeq:subject.head,subjectKind:b.subjectKind,subjectId:b.subjectId,
            claimFacet:b.claimFacet,claimMd:text,stance,epistemicMode:"authored_stance",supportingEpisodeIds:b.supportingEpisodeIds},
          "Belief updated","PATCH")) edit(undefined);
        }}>Save belief</button><button onClick={()=>edit(undefined)}>Cancel</button></>}
    {veilOpen && !!b.supportingEpisodeIds?.length && <details><summary>Source memories</summary>
      {b.supportingEpisodeIds.map((id,i)=><button disabled={busy} onClick={()=>inspect(id)}>Strike / Edit Source Memory {i+1}</button>)}
    </details>}
    {episode && <Strike subject={subject} episodeId={episode} close={()=>inspect("")}/>}
  </article>;
}

export function Claims({subject}:{subject:Subject}) {
  const [q,find]=useState(""),[kind,select]=useState("");
  const pages=usePages(),shared=usePages();
  const {worldId,branchId}=useStage();
  const list=useStageRead<Page<Claim> & {sharedWiki?:{slug:string;title:string;scopeKind:string;overriddenByPersonalBelief?:boolean}[];
    sharedWikiNextCursor?:string|null}>(query(subject.root+"/beliefs",{q:q.trim(),subjectKind:kind,limit:25,
    asOfStateSeq:subject.head,cursor:pages.cursor,sharedWikiCursor:shared.cursor}),undefined,q ? 180 : 0);
  const {veilOpen}=useStage();
  const groups=["Grounded","Believes Wrongly / Warped","Rumor / Unconfirmed"];
  const group=(b:Claim)=>b.divergenceNote || b.stance==="deceived" || b.warpedFromBeliefRevId ? 1 :
    b.stance!=="certain" || ["hearsay","dreamed","inferred"].includes(b.epistemicMode) ? 2 : 0;
  return <section class="stack">
    <div class="row"><input type="search" value={q} aria-label="Search beliefs" onInput={e=>{find(e.currentTarget.value);pages.reset();shared.reset();}}/>
      <select aria-label="Subject kind" value={kind} onChange={e=>{select(e.currentTarget.value);pages.reset();shared.reset();}}>
        <option value="">All subjects</option>
        {["person","collective","place","item","wiki"].map(v=><option value={v}>{title(v)}</option>)}
      </select>
    </div>
    {!list.data ? <Status read={list} label="Beliefs"/> : groups.map((g,i)=> (veilOpen || i!==1) && <section class="stack">
      <h3>{g} {veilOpen && i===1 && <small class="pill">Dramatic Irony</small>}</h3>
      {list.data!.items.filter(b=>group(b)===i).map(b=><ClaimRow key={b.beliefRevId} b={b} subject={subject}/>)}
    </section>)}
    <PageButtons {...pages} next={list.data?.nextCursor ?? null}/>
    {list.data?.sharedWiki && <section class="stack">
      <h3>Shared &amp; Faction Belief</h3>
      {list.data.sharedWiki.map(row=><div class="row"><a href={"#/w/"+enc(worldId)+"/b/"+enc(branchId)+"/world/wiki/"+enc(row.slug)}>
        {human(row.title)}</a><span class="pill">{title(row.scopeKind)}</span>
        {row.overriddenByPersonalBelief && <span class="pill">Overridden by personal belief</span>}</div>)}
      <PageButtons {...shared} next={list.data.sharedWikiNextCursor ?? null}/>
    </section>}
  </section>;
}
