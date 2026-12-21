// UX §§6.4–6.5, API §§4–5, CORE §5. The lens changes, the member entity
// does not. Promotion leaves every tier and private document with its author.
import { useState } from "preact/hooks";
import type { CompetenceEnvelope, Tier1WorkingSlot, Tier3GeologicalSelf, Tier3GrowthProposal, SeatTier, UnderstudyMode } from "../../kernel/types";
import { enc, query, type Person, type Page } from "./client";
import { actorName, Confirm, Empty, human, Segments, Status, title, useStage, useStageRead, useList } from "./state";
import { StudioError } from "../workshop/http";
import { usePages, PageButtons } from "../workshop/state";
import { Encode, MemoryEntry, type Memory } from "./EpistemicInspector";
import { PersonaEditor } from "../play/SceneTools";
import { Swatch, Claims, Strike } from "./MindControls";
import { Breadcrumb } from "./ConservationExplorer";
import { StagePanels } from "./StagePanels";

type Mind = {
  rightNow: { tier3: Tier3GeologicalSelf & { ideal?: string }; slots: Tier1WorkingSlot[];
    competence: CompetenceEnvelope; growth: Tier3GrowthProposal[] };
  whatTheyKnow: { grounded: Memory[]; believesWronglyWarped: Memory[]; rumor: Memory[]; blindTo: string[] };
  whatTheyRemember: Page<Memory> & { pendingCount: number };
  inTheWorld: { location?: {breadcrumb:{entityId:string;name:string}[]};locationBreadcrumb:{entityId:string;name:string}[]; inventory: { entityId: string; name: string }[];
    seatTier: SeatTier; understudyMode: UnderstudyMode; ensembleGroupId?: string; realityId: string };
};
type Subject = { actorId: string; root: string; head: number };
const tierNames = { principal: "Principal", ensemble_member: "Supporting Ensemble Group", extra: "Extra", parked: "Parked" };
const lenses = ["Right Now", "What They Know", "What They Remember", "In the World","My Persona"] as const;
function Identity({ subject, person, world, people }: { people:readonly Person[]; subject: Subject; person?: Person; world: Mind["inTheWorld"] }) {
  const { save, busy, onStepIntoSeat, media, veilOpen, crystallize } = useStage();
  const { root, actorId, head } = subject;
  const photos = useStageRead<Page<{ targetKind: string; mediaSha256: string }>>(!person?.portraitMediaSha256 ?
    query("media", { targetId: actorId }) : undefined);
  const portrait = person?.portraitMediaSha256 ?? photos.data?.items.find(p => p.targetKind === "entity_portrait")?.mediaSha256;
  const name = actorName(person);
  const ensemble = world.seatTier === "ensemble_member";
  const configure = (data: object) => save(root + "/settings", { ...data, expectedHeadSeq: head }, "Character updated", "PATCH");
  function promote() {
    if (world.ensembleGroupId) void save("cast/ensembles/" + enc(world.ensembleGroupId) + "/members/" + enc(actorId) + "/promote",
      { expectedHeadSeq: head }, name + " promoted to Principal");
  }
  return <div class="st-identity stack">
    <div class="row">
      {portrait ? <img class="st-portrait" src={media(portrait)} alt={name} /> : <span class="st-portrait">{name[0]}</span>}
      <div class="stack"><h2>{name}</h2>
        {!!person?.aliases?.length && <small>Era aliases · {person.aliases.map(a => human(a.alias)).join(" · ")}</small>}</div>
      {veilOpen && <button onClick={() => onStepIntoSeat(person?.seatId ?? actorId, name)}>Step Into Seat</button>}
      {crystallize && crystallize.completed<crystallize.total && <small class="pill" role="status">
        Distilling Character Perspectives · {crystallize.activeSceneReady && "Active Scene Ready · "}{crystallize.completed}/{crystallize.total} Complete</small>}
    </div>
    {veilOpen && <><div class="row">
      <label>Casting Tier<select disabled={busy} value={world.seatTier} onChange={e => {
        if (ensemble && e.currentTarget.value === "principal") promote();
        else void configure({ seatTier: e.currentTarget.value });
      }}>
        {Object.entries(tierNames).map(([k,v]) => <option value={k}
          disabled={ensemble ? k !== "principal" && k !== "ensemble_member" : k === "ensemble_member"}>{v}</option>)}
      </select></label>
      {world.seatTier!=="principal" && <button disabled={busy} onClick={()=>ensemble ? promote() : void configure({seatTier:"principal"})}>Promote → Principal</button>}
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
    <Swatch person={person} people={people} save={speakerColorOklch=>void configure({speakerColorOklch})}/></>}
  </div>;
}
function Slot({ slot, subject }: { slot: Tier1WorkingSlot; subject: Subject }) {
  const { busy, save } = useStage();
  const [draft, edit] = useState<{ text: string; head: number }>();
  return <div class="stack">
    <label>{title(slot.kind)}<textarea rows={2} maxLength={512} disabled={busy} value={draft?.text ?? slot.text}
      onInput={e => edit({ text: e.currentTarget.value, head: draft?.head ?? subject.head })} /></label>
    {draft && <div class="row">
      <button disabled={!draft.text.trim() || busy} onClick={async () => {
        if (await save(subject.root + "/tier1/" + enc(slot.slotId), { text: draft.text, expectedHeadSeq: draft.head },
          "Active mind updated", "PATCH")) edit(undefined);
      }}>Save</button><button onClick={() => edit(undefined)}>Cancel</button></div>}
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
      <button onClick={() => edit(text == null ? proposal.proposedText : undefined)}>{text == null ? "Edit" : "Cancel"}</button>
      <Confirm label="Strike" target={proposal.proposedText} accept={() => void decide("strike")} /></div>
  </article>;
}
function Now({ now, subject }: { now: Mind["rightNow"]; subject: Subject }) {
  const { tier3, competence } = now;
  const {veilOpen}=useStage();
  const roles=useStageRead<{roles:{officeTitle?:string;displayName:string;type:string}[]}>("entities/"+enc(subject.actorId)+"/quick-inspector");
  return <div class="st-split">
    <section class="stack">
      <h3>Core Convictions &amp; Self</h3>
      <p class="st-prose">{[tier3?.ideal, tier3?.voiceFingerprint, ...tier3?.coreConvictions ?? [],
        ...tier3?.scarsAndTraumas ?? [], ...tier3?.instinctiveReflexes ?? []].filter(Boolean).map(t => human(t)).join(" · ") ||
          "This character has no recorded convictions yet."}</p>
      <h3>Active mind</h3>
      {now.slots.slice(0,12).map(slot => !veilOpen ? <p>{slot.text}</p> : <Slot key={slot.slotId} slot={slot} subject={subject} />)}
      {!now.slots.length && <p>No active stakes are recorded for this scene.</p>}
    </section>
    <aside class="stack">
      <h3>Capabilities &amp; Limits</h3>
      {roles.error && <Status read={roles} label="Offices"/>}
      {roles.data?.roles?.filter(r=>r.type==="holds_office_in").map(r=><span class="pill">{r.officeTitle ?? "Holds office"} · {r.displayName}</span>)}
      {competence && <div class="row">{Object.entries(competence.domains).map(([key, domain]) =>
        <span class="pill" title={human(domain.basis)}>{title(key)} · {title(domain.tier)}</span>)}
        {competence.hardLimitations.map(limit => <span class="pill" data-tone="warn">{human(limit)}</span>)}
        {competence.authorityGrants.map(grant => <span class="pill">{typeof grant === "string" ? human(grant) :
          [title(grant.kind), grant.capMinorUnits == null ? "" : [grant.capMinorUnits, grant.currency, "minor units"].filter(v => v != null).join(" "),
            grant.scopeEntityIds ? "Limited scope" : "", grant.note && human(grant.note)].filter(Boolean).join(" · ")}</span>)}
        {!Object.keys(competence.domains).length && !competence.hardLimitations.length && !competence.authorityGrants.length &&
          <p>No special skills or limits recorded.</p>}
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
      {read.data.items.map(note => <button disabled={!!draft} aria-pressed={file === note.docPath}
        onClick={() => select(note.docPath)}>{human(note.docPath,"Private note")} · {note.bytes} bytes</button>)}
      {!draft && <button onClick={() => { select(""); start("", ""); }}>New note</button>}{read.pagination}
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
function Memories({ subject, timeline, navigation }: { subject: Subject; timeline: Mind["whatTheyRemember"]; navigation: preact.ComponentChildren }) {
  const [q, find] = useState("");
  const {veilOpen}=useStage(),[episode,inspect]=useState("");
  const [filter, change] = useState("All");
  const [tab, see] = useState("Timeline");
  const rows = timeline.items.filter(m => m.subjectiveText.toLowerCase().includes(q.toLowerCase()) &&
    (filter === "All" || filter === "Core" && m.retention !== "ephemeral" ||
      filter === "Imported" && ["migrated_v4","ingested_testimony"].includes(m.provenance.syntheticOrigin ?? "") ||
      title(m.retention) === filter || title(m.provenance.fidelityState) === filter));
  return <section class="stack">
    <small>Key lived experiences that shaped them, linked to source receipts</small>
    <Segments items={["Timeline", "Private Desk"]} current={tab} change={see} />
    {tab === "Timeline" ? <>
      <input type="search" placeholder="Search this page of memories" aria-label="Search memories" value={q} onInput={e => find(e.currentTarget.value)} />
      <Segments items={["All","Core","Scar","Oath","Secret","Vivid","Faded","Warped","Imported","Pending Reflection"]}
        current={filter} change={change} />
      {(filter === "All" || filter === "Pending Reflection") && <div class="row">
        Pending Reflection · {timeline.pendingCount}{veilOpen && timeline.pendingCount > 0 && <Encode actorId={subject.actorId} />}</div>}
      {filter !== "Pending Reflection" && (rows.length ? rows.map(m => <div>
        <MemoryEntry memory={m} />
        {veilOpen && m.episodeId && <button onClick={()=>inspect(m.episodeId!)}>Strike / Edit Source Memory</button>}
      </div>) : <p>No matching experiences on this page.</p>)}
      {episode && <Strike subject={subject} episodeId={episode} close={()=>inspect("")}/>}
      {navigation}
    </> : <Desk root={subject.root + "/desk"} />}
  </section>;
}

function SeatPersona({actorId,head}:{actorId:string;head:number}) {
  const {client,path,refresh}=useStage();
  return <PersonaEditor actorId={actorId} head={head} changed={refresh} client={{
    get:(suffix,signal)=>client.get(path(suffix.slice(1)),signal ?? new AbortController().signal),
    write:(suffix,body,signal,method)=>client.write(path(suffix.slice(1)),body,signal,method)
  }}/>;
}
function Sheet({ actorId, person,people,head }: { actorId: string; person?: Person; people:readonly Person[];head:number }) {
  const { go,veilOpen,busy,save } = useStage();
  const [lens, show] = useState<typeof lenses[number]>(lenses[0]);
  const [blind, scope] = useState("In This Scene");
  const pages = usePages();
  const root = "cast/" + enc(actorId);
  const read = useStageRead<Mind>(query(root + "/mind", { blindScope: blind === "In This Scene" ? "in_scene" : "all_tracked",
    cursor: lens === "What They Remember" ? pages.cursor : undefined }));
  if (person && read.error instanceof StudioError && read.error.error.code==="not_found") return <section class="stack">
    <h2>{actorName(person)}</h2><p>This character has no recorded mind yet.</p>
    {veilOpen && <button disabled={busy} onClick={()=>void save(root+"/settings",{expectedHeadSeq:head,seatTier:"principal"},
      "Promoted to Principal","PATCH")}>Promote → Principal</button>}
    <SeatPersona actorId={actorId} head={head}/>
  </section>;
  if (!read.data) return <Status read={read} label="Living Mind Sheet" />;
  const { rightNow, whatTheyKnow, whatTheyRemember, inTheWorld } = read.data;
  const subject = { actorId, root, head: whatTheyRemember.asOfStateSeq };
  return <>
    <Identity subject={subject} person={person} people={people} world={inTheWorld} />
    <Segments<typeof lenses[number]> items={lenses} current={lens} change={show} />
    {lens==="My Persona" ? <SeatPersona actorId={actorId} head={subject.head}/> : lens === "Right Now" ? <Now subject={subject} now={rightNow} /> :
      lens === "What They Know" ? <Knowledge subject={subject} knowledge={whatTheyKnow} scope={blind} choose={scope} /> :
      lens === "What They Remember" ? <Memories timeline={whatTheyRemember} subject={subject}
        navigation={<PageButtons {...pages} next={whatTheyRemember.nextCursor} />} /> :
        <section class="stack">
          <h3>Physical location</h3>
          <Breadcrumb hops={(inTheWorld.location?.breadcrumb ?? inTheWorld.locationBreadcrumb ?? []).map(h => ({ ...h, name: h.entityId === actorId ? actorName(person) : h.name }))}
            select={id => go("belongings",id)} />
          <h3>Carried items</h3>
          {inTheWorld.inventory.map(item => <button onClick={() => go("belongings",item.entityId)}>{human(item.name)}</button>)}
          {!inTheWorld.inventory.length && <small>Nothing carried.</small>}
          <StagePanels slot="cast.dossier.tab" entityId={actorId} realityId={inTheWorld.realityId} />
          {veilOpen && <button onClick={() => go("actors", person?.seatId ?? actorId)}>Open Standing Session</button>}
        </section>}
  </>;
}

export function LivingMindSheet() {
  const { focusId, go,veilOpen,seatId } = useStage();
  const [q, find] = useState("");
  const cast = useList<Person>("cast", { q: q.trim(), limit: 100 }, q ? 180 : 0);
  const [choice, pick] = useState<Person>();
  const people = cast.data?.items;
  const id = veilOpen ? focusId ?? people?.[0]?.entityId : seatId;
  const person = people?.find(p => p.entityId === id) ?? (choice?.entityId === id ? choice : undefined);
  return <section class="stack">
    <div class="row st-heading"><h3>Living Mind Sheet</h3>
      {veilOpen && <><input type="search" placeholder="Search cast" aria-label="Search cast" value={q} onInput={e => { find(e.currentTarget.value); cast.reset(); }} />
      {people && <select aria-label="Character" value={id} onChange={e => {
        const match = people.find(p => p.entityId === e.currentTarget.value);
        if (match) { pick(match); go("cast", match.entityId); }
      }}>{!people.some(p => p.entityId === id) && <option value={id}>{actorName(person)}</option>}
        {people.map(p => <option value={p.entityId}>{actorName(p)} · {tierNames[p.seatTier]}</option>)}</select>}
      {cast.pagination}</>}
    </div>
    {!people ? <Status read={cast} label="Cast" /> : !id ?
      !veilOpen ? <Empty>Choose your seat to view your character.</Empty> : <Empty action={<button onClick={() => go("gm")}>Create Person or Item</button>}>No matching character yet.</Empty> :
      <Sheet people={people} head={cast.data!.asOfStateSeq} key={id} actorId={id} person={person} />}
  </section>;
}
