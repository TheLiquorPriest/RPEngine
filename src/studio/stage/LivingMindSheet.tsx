// UX §§6.4–6.5, 14.2, API §§4–5, CORE §5. The lens changes, the member entity
// does not. Promotion leaves every tier and private document with its author.
import { CastMindDossier, LivedTime } from "./CastMindDossier";
import { Capabilities, MindEditors } from "./MindEditors";
import { useMemo, useState } from "preact/hooks";
import type { CastSeatConfig, CharacterGender, CompetenceEnvelope, Tier1WorkingSlot, Tier3GrowthProposal, SeatTier, UnderstudyMode } from "../../kernel/types";
import { GenderChoice, genderLabel } from "../components/Gender";
import { enc, query, type Person, type Page } from "./client";
import { actorName, Confirm, Empty, human, Segments, Status, title, useStage, useStageRead, useList } from "./state";
import { Unavailable } from "../shell/lens";
import { StudioError } from "../workshop/http";
import { usePages, PageButtons } from "../workshop/state";
import { Encode, MemoryEntry, type Memory } from "./EpistemicInspector";
import { PersonaEditor } from "../play/SceneTools";
import { Swatch, Claims, Strike } from "./MindControls";
import { Breadcrumb } from "./ConservationExplorer";
import { StagePanels } from "./StagePanels";

type Mind = {
  gender: CharacterGender;
  asOfStateSeq?: number;
  rightNow: { tier3: CastSeatConfig["geologicalSelf"]; slots: Tier1WorkingSlot[];
    competence: CompetenceEnvelope; growth: Tier3GrowthProposal[] };
  whatTheyKnow: { grounded: Memory[]; believesWronglyWarped: Memory[]; rumor: Memory[]; blindTo: string[] };
  whatTheyRemember: Page<Memory> & { pendingCount: number };
  inTheWorld: { placeId?:string; location?: {breadcrumb:{entityId:string;name:string}[]};locationBreadcrumb:{entityId:string;name:string}[]; inventory: { entityId: string; name: string }[];
    seatTier: SeatTier; understudyMode: UnderstudyMode; ensembleGroupId?: string; realityId: string;
    castLineTrusted:boolean;livedElapsedMs:number };
};
type Subject = { actorId: string; root: string; head: number };
const tierNames = { principal: "Principal", supporting: "Supporting", extra: "Extra", parked: "Parked" };
const lenses = ["Right Now", "What They Know", "What They Remember", "In the World","My Persona"] as const;
function CastingTier({value,change}:{value?:SeatTier;change(tier:SeatTier):void}) {
  const {busy}=useStage();
  return <label>Casting Tier<select disabled={busy} value={value ?? ""}
    onChange={e=>change(e.currentTarget.value as SeatTier)}>
    {!value && <option value="" disabled>Choose a tier</option>}
    {Object.entries(tierNames).map(([k,v])=><option value={k}>{v}</option>)}
  </select>
    <small>Principal and Supporting characters each run on their own persistent mind and session by default.</small>
  </label>;
}
function GenderEditor({ actorId, head, gender }: { actorId: string; head: number; gender: CharacterGender }) {
  const { save, busy } = useStage();
  return <GenderChoice value={gender} disabled={busy} change={next=>void save("entities/"+enc(actorId),
    {gender:next,expectedHeadSeq:head},"Character updated ✓","PATCH")}/>;
}
function Identity({ subject, person, world, people, gender }: {
  people:readonly Person[]; subject: Subject; person?: Person; world: Mind["inTheWorld"]; gender:CharacterGender
}) {
  const { save, busy, onStepIntoSeat, media, veilOpen, crystallize, client, path, epoch, surfaceVoice } = useStage();
  const { root, actorId, head } = subject;
  const photos = useStageRead<Page<{ targetKind: string; mediaSha256: string }>>(veilOpen && !person?.portraitMediaSha256 ?
    query("media", { targetId: actorId }) : undefined);
  const portrait = person?.portraitMediaSha256 ?? photos.data?.items.find(p => p.targetKind === "entity_portrait")?.mediaSha256;
  const name = actorName(person);
  const [group,editGroup]=useState<{value:string;head:number}>();
  const configure = (data: object, expectedHeadSeq=head) => save(root + "/settings", { ...data, expectedHeadSeq }, "Character updated ✓", "PATCH");
  const groups=new Map<string,string>();
  for (const peer of people) {
    const id=peer.ensembleGroupId;
    if (id && !groups.has(id)) groups.set(id,human(id,"Group with "+actorName(peer)));
  }
  const assigned=world.ensembleGroupId;
  if (assigned && !groups.has(assigned)) groups.set(assigned,human(assigned,"Current group"));
  const label=group?.value.trim();
  const tag=!label || label.toLowerCase()==="none" ? "" :
    Array.from(groups).find(([,name])=>name===label)?.[0] ?? label.replace(/\s+/g,"-");
  const invalidTag=!!tag && !/^[a-zA-Z0-9_@.:-]{1,128}$/.test(tag);
  return <div class="st-identity stack">
    <div class="row">
      {portrait ? <img class="st-portrait" src={media(portrait)} alt={name} /> : <span class="st-portrait">{name[0]}</span>}
      <div class="stack"><h2>{name}</h2>
        {!!person?.aliases?.length && <small>Era aliases · {person.aliases.map(a => human(a.alias)).join(" · ")}</small>}</div>
      {veilOpen && <button onClick={() => onStepIntoSeat(person?.seatId ?? actorId, name)}>Step Into Seat</button>}
      {crystallize && crystallize.completed<crystallize.total && <small class="pill" role="status">
        Distilling Character Perspectives · {crystallize.activeSceneReady && "Active Scene Ready · "}{crystallize.completed}/{crystallize.total} Complete</small>}
    </div>
    {veilOpen && <>
      <GenderEditor actorId={actorId} head={head} gender={gender}/>
      <CastingTier value={world.seatTier} change={seatTier=>void configure({seatTier})}/>
      <div class="row">
        <label>Ensemble Group<input list="cast-groups" disabled={busy} placeholder="None" maxLength={128}
          value={group?.value ?? (assigned && groups.get(assigned)) ?? ""}
          onInput={e=>editGroup({value:e.currentTarget.value,head:group?.head ?? head})}/></label>
        <datalist id="cast-groups"><option value="None"/>{Array.from(groups.values()).map(value=><option value={value}/>)}</datalist>
        {world.ensembleGroupId && <button disabled={busy} onClick={()=>editGroup({value:"",head:group?.head ?? head})}>None</button>}
        {group && <>
          {invalidTag ? <small role="alert">Use letters, numbers, spaces, periods, underscores or hyphens.</small> :
            <small>Group · {tag ? groups.get(tag) ?? human(tag,"New group") : "None"}</small>}
          {head!==group.head && <small role="alert">The cast changed. Cancel to review the current group.</small>}
          <button disabled={busy || invalidTag || head!==group.head} onClick={async()=>{
            if (await configure({ensembleGroupId:tag || null},group.head)) editGroup(undefined);
          }}>Save</button>
          <button disabled={busy} onClick={()=>editGroup(undefined)}>Cancel</button>
        </>}
      </div>
      {(world.seatTier==="principal" || world.seatTier==="supporting") && <div>
        <label class="row st-auto-mend"><input type="checkbox" checked={world.castLineTrusted ?? false} disabled={busy}
          onChange={e=>void configure({castLineTrusted:e.currentTarget.checked})}/>Allow fast direct replies (Line)</label>
        <small>Lets this character reply directly in a single-line turn when chosen by Author.</small>
      </div>}
    <div class="row">
      {world.seatTier!=="principal" && <button disabled={busy} onClick={()=>void configure({seatTier:"principal"})}>Promote → Principal</button>}
      {world.understudyMode != null && <label>Understudy Mode<select disabled={busy} value={world.understudyMode}
        onChange={e => void configure({ understudyMode: e.currentTarget.value })}>
        <option value="off">Off</option>
        <option value="mind">Inner Mind Only</option>
        <option value="spirit">Act Within Intent</option>
        <option value="free">Delegated Span</option>
      </select>
        <small>{{off:"You control thoughts and actions.",mind:"Only private thoughts can be supplied.",
          spirit:"Actions must follow your stated intent.",free:"The character acts during your delegated span."}[world.understudyMode]}</small>
      </label>}
    </div>
    <Swatch {...{actorId,busy,client,epoch,surfaceVoice}} speakerColor={person?.speakerColor}
      checkPath={path("cast/color-check")} save={speakerColorOklch=>void configure({speakerColorOklch})}/></>}
  </div>;
}
function Growth({ proposal, subject }: { proposal: Tier3GrowthProposal; subject: Subject }) {
  const { save, busy } = useStage();
  const [text, edit] = useState<string>();
  const decide = (decision: string) => save(subject.root + "/growth/" + enc(proposal.proposalId),
    { decision, expectedHeadSeq: subject.head, editedText: decision === "edit" ? text : undefined }, "Growth decision recorded");
  return <article class="st-panel stack">
    <strong>{title(proposal.field)}</strong>
    {text == null ? <p>{human(proposal.proposedText)}</p> : <textarea value={text} maxLength={512}
      aria-label="Edit Growth" onInput={e => edit(e.currentTarget.value)} />}
    <div class="row"><button disabled={busy || text?.trim() === ""} onClick={() => void decide(text == null ? "accept" : "edit")}>
      {text == null ? "Accept Growth" : "Save edit"}</button>
      <button disabled={busy} onClick={() => edit(text == null ? proposal.proposedText : undefined)}>{text == null ? "Edit" : "Cancel"}</button>
      <Confirm label="Strike" target={proposal.proposedText} accept={() => void decide("strike")} /></div>
  </article>;
}
function money(amount:number,currency?:string) {
  if (currency && /^[a-z]{3}$/i.test(currency)) {
    const fmt = new Intl.NumberFormat("en-US", {style:"currency",currency});
    return fmt.format(amount / 10 ** (fmt.resolvedOptions().maximumFractionDigits ?? 2));
  }
  return [(amount/100).toFixed(2),currency].filter(Boolean).join(" ");
}
function Now({ now, subject,people }: { now: Mind["rightNow"]; subject: Subject;people:readonly Person[] }) {
  const { tier3, competence } = now;
  const {veilOpen}=useStage();
  const roles=useStageRead<{roles:{officeTitle?:string;displayName:string;type:string}[]}>("entities/"+enc(subject.actorId)+"/quick-inspector");
  return <div class="st-split">
    <section class="stack">
      {veilOpen && <MindEditors subject={subject} self={tier3} people={people} slots={now.slots}/>}
    </section>
    <aside class="stack">
      <h3>Capabilities &amp; Limits</h3>
      {roles.error && <Status read={roles} label="Offices"/>}
      {roles.data?.roles?.filter(r=>r.type==="holds_office_in").map(r=><span class="pill">From Office · {[r.officeTitle,r.displayName].filter(Boolean).join(" · ")}</span>)}
      {veilOpen && <Capabilities subject={subject} envelope={competence}/>}
      {competence && <div class="row">
        {competence.authorityGrants.map(grant => <span class="pill">{typeof grant === "string" ? human(grant) :
          [grant.kind === "disburse_up_to" && grant.capMinorUnits == null ? "Disburse funds" : title(grant.kind),
            grant.capMinorUnits == null ? "" : money(grant.capMinorUnits, grant.currency),
            grant.scopeEntityIds ? "Limited scope" : "", grant.note && human(grant.note)].filter(Boolean).join(" · ")}</span>)}
      </div>}
      {veilOpen && now.growth && <><h3>Growth Proposals</h3>
      {now.growth.map(p => <Growth key={p.proposalId} proposal={p} subject={subject} />)}
      {!now.growth.length && <p>No changes are waiting for your decision.</p>}</>}
    </aside>
  </div>;
}

function Knowledge({ knowledge, subject, scope, choose }: {
  knowledge: Mind["whatTheyKnow"]; subject: Subject; scope: string; choose(s: string): void;
}) {
  const {veilOpen}=useStage();
  return <section class="stack"><Claims subject={subject}/>
    {veilOpen && knowledge.blindTo && <section class="st-panel stack"><h3>Blind To</h3>
        <Segments items={["In This Scene","All Tracked Secrets"]} current={scope} change={choose} />
        {knowledge.blindTo.map((secret,i) => <p>{human(secret.replace(/^wiki:/, ""), "Protected secret " + (i+1))}</p>)}
        {!knowledge.blindTo.length && <small>No unknown secrets in this scope.</small>}
      </section>}
  </section>;
}

function Desk({ root }: { root: string }) {
  const { busy, save, client, path } = useStage();
  const read = useList<{ docPath: string; bytes: number }>(root);
  const [file, select] = useState("");
  const [draft, edit] = useState<{ name: string; text: string; head: number }>();
  const [warning, warn] = useState("");
  const url = (v: string) => root + "/" + v.split("/").map(enc).join("/");
  const doc = useStageRead<{ contentMd: string }>(file ? url(file) : undefined);
  const start = (text: string, name = file) => edit({ name, text, head: read.data!.asOfStateSeq });
  async function store() {
    if (!draft) return;
    const name = draft.name.trim();
    if (!name || name.split("/").some(part => !part || part === "." || part === ".." || part.includes("\\"))) {
      return warn("Choose a valid document name.");
    }
    if (!file) {
      try {
        await client.get(path(url(name)), new AbortController().signal);
        return warn("Choose another name or open the saved document to edit it.");
      } catch (error) {
        if (!(error instanceof StudioError && error.error.code === "not_found")) return warn("Couldn’t check the document name. Try again.");
      }
    }
    if (await save(url(name), { contentMd: draft.text, expectedHeadSeq: draft.head }, "Private note saved", "PUT")) {
      select(name); edit(undefined); warn("");
    }
  }
  if (!read.data) return <Status read={read} label="Private notes" />;
  return <article class="st-panel stack">
    <h3>Private Desk</h3><small>Unsent letters &amp; journals · Private to this character</small>
    <div class="row">
      {read.data.items.filter(note=>note.docPath!=="migration/v4.json").map(note => <button disabled={!!draft} aria-pressed={file === note.docPath}
        onClick={() => select(note.docPath)}>{human(note.docPath,"Private note")} · {note.bytes} bytes</button>)}
      {!draft && <button disabled={busy} onClick={() => { select(""); start("", ""); }}>New note</button>}{read.pagination}
    </div>
    {file && !doc.data && !draft ? <Status read={doc} label="Private note" /> : (file || draft) && <>
      {!file && draft && <label>Document name<input value={draft.name} onInput={e => edit({ ...draft, name: e.currentTarget.value })} /></label>}
      <label>Markdown<textarea value={draft?.text ?? doc.data?.contentMd} rows={12} disabled={busy}
        onInput={e => draft ? edit({ ...draft, text: e.currentTarget.value }) : start(e.currentTarget.value)} /></label>
      {warning && <p role="alert">{warning}</p>}
      <div class="row">{draft ? <><button disabled={busy} class="primary" onClick={() => void store()}>Save note</button>
        <button onClick={() => { edit(undefined); warn(""); }}>Cancel</button></> :
        <Confirm label="Delete note" target={file} accept={async () => {
          if (await save(url(file), { expectedHeadSeq: read.data!.asOfStateSeq }, "Private note deleted", "DELETE")) select("");
        }} />}</div>
    </>}
  </article>;
}
function Memories({ subject, timeline: first }: { subject: Subject; timeline: Mind["whatTheyRemember"] }) {
  const [q, find] = useState("");
  const {veilOpen,busy}=useStage(),[episode,inspect]=useState("");
  const [filter, change] = useState("All");
  const [tab, see] = useState("Timeline");
  const pages = usePages();
  const search = tab==="Timeline" && (!!q.trim() || !!pages.cursor);
  const read = useStageRead<Mind>(search ? query(subject.root+"/mind", {q:q.trim(), cursor:pages.cursor}) : undefined,undefined,q ? 180 : 0);
  const timeline = search ? read.data?.whatTheyRemember : first;
  const rows = (timeline?.items ?? []).filter(m =>
    (filter === "All" || filter === "Core" && m.retention !== "ephemeral" ||
      filter === "Imported" && ["migrated_v4","ingested_testimony"].includes(m.provenance.syntheticOrigin ?? "") ||
      title(m.retention) === filter || title(m.provenance.fidelityState) === filter));
  return <section class="stack">
    <small>Key lived experiences that shaped them, linked to source receipts</small>
    <Segments items={["Timeline", "Private Desk"]} current={tab} change={see} />
    {tab === "Timeline" ? <>
      <input type="search" placeholder="Search memories" aria-label="Search memories" value={q} onInput={e => {find(e.currentTarget.value); pages.reset();}} />
      {!timeline ? <Status read={read} label="Memories"/> : <>
      <Segments items={["All","Core","Scar","Oath","Secret","Vivid","Faded","Warped","Imported","Pending Reflection"]}
        current={filter} change={change} />
      {(filter === "All" || filter === "Pending Reflection") && <div class="row">
        Pending Reflection · {timeline.pendingCount}{veilOpen && timeline.pendingCount > 0 && <Encode actorId={subject.actorId} />}</div>}
      {filter !== "Pending Reflection" && (rows.length ? rows.map(m => <div>
        <MemoryEntry memory={m} />
        {veilOpen && m.episodeId && <button disabled={busy} onClick={()=>inspect(m.episodeId!)}>Strike / Edit Source Memory</button>}
      </div>) : <p>No matching experiences on this page.</p>)}
      {episode && <Strike subject={subject} episodeId={episode} close={()=>inspect("")}/>}
      <PageButtons {...pages} next={timeline.nextCursor}/></> }
    </> : <Desk root={subject.root + "/desk"} />}
  </section>;
}

function SeatPersona({actorId,head}:{actorId:string;head:number}) {
  const {client,path,refresh,readOnly}=useStage();
  const base=path("");
  const personaClient=useMemo(()=>({
    get:<T,>(suffix:string,signal?:AbortSignal)=>client.get<T>(base+suffix.slice(1),signal ?? new AbortController().signal),
    write:<T,>(suffix:string,body:object,signal?:AbortSignal,method?:string)=>client.write<T>(base+suffix.slice(1),body,signal,method)
  }),[client,base]);
  const read=useStageRead<{gender:CharacterGender;observableIdentity:string;privateBackstory:string;outlets:{name:string;content:string;audience:string}[]}>(
    readOnly ? "cast/"+enc(actorId)+"/persona" : undefined);
  if (readOnly && (read.error instanceof Unavailable || read.error instanceof StudioError && read.error.error.code==="not_found"))
    return <small>No persona recorded.</small>;
  if (readOnly) return !read.data ? <Status read={read} label="My Persona"/> : <article class="stack">
    <p>Gender · {genderLabel(read.data.gender)}</p>
    <h3>Visible to Everyone</h3><p>{read.data.observableIdentity}</p>
    <h3>Private Background</h3><p>{read.data.privateBackstory}</p>
    {read.data.outlets.map(o=><p>{o.name} · {title(o.audience)} · {o.content}</p>)}</article>;
  return <PersonaEditor actorId={actorId} head={head} changed={refresh} client={personaClient}/>;
}
function UnrecordedMind({actorId,ownSeat,roster,rosterHead}:{
  actorId:string;ownSeat:boolean;roster?:Person;rosterHead:number
}) {
  const info=useStageRead<{displayName:string;gender?:CharacterGender;asOfStateSeq:number;
    location?:{displayName:string;entityId:string};roles:{displayName:string;type:string}[]}>(
    "entities/"+enc(actorId)+"/quick-inspector");
  const {go,veilOpen,save}=useStage();
  const current=roster?.gender && (!info.data || rosterHead>=info.data.asOfStateSeq) ?
    {gender:roster.gender,displayName:roster.canonicalName,asOfStateSeq:rosterHead} : info.data;
  if (!current) return <Status read={info} label="In the World"/>;
  const {asOfStateSeq:head,gender,displayName}=current;
  if (!gender) return <p role="alert">This record is not a character.</p>;
  return <section class="stack">
    <h2>{human(displayName)}</h2><p>This character has no recorded mind yet.</p>
    {veilOpen && <>
      <GenderEditor actorId={actorId} head={head} gender={gender}/>
      <CastingTier change={seatTier=>void save("cast/"+enc(actorId)+"/settings",{expectedHeadSeq:head,seatTier},
        "Character added to the cast ✓","PATCH")}/>
    </>}
    <h3>In the World</h3>
    {!info.data && <Status read={info} label="In the World"/>}
    {info.data?.location && <button onClick={()=>go("map",info.data!.location!.entityId)}>{info.data.location.displayName}</button>}
    {info.data?.roles?.map(r=><p>{title(r.type)} · {r.displayName}</p>)}
    <StagePanels slot="cast.dossier.tab" entityId={actorId}/>
    {ownSeat && <SeatPersona actorId={actorId} head={head}/>}
  </section>;
}
function Sheet({ actorId, person,people,head }: { actorId: string; person?: Person; people:readonly Person[];head:number }) {
  const { go,veilOpen,seatId } = useStage();
  const ownSeat = !!seatId && (actorId===seatId || person?.seatId===seatId);
  const publicOnly = !veilOpen && !ownSeat;
  const [selectedLens, show] = useState<typeof lenses[number]>(lenses[0]);
  const lens = publicOnly ? "In the World" : selectedLens;
  const [blind, scope] = useState("In This Scene");
  const root = "cast/" + enc(actorId);
  const read = useStageRead<Mind>(query(root + "/mind", {blindScope: publicOnly ? undefined : blind === "In This Scene" ? "in_scene" : "all_tracked"}));
  if (read.error instanceof Unavailable || read.error instanceof StudioError && read.error.error.code==="not_found")
    return <UnrecordedMind actorId={actorId} ownSeat={ownSeat} roster={people.find(p=>p.entityId===actorId)} rosterHead={head}/>;
  if (!read.data) return <Status read={read} label="Living Mind Sheet" />;
  const { rightNow, whatTheyKnow, whatTheyRemember, inTheWorld } = read.data;
  const subject = { actorId, root, head: read.data.asOfStateSeq ?? whatTheyRemember?.asOfStateSeq ?? head };
  return <>
    <Identity subject={subject} person={person} people={people} world={inTheWorld} gender={read.data.gender} />
    {publicOnly ? <h3>In the World</h3> : <Segments<typeof lenses[number]> items={ownSeat ? lenses : lenses.slice(0,4)} current={lens} change={show} />}
    {lens==="My Persona" ? <SeatPersona actorId={actorId} head={subject.head}/> : lens === "Right Now" ? <Now subject={subject} now={rightNow} people={people}/> :
      lens === "What They Know" ? <Knowledge subject={subject} knowledge={whatTheyKnow} scope={blind} choose={scope} /> :
      lens === "What They Remember" ? <Memories timeline={whatTheyRemember} subject={subject} /> :
        <section class="stack">
          {veilOpen && <LivedTime elapsed={inTheWorld.livedElapsedMs} root={root} head={subject.head}/>}
          <h3>Physical location</h3>
          <Breadcrumb hops={(inTheWorld.location?.breadcrumb ?? inTheWorld.locationBreadcrumb ?? []).map(h => ({ ...h, name: h.entityId === actorId ? actorName(person) : h.name }))}
            select={id => go(id===inTheWorld.placeId ? "map" : "belongings",id)} />
          <h3>Carried items</h3>
          {inTheWorld.inventory?.map(item => <button onClick={() => go("belongings",item.entityId)}>{human(item.name)}</button>)}
          {!inTheWorld.inventory?.length && <small>Nothing carried.</small>}
          <StagePanels slot="cast.dossier.tab" entityId={actorId} realityId={inTheWorld.realityId} />
          {veilOpen && <button onClick={() => go("sessions", person?.seatId ?? actorId)}>Open Standing Session</button>}
        </section>}
  </>;
}

type RosterPerson=Person & {inCurrentScene:boolean;placeName?:string;activeStakesBadge?:string};
export function LivingMindSheet() {
  const {focusId,go,veilOpen,seatId,media,readOnly,asOfStateSeq}=useStage();
  const [q,find]=useState("");
  const cast=useList<RosterPerson>("cast",{q:q.trim(),limit:50},q ? 180 : 0);
  const [choice,pick]=useState<RosterPerson>();
  const people=cast.data?.items ?? [];
  const id=focusId;
  const person=people.find(p=>p.entityId===id) ?? (choice?.entityId===id ? choice : undefined);
  const head=cast.data?.asOfStateSeq ?? asOfStateSeq;
  const own=!!seatId && (id===seatId || person?.seatId===seatId);
  const canEdit=veilOpen && !readOnly;
  const [editing,edit]=useState<string>();
  if (id) return <section class="stack">
    <div class="row"><button onClick={()=>{edit(undefined);go("cast");}}>← Cast Roster</button>
      {(canEdit || own) && <button aria-expanded={editing===id} onClick={()=>edit(editing===id ? undefined : id)}>
        {editing===id ? "View Dossier" : canEdit ? "Character Settings & Editing" : "My Persona"}</button>}</div>
    {editing===id && (canEdit || own) ?
      head==null ? <Status read={cast} label="Cast"/> : canEdit ?
        <Sheet people={people} head={head} key={id} actorId={id} person={person}/> :
        <SeatPersona key={id} actorId={id} head={head}/> :
      <CastMindDossier key={id} actorId={id} people={people}/>}
  </section>;
  const groups:[string,SeatTier?][]=[["In Current Scene"],["Principals","principal"],["Supporting","supporting"],["Extras","extra"],["Parked","parked"]];
  const seen=new Set<string>();
  return <section class="cast-roster stack">
    <h2>Cast Roster</h2>
    <input type="search" placeholder="Search cast" aria-label="Search cast" value={q}
      onInput={e=>{find(e.currentTarget.value);cast.reset();}}/>
    {!cast.data ? <Status read={cast} label="Cast"/> : !people.length ?
      <Empty action={veilOpen && !readOnly && <button onClick={()=>go("desk")}>Create Person or Item</button>}>No matching characters.</Empty> :
      groups.map(([name,tier])=>{
        const matches=people.filter(p=>{
          if (seen.has(p.entityId) || (tier ? p.seatTier!==tier : !p.inCurrentScene)) return false;
          seen.add(p.entityId);
          return true;
        });
        return matches.length ? <section key={name}><h3>{name}</h3>
          <div class="cast-grid">{matches.map(p=><button key={p.entityId} onClick={()=>{pick(p);go("cast",p.entityId);}}>
            {p.portraitMediaSha256 ? <img alt="" src={media(p.portraitMediaSha256)} loading="lazy"/> :
              <span class="cast-initial">{Array.from(actorName(p))[0]}</span>}
            <span><strong><i style={{background:p.speakerColor || "var(--accent)"}}/>{actorName(p)}</strong>
              {p.placeName && <small class="pill">{human(p.placeName,"Location")}</small>}
              {p.activeStakesBadge && <small class="pill" data-tone="info">{human(p.activeStakesBadge,"Active stakes")}</small>}
            </span>
          </button>)}</div>
        </section> : null;
      })}
    {cast.pagination}
  </section>;
}
