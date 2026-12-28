// UX §6.6, API §§2, 4, 6–7. Edit story records at their returned cut,
// and bind the world-clock confirmation to the exact preview and reality.
import { useState } from "preact/hooks";
import { usePages, PageButtons } from "../workshop/state";
import { collectionPage, type CollectionPage, StudioError } from "../workshop/http";
import type { EntityHead } from "../../kernel/cow/read";
import type { CharacterGender, RealityHeader } from "../../kernel/types";
import { GenderChoice } from "../components/Gender";
import { enc, query, type Chronicle, type Mutation } from "./client";
import { actorName, Confirm, Empty, human, Segments, Selection, Status, title, useList, useStage, useStageRead } from "./state";
import { StoryBranches } from "./StoryBranches";
import { StagePanels } from "./StagePanels";
import { PromiseLedger } from "./PromiseLedger";

const categories={"chronicle-spine":["Volume","Arc","Chapter","Scene","Beat","Digest"],
  tracks:["Thread","Arc","Quest","Mystery","Horizon","Motif","Seed"],agenda:["Time due","Standing run","Promise","Progress clock","Cycle dial"]};
type Kind=keyof typeof categories;
type StoryRecord={id:string;title:string;kind:string;turnSeq?:number;dueClockMs?:number;payload:{
  text?:string;order?:number;struck?:boolean;category?:string;standingRun?:boolean;digest?:string;protectedMystery?:boolean
}};
const calendar=(ms:number)=>new Date(ms).toLocaleString(undefined,{timeZone:"UTC",dateStyle:"medium",timeStyle:"short"});
function StoryForm({ kind, record, head, close }: { kind: Kind; record?: StoryRecord; head: number; close(): void }) {
  const { save, busy } = useStage();
  const [expectedHeadSeq] = useState(head);
  const [name, set] = useState(record?.title ?? "");
  const [category, group] = useState(record?.payload?.category ?? categories[kind][0]);
  const [text, edit] = useState(record?.payload?.text ?? "");
  const [order, rank] = useState(record?.payload?.order ?? 0);
  const [due, schedule] = useState(record?.dueClockMs!=null ? new Date(record.dueClockMs).toISOString().slice(0,16) : "");
  return <form class="st-panel stack" onSubmit={async e => {
    e.preventDefault();
    const body = { kind:!record && kind==="tracks" ? category.toLowerCase() : undefined, title: name.trim(), payload: { ...record?.payload, category, text, order,standingRun:kind==="agenda" ? category==="Standing run" : undefined }, expectedHeadSeq,
      dueClockMs: due ? Date.parse(due+"Z") : undefined };
    if (await save("story/" + kind + (record ? "/" + enc(record.id) : ""), body, category + " saved", record ? "PATCH" : "POST")) close();
  }}>
    <div class="row">
      <label>Kind<select value={category} onChange={e => group(e.currentTarget.value)}>
        {categories[kind].map(c => <option>{c}</option>)}</select></label>
      <label>Title<input required maxLength={512} value={name} onInput={e => set(e.currentTarget.value)} /></label>
      <label>Order<input type="number" value={order} onInput={e => rank(e.currentTarget.valueAsNumber)} /></label>
      {kind==="agenda" && <label>Due on the story calendar
        <input type="datetime-local" value={due} onInput={e => schedule(e.currentTarget.value)} /></label>}
    </div>
    <label>Notes<textarea rows={5} value={text} onInput={e => edit(e.currentTarget.value)} /></label>
    <div class="row"><button class="primary" disabled={busy || !name.trim()}>Save {human(category)}</button>
      <button type="button" onClick={close}>Cancel</button></div>
  </form>;
}
function Records({ kind }: { kind: Kind }) {
  const { save, busy,veilOpen,readOnly,worldId,branchId } = useStage();
  const list = useList<StoryRecord>("story/" + kind);
  const [editing, edit] = useState<StoryRecord | "new">();
  if (!list.data) return <Status label={title(kind)} read={list} />;
  const head = list.data.asOfStateSeq;
  function strike(r: StoryRecord) {
    void save("story/" + kind + "/" + enc(r.id), { expectedHeadSeq: head, payload: { ...r.payload, struck: !r.payload?.struck } },
      r.payload?.struck ? "Restored" : "Entry struck", "PATCH");
  }
  const create = <button class="primary" onClick={() => edit("new")}>Add {categories[kind][0]}</button>;
  return <section class="stack">
    {veilOpen && !readOnly && (editing ? <StoryForm kind={kind} record={editing === "new" ? undefined : editing} head={head} close={() => edit(undefined)} /> :
      <div class="row">{create}
        {kind==="chronicle-spine" && <small>Choose Volume, Arc, Chapter, Scene, Beat or Digest.</small>}</div>)}
    {!list.data.items.length && !editing && <p>No entries here yet.</p>}
    {list.data.items.toSorted((a,b) => (a.payload?.order ?? 0)-(b.payload?.order ?? 0)).map(r =>
      <article class="st-panel stack" key={r.id}><small>{human(r.payload?.category,title(r.kind))}</small>
        <h3>{r.payload?.struck ? <s>{human(r.title)}</s> : human(r.title)}</h3>
        {r.payload?.protectedMystery && <span class="pill">Protected Mystery</span>}
        {kind==="agenda" && <p>{r.payload?.standingRun ? "Standing run · Mechanical" : "Time due · Narrative"}
          {r.dueClockMs!=null && " · "+calendar(r.dueClockMs)}</p>}
        {!!r.turnSeq && <a href={"#/w/"+enc(worldId)+"/b/"+enc(branchId)+"/play?turn="+r.turnSeq}>Turn #{r.turnSeq}</a>}
        <p class="st-prose">{human(r.payload?.text ?? r.payload?.digest, "")}</p>
        {veilOpen && !readOnly && <div class="row"><button disabled={!!editing} onClick={() => edit(r)}>Edit</button>
          {r.payload?.struck ? <button disabled={busy} onClick={() => strike(r)}>Restore</button> :
            <Confirm label="Strike" target={r.title} accept={() => strike(r)} />}</div>}
      </article>)}
    {list.pagination}
  </section>;
}
const sections=["Chronicle Spine & Digests","Dramatic Tracks & Living Horizons","World Agenda & Clocks","Branches & Modules"] as const;
function Premise({href}:{href:string}) {
  const {busy,save,readOnly}=useStage();
  const read=useStageRead<{content:string;revision:string}>("showrunner-notes");
  const [draft,edit]=useState<{text:string;revision?:string}>();
  const missing=read.error instanceof StudioError && read.error.error.code==="not_found";
  if (!read.data && !missing) return <Status read={read} label="Premise"/>;
  return <>
    {draft ? <form class="stack" onSubmit={async e=>{
      e.preventDefault();
      if (await save("showrunner-notes",{content:draft.text,expectedRevision:draft.revision},"Premise saved","PUT")) edit(undefined);
    }}>
      <label>Premise<textarea value={draft.text} onInput={e=>edit({...draft,text:e.currentTarget.value})}/></label>
      <div class="row"><button disabled={busy || !draft.text.trim()}>Save Premise</button>
        <button type="button" disabled={busy} onClick={()=>edit(undefined)}>Cancel</button></div>
    </form> : read.data?.content ? <p class="st-prose">{read.data.content}</p> :
      !readOnly && <button onClick={()=>edit({text:"",revision:read.data?.revision})}>Write Your Premise</button>}
    <a href={href}>Edit in Story Craft ↗</a>
  </>;
}
export function Story() {
  const {worldId,branchId,subRoute,veilOpen,migrated,storyCraftLink,go,focusId}=useStage();
  const [section,set]=useState<typeof sections[number]>(sections[subRoute==="quests" ? 1 : Math.max(0,["chronicle","tracks","agenda","branches"].indexOf(focusId ?? ""))]);
  const [banner,show]=useState(migrated);
  const [expanded,expand]=useState(false);
  const pact=useStageRead<{content:string}>(expanded ? "table-pact" : undefined);
  const kind=(Object.keys(categories) as Kind[])[sections.indexOf(section)];
  return <section class="stack"><h2>Story</h2>
    <details class="st-panel" onToggle={e=>expand(e.currentTarget.open)}><summary>Premise &amp; Table Pact</summary>
      {expanded && veilOpen && <Premise href={storyCraftLink ?? "#/w/"+enc(worldId)+"/b/"+enc(branchId)+"/workshop/craft"}/>}
      {expanded && (pact.data ? <p class="st-prose">{pact.data.content || "No agreements yet."}</p> : <Status read={pact} label="Table Pact"/>)}
    </details>
    {banner && <div class="row">Canon and Retcons are in Wiki. Boundaries are in Story Craft.
      {veilOpen && <button onClick={()=>go("desk")}>Unconfirmed Mentions</button>}
      <button onClick={()=>show(false)}>Dismiss</button></div>}
    <Segments<typeof sections[number]> items={veilOpen ? sections : sections.filter(item=>item!=="Branches & Modules")} current={section} change={set}/>
    {kind ? <Records key={kind} kind={kind}/> : veilOpen && <StoryBranches/>}
  </section>;
}
type Decision={kind:string;id:string;title:string;entityKind?:string;actorId?:string;expectedCanonRev?:number;
  requestId?:string;sourceProtocol?:string;toolName?:string;scopeSummary?:string;status?:string;
  turnSeq?:number; landedOtherwise?:{source?:string;wave?:number;witnesses?:string[];receiptId?:string};
  voters?:{actorEntityId:string;label:string}[]};
function toolTitle(row: Decision) {
  const name = human(row.toolName, human(row.title, "External tool")).trim();
  if (!name.includes(".")) return name;
  const label = name.replace(/^(mcp|acp)\./i, "").split(".").filter(Boolean)
    .map(part => part.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ")
      .replace(/\b[a-z]/g, c => c.toUpperCase())).join(" · ");
  return human(label, "External tool");
}
function DecisionRow({row,head,realityId}:{row:Decision;head:number;realityId:string}) {
  const {save,busy,go}=useStage(),[merge,show]=useState(false),[editedText,edit]=useState<string>();
  if (row.kind === "external_request") {
    const protocol = row.sourceProtocol?.toLowerCase();
    const source = protocol === "mcp" ? "MCP" : protocol === "acp" ? "ACP" : "Blueprint · Owner confirmation";
    const decide = (decision: "approve" | "deny") => save(
      "decisions/external_request/" + enc(row.requestId ?? row.id) + "/resolve",
      { decision, expectedHeadSeq: head, realityId }, decision === "approve" ? "Request approved" : "Request denied");
    return <article class="st-panel stack">
      <small>{source} · {title(row.status ?? "pending")}</small>
      <h4>{toolTitle(row)}</h4>
      <p>{human(row.scopeSummary, "Scope unavailable")}</p>
      <div class="row">
        <button disabled={busy || !row.scopeSummary || !row.toolName} onClick={() => void decide("approve")}>Approve</button>
        <button disabled={busy} onClick={() => void decide("deny")}>Deny</button>
      </div>
    </article>;
  }
  const resolve=(decision:string,actorId=row.actorId,mergeIntoEntityId?:string)=>void save(
    "decisions/"+enc(row.kind)+"/"+enc(row.id)+"/resolve",{expectedHeadSeq:head,realityId,decision,actorId,mergeIntoEntityId,
      editedText:decision==="edit" ? editedText : undefined,expectedCanonRev:row.expectedCanonRev},"Decision recorded");
  const action=(key:string,label:string,actor?:string)=><button disabled={busy} onClick={()=>resolve(key,actor)}>{label}</button>;
  return <article class="st-panel stack"><small>{title(row.kind.replaceAll("_"," "))}</small><h4>{human(row.title,"Review this change")}</h4>
    {row.kind==="landed_otherwise" && <div class="stack">
      <strong>Landed Otherwise · Turn #{row.turnSeq}</strong>
      <p>The settled detail differs from the plan. Marking it reviewed keeps the world change and its history.</p>
      {row.landedOtherwise && <small>{title(row.landedOtherwise.source)} · Wave {(row.landedOtherwise.wave ?? 0)+1}
        {row.landedOtherwise.witnesses && " · "+row.landedOtherwise.witnesses.length+" witnesses"}</small>}
      <div class="row">
        {row.landedOtherwise?.receiptId && <button onClick={()=>go("epistemics",row.landedOtherwise!.receiptId)}>Inspect discovery</button>}
        <button onClick={()=>go("turns",String(row.turnSeq))}>Review turn</button>
        {action("acknowledge","Mark reviewed")}
      </div>
    </div>}
    <div class="row">
      {row.kind==="unconfirmed_mention" && <>{action("establish","Promote to Entity")}{action("file_note","File as Continuity Note")}
        <button onClick={()=>show(!merge)}>Merge</button><Confirm label="Retract" target={row.title} accept={()=>resolve("retract")}/>
        {merge && <Selection label="merge target" list="entities" filter={e=>e.kind===row.entityKind && e.entityId!==row.id}
          select={id=>resolve("merge",undefined,id)}/>}</>}
      {row.kind==="wiki_proposal" && <>{action("approve","Approve")}{action("reject","Reject")}</>}
      {row.kind==="collective_motion" && row.voters?.map(v=><div class="row">{v.label}
        {action("for","For",v.actorEntityId)}{action("against","Against",v.actorEntityId)}</div>)}
      {row.kind==="cast_growth" && <>{action("accept","Accept")}<button onClick={()=>edit(row.title)}>Edit</button>{action("strike","Reject")}
        {editedText!=null && <><textarea aria-label="Growth" value={editedText} onInput={e=>edit(e.currentTarget.value)}/>{action("edit","Save edit")}</>}</>}
    </div>
  </article>;
}
function Decisions({realityId}:{realityId:string}) {
  const [kind,filter]=useState("");
  const list=useList<Decision>("decisions",{limit:25,kind,realityId});
  const data=list.data as (typeof list.data & {totalCount:number}) | undefined;
  return <section class="stack"><h3>Review Later ({data?.totalCount ?? "…"})</h3>
    <select aria-label="Decision type" value={kind} onChange={e=>{filter(e.currentTarget.value);list.reset();}}>
      <option value="">All decisions</option>{["unconfirmed_mention","wiki_proposal","collective_motion","cast_growth","landed_otherwise","external_request"].map(k=>
        <option value={k}>{title(k.replaceAll("_"," "))}</option>)}
    </select>
    {!data ? <Status read={list} label="Review Later"/> : data.items.map(row=>
      <DecisionRow key={row.kind+(row.requestId ?? row.id)} row={row} head={data.asOfStateSeq} realityId={realityId}/>)}
    {list.pagination}
  </section>;
}

type Clock = { clockEpochMs: number; previousClockMs: number; headSeq: number; dryRun: boolean };
function Operations({ realityId }: { realityId: string }) {
  const { busy, save } = useStage();
  const [name, edit] = useState("");
  const [kind, choose] = useState("person");
  const [gender, setGender] = useState<CharacterGender>("male");
  const [notation, set] = useState("");
  const [trial, roll] = useState<{ total: number; notation: string }>();
  const [minutes, setMinutes] = useState("");
  const [preview, review] = useState<Clock>();
  const elapsedMs = Number(minutes)*60000;
  async function advance() {
    const result = await save<Clock>("gm/advance-clock", { elapsedMs, dryRun: !preview, realityId,
      expectedHeadSeq: preview?.headSeq }, "World clock advanced", "POST", { readOnly: !preview });
    if (result) review(result.dryRun ? result : undefined);
  }
  return <div class="stack">
    <form class="st-panel stack" onSubmit={async e => {
      e.preventDefault();
      if (await save("entities", { kind, canonicalName: name.trim(), realityId, ...(kind === "person" ? { gender } : {}) },
        "Created " + human(name), "POST")) {
        edit("");
        setGender("male");
      }
    }}>
      <h3>Create Person or Item</h3>
      <div class="row"><select aria-label="Create as" disabled={busy} value={kind} onChange={e => choose(e.currentTarget.value)}>
        <option value="person">Person</option><option value="item">Item</option></select>
        <input aria-label="Name" placeholder="Name" disabled={busy} maxLength={512} required value={name} onInput={e => edit(e.currentTarget.value)} /></div>
      {kind === "person" && <GenderChoice value={gender} change={setGender} disabled={busy}/>}
      <button class="primary" disabled={busy || !name.trim()}>Create Person or Item</button>
    </form>
    <form class="st-panel stack" onSubmit={async e => {
      e.preventDefault();
      const result = await save<Mutation & { total: number; notation: string }>("gm/trial", { realityId, notation },
        "Trial resolved", "POST");
      if (result) roll(result);
    }}>
      <h3>Manual Trial</h3>
      <div class="row"><input aria-label="Dice formula" value={notation} placeholder="2d6+1" onInput={e => set(e.currentTarget.value)} />
        <button disabled={busy || !notation.trim()}>Roll dice</button>
        {trial && <output>{human(trial.notation)} = {trial.total}</output>}</div>
    </form>
    <div class="st-panel stack">
      <h3>Advance World Clock</h3>
      <div class="row"><label>Minutes<input type="number" min="0" step="any" value={minutes} disabled={busy}
        onInput={e => { setMinutes(e.currentTarget.value); review(undefined); }} /></label>
        {preview && <p>World time · {calendar(preview.previousClockMs)} → {calendar(preview.clockEpochMs)}</p>}
        <button disabled={busy || !(elapsedMs > 0)} onClick={() => void advance()}>{preview ? "Advance World Clock" : "Test Preview"}</button>
        {preview && <button onClick={() => review(undefined)}>Cancel</button>}
      </div>
    </div>
  </div>;
}
function History({ realityId }: { realityId: string }) {
  const { edits, busy, undo, fail } = useStage();
  const read = useStageRead<Chronicle>(query("chronicle", { limit: 1, realityId }));
  const rows = new Map([...(read.data?.gmEdits ?? []), ...edits.filter(e => e.realityId === realityId)].map(e => [e.receiptId,e]));
  return <div class="stack">
    <h3>Direct GM Edit History</h3>
    {!read.data?.gmEdits && <small>Showing changes made here since opening Stage.</small>}
    {read.error != null && <Status read={read} label="Edit history" />}
    {[...rows.values()].map(e => <div class="row st-panel">
      <span>{human(e.summary,"World edit")}</span>
      <button disabled={busy} onClick={() => void undo(e.receiptId,true,realityId).catch(error => fail((cause: unknown) => cause ?? error))}>Undo</button>
    </div>)}
    {read.data && !rows.size && <p>Undoable changes will appear here.</p>}
  </div>;
}
function RealitySwitcher({items,active,select}:{items:RealityHeader[];active?:string;select(id:string):void}) {
  const {save,busy}=useStage();
  const [label,edit]=useState("");
  return <div class="row">
    <label>Reality<select value={active} onChange={e=>select(e.currentTarget.value)}>
      {items.map(r=><option value={r.realityId}>{human(r.label,"Unnamed reality")}{r.activeScene && " · Active"}</option>)}
    </select></label>
    {active && !items.some(r=>r.realityId===active && r.activeScene) &&
      <button disabled={busy} onClick={()=>void save("realities/"+enc(active),{activeScene:true},"Changed the active scene","PATCH")}>
        Make active scene</button>}
    <details><summary>New Reality</summary>
      <form class="row" onSubmit={async e=>{
        e.preventDefault();
        if (await save("realities",{label:label.trim(),sourceKind:"blank_pocket"},"Reality created")) edit("");
      }}>
        <input aria-label="Reality name" value={label} required onInput={e=>edit(e.currentTarget.value)}/>
        <button disabled={busy || !label.trim()}>Create</button>
      </form>
    </details>
  </div>;
}
export function GmDesk() {
  const {focusId,go,veilOpen,asOfStateSeq}=useStage();
  const [promiseId,linkedReality]=focusId?.startsWith("promise/") ? focusId.slice("promise/".length).split("/") : [];
  const ledger=veilOpen && (focusId==="promises" || !!promiseId);
  const pages=usePages();
  const realities = useStageRead<CollectionPage<RealityHeader>>(query("realities",{limit:25,cursor:pages.cursor}));
  const [id, select] = useState<string>();
  const page=realities.data && collectionPage(realities.data);
  const outsidePage=ledger && linkedReality && page && !page.items.some(r=>r.realityId===linkedReality);
  const linked=useStageRead<RealityHeader>(outsidePage ? query("realities/"+enc(linkedReality),{limit:1,asOfStateSeq}) : undefined);
  if (!page) return <Status read={realities} label="Realities" />;
  const {nextCursor}=page;
  const items=linked.data ? [linked.data,...page.items] : page.items;
  const active = linkedReality ?? items.find(r=>r.realityId===id)?.realityId ?? items.find(r => r.activeScene)?.realityId ?? items[0]?.realityId;
  return <section class="stack">
    <div class="row st-heading"><h2>GM Desk &amp; Triage</h2>
      {outsidePage && !linked.data ? <Status read={linked} label="Linked reality"/> :
        <RealitySwitcher {...{items,active}} select={next=>{select(next);if (promiseId) go("gm","promises");}}/>}
      <PageButtons {...pages} next={nextCursor}/>
    </div>
    {veilOpen && <nav class="row st-segments" aria-label="GM Desk sections">
      <button aria-pressed={!ledger} onClick={()=>go("gm")}>Desk &amp; Triage</button>
      <button aria-pressed={ledger} onClick={()=>go("gm","promises")}>Promise Ledger</button>
    </nav>}
    {active && ledger ? <PromiseLedger key={active} realityId={active} head={asOfStateSeq} promiseId={promiseId}/> :
      active ? <div class="st-split" key={active}>
      <div class="stack"><Decisions realityId={active}/><Operations realityId={active} /></div>
      <aside class="stack"><StagePanels slot="gm.desk.panel" realityId={active} /><History realityId={active} /></aside>
    </div> : <Empty>No reality is available for this branch.</Empty>}
  </section>;
}
