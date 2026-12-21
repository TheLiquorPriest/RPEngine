// UX §6.1, CORE §3.3, API §§3–4. Read one selected floor and at most one
// sensory envelope. Preserve unrelated shape properties and the pose's elevation.
import { useEffect, useState } from "preact/hooks";
import type { EntityHead } from "../../kernel/cow/read";
import type { PortalPermeability } from "../../kernel/types";
import { PageButtons, usePages } from "../workshop/state";
import { StagePanels } from "./StagePanels";
import { usePlaceDetail, PlaceTree, PlaceDossier, poseOf, nameOf, type Local, type Place } from "./PlaceDossier";
import { Unavailable } from "../shell/lens";
import { StudioError } from "../workshop/http";
import { enc, query, type Mutation, type Chronicle, type Page } from "./client";
import { actorName, Confirm, Empty, human, Selection, Status, title, useList, useNarrowScreen, useStage, useStageRead } from "./state";
import { MetricCanvas, tools, locate, snapPoint, type ElementKey, type Plan, type Point, type Portal, type Token, type Tool, type Zone, type TravelWay } from "./MetricCanvas";

type Focus = { actorId: string } | { turnSeq: number; beatIndex: number };
type Floor = Plan & { routes?: TravelWay[]; portals?: Portal[]; asOfStateSeq?: number };
type Envelope = { zones: Zone[]; partial: boolean };
const blank: Plan = { scaleMeters: 1, rooms: [], walls: [], fixtures: [], anchorZones: [] };
const permeability: PortalPermeability = {
  traversal: { state: "open" }, visual: { state: "clear" },
  acoustic: { attenuationDb: 0 },
};

function opening({ traversal }: PortalPermeability) {
  return traversal.state === "open" && traversal.clearanceM != null ? "cracked" : traversal.state;
}
function floorOrder(floor: EntityHead) {
  const name = actorName(floor).trim().toLowerCase();
  if (name === "sb") return -1;
  if (name === "roof") return 1;
  if (name === "grounds") return 2;
  return 0;
}

function PortalForm({ portal, floorId, point, busy, commit, remove }: {
  portal?: Portal; floorId: string; point?: Point; busy: boolean;
  commit(to: string, value: PortalPermeability, name: string): void; remove?(): void;
}) {
  const [to, set] = useState(portal?.toPlaceId ?? "");
  const [value, update] = useState(portal?.permeability ?? permeability);
  const [name, label] = useState("");
  const { traversal, visual, acoustic } = value;
  const state = opening(value);
  return <section class="st-panel stack">
    <h4>{portal ? "Edit portal" : "New portal"}</h4>
    {!portal && <><label>Door name<input aria-label="Door name" value={name} onInput={e => label(e.currentTarget.value)} /></label>
      <Selection list="places" label="destination" filter={e => e.entityId !== floorId} select={set} value={to} /></>}
    <div class="row">
      <label>Traversal<select aria-label="Traversal" value={state} onChange={e => {
        const choice = e.currentTarget.value;
        update({ ...value, traversal: { ...traversal, state: choice === "cracked" ? "open" : choice as typeof traversal.state,
          clearanceM: choice === "cracked" ? traversal.clearanceM ?? .1 : undefined } });
      }}>{state === "sealed" && <option value="sealed">Sealed</option>}{["open", "closed", "locked", "cracked", "barred"].map(n => <option value={n}>{title(n)}</option>)}</select></label>
      {state === "cracked" && <label>Opening (m)<input type="number" min="0" step="any" value={traversal.clearanceM}
        onInput={e => update({ ...value, traversal: { ...traversal, clearanceM: e.currentTarget.valueAsNumber } })} /></label>}
      <label>Visual<select value={visual.state} onChange={e => update({ ...value,
        visual: { ...visual, state: e.currentTarget.value as typeof visual.state } })}>
        {["clear", "tinted", "obscured", "opaque"].map(n => <option value={n}>{title(n)}</option>)}</select></label>
      <label>Acoustic loss (dB)<input type="number" min="0" step="any" value={acoustic.attenuationDb}
        onInput={e => update({ ...value, acoustic: { ...acoustic, attenuationDb: e.currentTarget.valueAsNumber } })} /></label>
    </div>
    <div class="row"><button class="primary" disabled={busy || !to || !(acoustic.attenuationDb >= 0) ||
      (state === "cracked" && !(traversal.clearanceM! > 0)) || (!portal && (!point || !name.trim()))}
      onClick={() => commit(to, value, name.trim())}>{portal ? "Save Portal" : "Add Portal"}</button>
      {remove && <Confirm label="Delete portal" target={name || "selected doorway"} accept={remove} />}</div>
  </section>;
}

export function FloorPlanMapEditor() {
  const { focusId, busy, save, veilOpen, readOnly } = useStage();
  const writable = veilOpen && !readOnly;
  const [inline,show] = useState(false);
  const [chosen, choose] = useState(focusId);
  const [search, find] = useState("");
  const places = useList<Place>("places", { limit: 50, q: search.trim() }, search ? 180 : 0);
  const [creating, create] = useState(false);
  const [name, edit] = useState("");
  const mobile = useNarrowScreen("(max-width: 1023px)");
  const [drawing, draw] = useState(false);
  useEffect(()=>{
    if (!drawing) return;
    const exit=(e:KeyboardEvent)=>{if (e.key==="Escape" && !document.querySelector("dialog[open]")) draw(false);};
    document.addEventListener("keydown",exit);
    return ()=>document.removeEventListener("keydown",exit);
  },[drawing]);
  if (!places.data && !search) return <Status label="Places" read={places} />;
  const floors = places.data?.items.toSorted((a,b) => floorOrder(a)-floorOrder(b) || actorName(a).localeCompare(actorName(b), "en", { numeric: true })) ?? [];
  const floorId = chosen ?? floors.find(f => f.hasFloorPlan)?.entityId ?? floors.find(f => f.place?.level === "floor" && floorOrder(f) === 0)?.entityId ?? floors[0]?.entityId;
  const clusters = mobile && !drawing && !inline;
  const elevator = floors.filter(f=>f.place?.level==="floor");
  const tree=<PlaceTree places={floors} active={floorId} choose={choose}/>;
  return <section class={"stack"+(mobile && drawing ? " st-full-map" : "")}>
    <div class="row st-heading"><h2>Atlas &amp; Maps</h2>
      {mobile && <button class="primary" onClick={() => draw(!drawing)}>{drawing ? "Done" : "Interact / Fullscreen Map"}</button>}
      {writable && <button aria-expanded={creating} onClick={() => create(!creating)}>New floor</button>}
    </div>
    {writable && creating && <form class="row" onSubmit={async e => {
      e.preventDefault();
      const result = await save<{ placeId: string; headSeq: number }>("places", { canonicalName: name, level: "floor",
        expectedHeadSeq: places.data?.asOfStateSeq }, "Floor created");
      if (result) { choose(result.placeId); create(false); edit(""); }
    }}><input required aria-label="Floor name" value={name} onInput={e => edit(e.currentTarget.value)} />
      <button disabled={busy}>Create floor</button></form>}
    {!drawing && <div class="row"><input type="search" aria-label="Search places" placeholder="Find a region, floor or room" value={search}
      onInput={e => { find(e.currentTarget.value); places.reset(); }} />{places.pagination}
      {mobile && <div class="row st-segments">
        <button aria-pressed={clusters} onClick={()=>show(false)}>Room List</button>
        <button aria-pressed={!clusters} onClick={()=>show(true)}>Floor Plan</button>
      </div>}
    </div>}
    {!places.data ? <Status label="Places" read={places} /> : !floorId ? <Empty>{search ? "No matching places." :
      writable ? "Choose New floor to draw a plan." : "No known places yet."}</Empty> :
      <div class="st-building">
        {!drawing && (mobile ? <details open={!!search}><summary>Room / Region List · {nameOf(floors.find(f=>f.entityId===floorId))}</summary>{tree}</details> : tree)}
        <div class="stack">
          {!!elevator.length && <nav class="row" aria-label="Floor elevator">{elevator.map(f =>
            <button aria-pressed={floorId === f.entityId} onClick={() => choose(f.entityId)}>{nameOf(f)}</button>)}</nav>}
          <FloorView key={floorId} floorId={floorId} places={places.data} clusters={clusters} choosePlace={choose} />
        </div>
      </div>}
  </section>;
}

function FloorView({ floorId, places, clusters, choosePlace }: { floorId: string; places: Page<Place>; clusters: boolean; choosePlace(id:string):void }) {
  const stage = useStage();
  const prefix = "places/" + enc(floorId);
  const read = useStageRead<Floor>(prefix + "/floor-plan");
  const detail = usePlaceDetail(prefix);
  const pages = usePages();
  const localList = !!detail.data && !detail.data.occupants;
  const roster = useStageRead<Page<Local>>(localList ?
    query("entities", {placeId:floorId,limit:25,cursor:pages.cursor}) : undefined);
  const writable = stage.veilOpen && !stage.readOnly;
  const recent = useStageRead<Chronicle>("chronicle?limit=5");
  const [focus, set] = useState<Focus>();
  const [tool, change] = useState<Tool>("Inspect");
  const [selected, select] = useState<ElementKey>();
  const [editMode, edit] = useState(false);
  const editing = writable && editMode && !clusters;
  const [name, label] = useState("");
  const [origin, start] = useState<Point>();
  const [person, choose] = useState<EntityHead>();
  const [portal, door] = useState<string>();
  const [created, remember] = useState<Portal[]>([]);
  const [x, setX] = useState(0), [y, setY] = useState(0);
  const [warning, warn] = useState("");
  const { busy, save } = stage;
  const actor = focus && "actorId" in focus ? focus.actorId : undefined;
  const sense = useStageRead<Envelope>(focus && query(prefix + "/sensory-envelope", "actorId" in focus ?
    { focusActorId: focus.actorId } : { focusTurnSeq: focus.turnSeq, focusBeatIndex: focus.beatIndex }));
  const clear = () => { set(undefined); select(undefined); door(undefined); start(undefined); };
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) { clear(); change("Inspect"); }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, []);
  const missing = read.error instanceof Unavailable || read.error instanceof StudioError && read.error.error.code === "not_found";
  const selectedPlace = detail.data ?? places.items.find(p=>p.entityId===floorId);
  const data = read.data;
  const { scaleMeters, walls, rooms, fixtures, anchorZones } = data ?? blank;
  const diagram = missing && !!detail.data?.ways?.length;
  const plan: Plan = { geometryMode:data?.geometryMode ?? (diagram ? "node_route_map" : "metric_grid"), scaleMeters, walls, rooms, fixtures, anchorZones };
  const revision = { expectedHeadSeq: data?.asOfStateSeq ?? places.asOfStateSeq, realityId: places.realityId };
  const here = new Map((roster.data?.items ?? []).filter(p=>p.presence!=="away" && p.kind!=="place").map(p=>[p.entityId,p]));
  for (const p of [...detail.data?.occupants ?? [],...detail.data?.items ?? [],...detail.data?.vehicles ?? []]) here.set(p.entityId,p);
  const occupants=[...here.values()];
  const tokens: Token[] = occupants.flatMap(p => {
    const pose = poseOf(p);
    return p.kind==="person" && pose ? [{id:p.entityId,name:nameOf(p),pose}] : [];
  });
  const portals = detail.data?.portals ?? data?.portals ?? created;
  const mapPortals = new Map(data?.portals?.map(p => [p.portalId,p]));
  for (const portal of portals) mapPortals.set(portal.portalId,portal);
  const names = new Map(places.items.map(p=>[p.entityId,nameOf(p)]));
  if (selectedPlace) names.set(floorId,nameOf(selectedPlace));
  const ways = detail.data?.ways?.map(w=>({from:w.fromPlaceId,to:w.toPlaceId,
    fromName:names.get(w.fromPlaceId),toName:names.get(w.toPlaceId),
    label:human(w.label,"Travel way")+" · "+title(w.way),weight:w.remainingKm})) ?? data?.routes ?? [];
  const current = portal ? mapPortals.get(portal) : undefined;
  const zones = sense.data?.zones;
  const local = zones?.find(z => z.hops === 0);
  const beats = recent.data?.items.flatMap(t => t.beats.filter(b => b.placeId === floorId).map(b =>
    ({ turnSeq: t.turnSeq, beatIndex: b.beatIndex, text: b.proseLiteral }))) ?? [];
  function mode(next: Tool) { clear(); change(next); label(""); warn(""); }
  async function persist(next: Plan, expectedHeadSeq = revision.expectedHeadSeq, afterUndo?: (result: Mutation) => Promise<void>) {
    const result = await save(prefix + "/floor-plan", { ...next, ...revision, expectedHeadSeq }, "Floor plan updated", "PUT", { afterUndo });
    if (result) mode("Inspect");
    return result;
  }
  async function place(id: string, p: Point) {
    if (!editing || busy) return;
    const previous = person?.entityId === id ? person.physicalParent : undefined;
    const old = tokens.find(t => t.id === id)?.pose ?? (previous?.mode === "at_place" ? previous.pose : undefined);
    const anchorZone = anchorZones.find(a => a.posM.x === p.x && a.posM.y === p.y)?.name ?? old?.anchorZone;
    const pose = { ...old, realityId: revision.realityId, placeId: floorId, anchorZone, posM: { ...p, z: old?.posM?.z ?? 0 } };
    if (await save("entities/" + enc(id) + "/pose", { ...revision, pose }, "Token placed", "PUT")) {
      mode("Inspect");
      set({ actorId: id });
    }
  }
  const i = selected?.index;
  function replace<T>(list: T[], item: T) {
    return i == null ? [...list, item] : list.map((v,k) => k === i ? item : v);
  }
  function draw(point: Point) {
    if (busy || !editing) return;
    const p = snapPoint(point,scaleMeters,plan.geometryMode==="hex_grid");
    const posM = { ...p, z: 0 };
    if (tool === "Portal") return start(p);
    if (tool === "Token") return person ? void place(person.entityId, p) : warn("Choose a character first.");
    if (tool !== "Wall" && !name.trim()) return warn("Name this " + tool.toLowerCase() + " first.");
    warn("");
    if (tool === "Zone") {
      const old = i == null ? undefined : anchorZones[i];
      void persist({ ...plan, anchorZones: replace(anchorZones, { ...old, posM: { ...p, z: old?.posM.z ?? 0 }, name }) });
    } else if (tool === "Fixture") {
      void persist({ ...plan, fixtures: replace(fixtures, { ...i == null ? {} : fixtures[i], name, posM }) });
    } else if (!origin) start(p);
    else if (tool === "Wall") {
      if (p.x === origin.x && p.y === origin.y) return warn("Choose another point for the end of the wall.");
      void persist({ ...plan, walls: replace(walls, { from: origin, to: p }) });
    } else if (tool === "Room") {
      if (p.x === origin.x || p.y === origin.y) return warn("Choose the opposite corner of the room.");
      void persist({ ...plan, rooms: replace(rooms, { ...i == null ? {} : rooms[i], name,
        posM: { x: Math.min(p.x, origin.x), y: Math.min(p.y, origin.y), z: 0 },
        width: Math.abs(p.x-origin.x)/scaleMeters, height: Math.abs(p.y-origin.y)/scaleMeters }) });
    }
  }
  function pick(key: ElementKey) {
    const zone = key.tool === "Zone" && anchorZones[key.index];
    mode(key.tool);
    edit(true);
    select(key);
    if (zone) { label(zone.name); door(zone.portalId); }
    else if (key.tool !== "Wall") label((key.tool === "Room" ? rooms : fixtures)[key.index]?.name ?? "");
  }
  function remove() {
    const key = tool === "Zone" ? "anchorZones" : tool === "Fixture" ? "fixtures" : tool === "Room" ? "rooms" : "walls";
    void persist({ ...plan, [key]: plan[key].filter((_,k) => k !== i) });
  }
  // The portal and the plan have separate receipts. An undo of the newer
  // receipt is itself a later edit affecting the same place. Reverse the other
  // half at exactly that resulting head, never at an unverified newer revision.
  function cache(p: Portal, remove = false) {
    remember(list => [...list.filter(v => v.portalId !== p.portalId), ...remove ? [] : [p]]);
  }
  function undoLanding(p: Portal & Mutation) {
    return async ({ headSeq }: Mutation) => {
      if (headSeq == null) throw Error("The updated branch revision is missing.");
      const result = await save("portals/" + enc(p.portalId), { ...revision, expectedHeadSeq: headSeq },
        "Portal and landing removed", "DELETE", { undo: p.receiptId });
      if (result) cache(p, true);
      else stage.show({ summary: "Landing removed. The portal still needs review." });
    };
  }
  async function savePortal(toPlaceId: string, permeability: PortalPermeability, name: string) {
    if (current) {
      const result = await save<Portal & { headSeq: number }>("portals/" + enc(current.portalId), { ...revision, permeability },
        "Portal updated", "PATCH", { afterUndo: async () => { cache(current); } });
      if (result) { cache(result); mode("Inspect"); }
      return;
    }
    if (!origin || anchorZones.some(z => z.name === name)) return warn("Choose a distinct name for this portal.");
    const result: (Portal & Mutation) | undefined = await save<Portal & Mutation & { headSeq: number }>("portals",
      { ...revision, fromPlaceId: floorId, toPlaceId, permeability }, "Portal created", "POST",
      { afterUndo: async () => { if (result) cache(result, true); } });
    if (result) {
      cache(result);
      const next = [...anchorZones, { name, portalId: result.portalId, posM: { ...origin, z: 0 } }];
      if (!await persist({ ...plan, anchorZones: next }, result.headSeq, undoLanding(result))) {
        mode("Inspect");
        warn("The portal exists, but its landing point wasn’t saved. Review the change before continuing.");
      }
    }
  }
  async function removePortal(p: Portal) {
    const linked = anchorZones.some(z => z.portalId === p.portalId);
    const first = linked && await persist({ ...plan, anchorZones: anchorZones.map(z =>
      z.portalId === p.portalId ? { name: z.name, posM: z.posM } : z) });
    if (linked && !first) return;
    const result = await save("portals/" + enc(p.portalId), first ? { ...revision, expectedHeadSeq: first.headSeq } : revision,
      "Portal deleted", "DELETE", { afterUndo: async ({ headSeq }) => {
        cache(p);
        if (!first) return;
        if (headSeq == null) throw Error("The updated branch revision is missing.");
        const restored = await save(prefix + "/floor-plan", { ...plan, ...revision, expectedHeadSeq: headSeq },
          "Portal and landing restored", "PUT", { undo: first.receiptId });
        if (!restored) stage.show({ summary: "Portal restored. Review its landing point." });
      } });
    if (result) { cache(p, true); mode("Inspect"); }
    else if (first) warn("The landing point was detached. The portal still exists.");
  }
  const legend = local && <div class="st-legend row">
    <span data-tone="warn">◢ Sightline</span>
    <span>Solid = Clear ≥ 38 dB · {local.acousticOverlay.clearRadiusM.toFixed(1)} m</span>
    <span>Dashed = Muffled 24–37 dB · {local.acousticOverlay.muffledRadiusM.toFixed(1)} m</span>
    <span>Below 24 dB · Out of Earshot</span>
    {!locate(plan,local.acousticOverlay.origin) && <small>Place the speaker on the plan to see their reach.</small>}
  </div>;
  const tokenButton = (t: Token) => <button aria-pressed={actor === t.id} onClick={() => set({ actorId: t.id })}>{t.name}</button>;
  return <div class="stack">
    {detail.error && <Status label="Place" read={detail}/>}
    <h3>{clusters ? "Room / Region List" : "Floor Plan"} · {nameOf(selectedPlace)}</h3>
    {!read.data && !missing && <Status label="Floor plan" read={read}/>}
    {!clusters && <div class="row">
      {writable && (missing || data) && <button aria-pressed={!!editing} onClick={() => { edit(!editing); mode("Inspect"); }}>Edit Map</button>}
      {legend}
      {missing && !diagram && <small>No plan recorded.{writable && " Use Edit Map to start drawing."}</small>}
      {editing && <><label>Geometry<select value={plan.geometryMode} disabled={busy}
        onChange={e=>void persist({...plan,geometryMode:e.currentTarget.value as Plan["geometryMode"]})}>
        <option value="metric_grid">Metric Grid</option><option value="hex_grid">Hex Grid</option>
        <option value="node_route_map">Node &amp; Route Map</option>
      </select></label><label>Grid snap<select value={scaleMeters} disabled={busy} onChange={e =>
        void persist({ ...plan, scaleMeters: Number(e.currentTarget.value) })}>
        {[.74, 1, 1.5, 3].map(value => <option value={value}>{value}m</option>)}</select></label>
        <label>Tool<select aria-label="Drawing tool" value={tool} onChange={e => mode(e.currentTarget.value as Tool)}>
          {tools.map(t => <option>{t}</option>)}</select></label></>}
    </div>}
    {editing && !clusters && tool !== "Inspect" && <div class="st-panel stack">
      {tool === "Token" ? <Selection list="cast" label="character" value={person?.entityId} select={(_, p) => choose(p)} /> :
        tool !== "Wall" && tool !== "Portal" && <label>{tool} name<input value={name} onInput={e => label(e.currentTarget.value)} /></label>}
      <small>{tool === "Wall" || tool === "Room" ? origin ? "Choose the end point." : "Choose two corners on the plan." :
        "Tap the plan to place this " + tool.toLowerCase() + "."} Coordinates snap to the grid.</small>
      <div class="row">
        <label>X (m)<input type="number" step="any" value={x} onInput={e => setX(e.currentTarget.valueAsNumber)} /></label>
        <label>Y (m)<input type="number" step="any" value={y} onInput={e => setY(e.currentTarget.valueAsNumber)} /></label>
        <button disabled={busy || !Number.isFinite(x+y)} onClick={() => draw({ x, y })}>Set point</button>
        {selected && <Confirm label={"Remove " + tool.toLowerCase()} target={name || tool + " " + (selected.index+1)} accept={remove} />}
        <button onClick={() => mode("Inspect")}>Cancel</button>
      </div>
    </div>}
    {warning && <p role="alert">{warning}</p>}
    {editing && !clusters && !!portals.length && <div class="row">{portals.map((p,index) =>
      <button aria-pressed={portal === p.portalId} onClick={() => { mode("Inspect"); door(p.portalId); }}>
        {human(anchorZones.find(z => z.portalId === p.portalId)?.name, "Portal " + (index+1))} · {title(opening(p.permeability))}
      </button>)}</div>}
    {editing && !clusters && (tool === "Portal" || current) && <PortalForm key={current?.portalId} portal={current}
      floorId={floorId} point={origin} busy={busy} commit={(to,v,n) => void savePortal(to,v,n)}
      remove={current && (() => void removePortal(current))} />}
    {localList && !roster.data && <Status read={roster} label="People on this floor" />}
    {clusters ? <>
      {rooms.map((room,i)=><article class="st-panel">{human(room.name ?? room.label,"Room "+(i+1))}</article>)}
      {[...new Set([...anchorZones.map(a => a.name), ...tokens.map(t => t.pose.anchorZone ?? "Elsewhere")])].map(group => {
        const here = tokens.filter(t => (t.pose.anchorZone ?? "Elsewhere") === group);
        return <article class="st-panel stack"><h3>{human(group,"Zone")} · {here.length} {here.length === 1 ? "person" : "people"}</h3>
          <div class="row">{here.map(tokenButton)}</div></article>;
      })}
      {!tokens.length && !anchorZones.length && !rooms.length && detail.data && <Empty>No visible rooms or zones here.</Empty>}
    </> : <>
      {(data || editing || diagram) && <MetricCanvas plan={plan} portals={[...mapPortals.values()]} routes={ways} people={tokens} active={actor} zone={local} editing={editing ? tool : "Inspect"}
        origin={origin} pick={editing ? pick : undefined} select={actorId => set({ actorId })} place={editing ? place : undefined} draw={draw} clear={clear} />}
      <div class="row">{tokens.map(tokenButton)}</div>
    </>}
    {localList && <PageButtons {...pages} next={roster.data?.nextCursor ?? null}/>}
    {beats.length > 0 && <label>Focus a beat<select aria-label="Focus a beat" value={focus && "turnSeq" in focus ? focus.turnSeq + ":" + focus.beatIndex : ""}
      onChange={e => {
        const [turnSeq,beatIndex] = e.currentTarget.value.split(":").map(Number);
        set(e.currentTarget.value ? { turnSeq,beatIndex } : undefined);
      }}><option value="">Choose a beat</option>{beats.map(b =>
        <option value={b.turnSeq + ":" + b.beatIndex}>Turn #{b.turnSeq} · {human(b.text,"Beat").slice(0,80)}</option>)}</select></label>}
    {focus && <aside class="st-panel stack">
      <div class="row"><h3>{actor ? tokens.find(t => t.id === actor)?.name : "Selected beat"}</h3>
        <button onClick={clear}>Clear focus</button></div>
      {!zones ? <Status label="Sight and sound" read={sense} /> : <>
        {clusters && legend}
        {!zones.length && <small>No observations were recorded for this focus.</small>}
        {zones.map(z => <p>{tokens.find(t => t.id === z.actorId)?.name ?? human(places.items.find(p => p.entityId === z.placeId)?.canonicalName,"Nearby")}
          {z.distanceM != null && " · " + z.distanceM.toFixed(1) + " m"}{z.hops ? " across doorway" : ""}
          {" · "}{z.clarity === "out_of_earshot" ? "Out of Earshot" : title(z.clarity)} · {z.visible ? "In sight" : "Out of sight"}</p>)}
        {sense.data?.partial && <small>Only part of this area could be shown.</small>}
      </>}
    </aside>}
    {detail.data && <PlaceDossier detail={detail} place={detail.data} places={places} here={occupants} choose={choosePlace} portals={portals} ways={ways}/>}
    <StagePanels slot="world.atlas.lens" entityId={floorId} realityId={places.realityId}/>
  </div>;
}
