// UX §§6.4–6.5, API §5, CORE §§3.1, 5.1–5.2. Objective anchors and possible
// futures stay outside character testimony, including unlinked claims.
import { useRead, usePages, PageButtons, ReadStatus } from "../workshop/state";
import { useState } from "preact/hooks";
import type { SensoryReceipt, Tier2KeystoneMemory } from "../../kernel/types";
import { enc, query, type Chronicle, type PickerPerson } from "./client";
import { Empty, human, Status, title, useList, useStage, useStageRead } from "./state";

export type Memory = Tier2KeystoneMemory & { episodeId?:string;mode?:string;rumorHops?:number; dramaticIrony?: boolean; selfRationalized?: boolean; driftWarning?: boolean };
type Witness = SensoryReceipt & { memories: Memory[]; dramaticIrony: boolean; driftWarning: boolean };
type Inspection = {
  anchor: { text: string; receiptId?: string; turnSeq: number; beatIndex: number; placeId?: string;
    hookChain: { receiptId: string; blueprintId?: string; summary: string; semver?: string }[] };
  witnesses: Witness[]; outOfEarshotActorIds: string[]; horizon?: { title: string }[];
};

export function MemoryEntry({ memory, source }: { memory: Memory; source?: string }) {
  const { go,veilOpen } = useStage();
  const { provenance: p } = memory;
  const { mode, hops } = p.epistemicChain;
  const irony = memory.dramaticIrony || p.confidence === "certain" && (p.fidelityState === "warped" || hops >= 2);
  const rational = memory.selfRationalized || p.syntheticOrigin === "inference" || p.syntheticOrigin === "rationalization";
  const drift = memory.driftWarning || (!p.syntheticOrigin && !p.sourceReceiptIds.length);
  return <article class="st-memory stack">
    <div class="row"><span class="pill">{title(memory.retention)}</span>
      {veilOpen && <span class="pill">{title(p.fidelityState)}</span>}
      {(memory.mode==="dreamed" || p.syntheticOrigin==="dream") && <span class="pill">[DREAMED — NOT WITNESSED]</span>}
      {(memory.mode==="rumor" || mode==="rumor") && <span class="pill">[RUMOR · {memory.rumorHops ?? hops} HOPS]</span>}
      {memory.mode==="overheard" && <span class="pill">[OVERHEARD MUFFLED]</span>}
      {veilOpen && irony && <span class="pill" data-tone="warn">Dramatic Irony</span>}
      {rational && <span class="pill" data-tone="info">Self-Rationalized</span>}
      {drift && <span class="pill" data-tone="warn">⚠ Unverified Drift — Edit or Ground</span>}
    </div>
    <p class="st-prose">{human(memory.subjectiveText, "Open the source receipt to review this memory.")}</p>
    <small>Agenda lens · {human(p.agendaLens, "Unrecorded")}</small>
    <small>{title(mode)}{source && " via " + human(source)} · {hops} {hops === 1 ? "hop" : "hops"} · {title(p.confidence)}</small>
    {veilOpen && p.warpedFrom && <details><summary>Warped from · Turn #{p.warpedFrom.warpedAtTurnSeq}</summary>
      <p>{human(p.warpedFrom.priorText)}</p><small>{human(p.warpedFrom.driftReason)}</small></details>}
    <div class="row">{veilOpen && p.sourceReceiptIds.map((id,i) =>
      <button class="ghost" onClick={() => go("epistemics", id)}>Source receipt {i+1}</button>)}</div>
  </article>;
}

export function Encode({ actorId }: { actorId: string }) {
  const { busy, save } = useStage();
  return <button disabled={busy} onClick={() => void save("cast/" + enc(actorId) + "/encode-now", {}, "Reflection requested")}>Reflect Now</button>;
}

export function EpistemicInspector({beatKey}:{beatKey?:string}={}) {
  const { focusId, go } = useStage();
  const recent = useStageRead<Chronicle>("chronicle?limit=10");
  const [q, find] = useState("");
  const people = useList<PickerPerson>("entities/picker", {kinds:"person", q:q.trim(), limit:25}, q ? 180 : 0);
  const [highlight, set] = useState<string>();
  const beats = recent.data?.items.flatMap(t => t.beats.map(b => ({ ...b, turnSeq: t.turnSeq, key: t.turnSeq + ":" + b.beatIndex })));
  const key = beatKey ?? focusId ?? beats?.[0]?.key;
  const beat = key && /^(\d+):(\d+)$/.exec(key);
  const report = useStageRead<Inspection>(key ? query("epistemics/inspect", beat ?
    { turnSeq: beat[1], beatIndex: beat[2] } : { receiptId: key }) : undefined);
  const name = (id?: string) => human(people.data?.items.find(p => p.entityId === id || p.seatId === id)?.displayName, "Witness");
  const data = report.data;
  const matches = (id:string) => people.data?.items.some(p => p.entityId === id || p.seatId === id);
  const witnesses = data?.witnesses.filter(w => !q.trim() || matches(w.actorId)) ?? [];
  return <section class="stack">
    {!beatKey && <div class="row st-heading"><h2>Epistemics</h2>
      {key && <select aria-label="Inspect a spoken line" value={key} onChange={e => go("epistemics", e.currentTarget.value)}>
        {!beats?.some(b => b.key === key) && <option value={key}>Selected receipt</option>}
        {beats?.map(b => <option value={b.key}>Turn #{b.turnSeq} · {human(b.proseLiteral, "Beat").slice(0,80)}</option>)}
      </select>}
      <button onClick={() => go("forensics")}>Browse turns</button>
    </div>}
    {!key ? !recent.data ? <Status read={recent} label="Recent beats" /> :
      <Empty>No beats recorded yet. Choose a spoken line in Campfire to compare what each person heard.</Empty> :
      !data ? <Status read={report} label="Witness accounts" /> : <>
        <div class="st-halves">
          <section class="st-panel stack"><h3>What Really Happened</h3>
            <p class="st-prose">{human(data.anchor.text, "Review the recorded changes.")}</p>
            <div class="row"><button onClick={() => go("forensics", String(data.anchor.turnSeq))}>Turn #{data.anchor.turnSeq}</button>
              {data.anchor.placeId && <button onClick={() => go("map", data.anchor.placeId)}>Open Map</button>}</div>
          </section>
          <section class="st-panel stack"><h3>What Was Recorded</h3>
            {!data.anchor.hookChain.length && <p>This beat has no recorded changes.</p>}
            {data.anchor.hookChain.map(r => <button aria-pressed={highlight === r.receiptId}
              onClick={() => set(highlight === r.receiptId ? undefined : r.receiptId)}>
              {r.blueprintId && human(r.blueprintId, "Rule") + " " + (r.semver ?? "") + " · "}{human(r.summary,"Recorded change")}
            </button>)}
          </section>
        </div>
        {data.anchor.receiptId && <WhoKnows fact={{receiptId:data.anchor.receiptId}} key={data.anchor.receiptId}/>}
        <h3>What Each Character Believes</h3>
        {(data.witnesses.length > 0 || data.outOfEarshotActorIds.length > 0) && <div class="row"><input type="search" aria-label="Find a witness" placeholder="Find a witness" value={q}
          onInput={e => {find(e.currentTarget.value); people.reset();}}/>{people.pagination}
          {people.error && <Status read={people} label="Witnesses"/>}</div>}
        {!!data.witnesses.length && !witnesses.length && people.data && <p>No witnesses on this page match the search.</p>}
        {!data.witnesses.length && <p>No witness accounts have been recorded.</p>}
        <div class="st-witnesses">{witnesses.map(w => <article class="st-panel stack"
          data-match={!!highlight && (highlight === w.sourceReceiptId || w.memories.some(m => m.provenance.sourceReceiptIds.includes(highlight)))}
          onMouseEnter={() => set(w.sourceReceiptId)} onMouseLeave={() => set(undefined)}>
          <button onClick={() => go("cast", w.actorId)}>{name(w.actorId)}</button>
          <span class="pill" data-tone="info">{w.encodingState === "heard_waiting" ? "Heard · Waiting to Reflect" :
            w.encodingState === "alerted_mid_scene" ? "Alerted Mid-Scene" : "Consolidated"}</span>
          <p>{human(w.perceivedText, "No words reached them.")}</p>
          {w.encodingState === "heard_waiting" && <><small>Queued for scene end · $0</small><Encode actorId={w.actorId} /></>}
          {w.trippedStakeTelemetry && <strong>Stake · {human(w.trippedStakeTelemetry)}</strong>}
          {w.driftWarning && <button onClick={() => go("cast",w.actorId)}>⚠ Unverified Drift — Edit or Ground</button>}
          {w.memories.map(m => <MemoryEntry memory={m} source={m.provenance.epistemicChain.sourceSeatId ?
            name(m.provenance.epistemicChain.sourceSeatId) : undefined} />)}
        </article>)}</div>
        <small>Out of Earshot / Unaware · {data.outOfEarshotActorIds.filter(id => !q.trim() || matches(id)).map(name).join(", ") || "No other witnesses recorded"}</small>
        {data.horizon && <aside class="st-panel stack"><h3>Upcoming Horizons</h3>
          <span class="pill" data-tone="warn">Possible Future — Unknown to Cast</span>
          {data.horizon.map(h => <p>{human(h.title,"Untitled horizon")}</p>)}
          {!data.horizon.length && <button onClick={() => go("story")}>Plan a horizon</button>}
        </aside>}
      </>}
  </section>;
}

// UX §13.6. Only a concrete piece of evidence opens the cross-cast read.
export type Evidence={receiptId:string}|{artifactId:string}|{wikiSlug:string}|{claimId:string};
const dispositions=["Witnessed","Told","Suspects","Believes False Version","Unaware"] as const;
type Matrix={items:{actorId:string;displayName:string;knowledge:typeof dispositions[number]}[];nextCursor:string|null};
export function WhoKnows({fact}:{fact:Evidence}) {
  const {client,path,principalKind,readOnly,go}=useStage();
  const [open,show]=useState(false);
  const pages=usePages();
  const allowed=principalKind==="owner" && !readOnly;
  const table=useRead(async signal=>allowed && open ? client.write<Matrix>(path("epistemics/who-knows?peek=true"),
    {...fact,cursor:pages.cursor,limit:40},signal) : undefined,[allowed,client,open,pages.cursor,JSON.stringify(fact)]);
  if (!allowed) return null;
  const data=table.data;
  const link=(row:Matrix["items"][number])=><button onClick={()=>go("cast",row.actorId)}>{human(row.displayName)}</button>;
  return <div class="mind-matrix">
    <button aria-expanded={open} onClick={()=>show(!open)}>Who Knows This?</button>
    {open && (!data ? <ReadStatus label="Witnesses" {...table}/> : <>
      <table><thead><tr><th>Character</th>{dispositions.map(k=><th scope="col">{k}</th>)}</tr></thead>
        <tbody>{data.items.map(row=><tr key={row.actorId}><th scope="row">{link(row)}</th>
          {dispositions.map(k=><td>{row.knowledge===k ? "✓" : "—"}</td>)}</tr>)}</tbody></table>
      <div class="mind-groups">{dispositions.map(k=>{
        const rows=data.items.filter(row=>row.knowledge===k);
        return <section><h5>{k}</h5>{rows.length ? rows.map(link) : <small>None on this page</small>}</section>;
      })}</div>
      <PageButtons {...pages} next={data.nextCursor}/>
    </>)}
  </div>;
}
