// UX §6.2, CORE §3.3, API §§3–4. Read one selected floor and at most one
// sensory envelope. Preserve unrelated shape properties and the pose's elevation.
import { useEffect, useState } from "preact/hooks";
import type { EntityHead } from "../../kernel/cow/read";
import type { PortalPermeability } from "../../kernel/types";
import { StudioError } from "../workshop/http";
import { enc, query, type Mutation, type Chronicle, type Page, type Person } from "./client";
import { actorName, Confirm, Empty, human, Selection, Status, title, useList, useNarrowScreen, useStage, useStageRead } from "./state";
import { MetricCanvas, tools, locate, type ElementKey, type Plan, type Point, type Portal, type Token, type Tool, type Zone } from "./MetricCanvas";

type Focus = { actorId: string } | { turnSeq: number; beatIndex: number };
type Floor = Plan & { portals?: Portal[]; asOfStateSeq?: number };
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

function KnownPlaces() {
  const [q,find]=useState("");
  const locations=useList<{displayName:string;entityId:string}>("entities/picker",{kinds:"place",q,limit:25},q ? 180 : 0);
  const [place,set]=useState("");
  const view=useStageRead<{displayName:string;location?:{displayName:string}}>(place ? "entities/"+enc(place)+"/quick-inspector" : undefined);
  return <section class="stack"><h2>Atlas &amp; Maps</h2><h3>Room / Region List</h3>
    <input type="search" aria-label="Find a place" value={q} onInput={e=>{find(e.currentTarget.value);locations.reset();}}/>
    {!locations.data ? <Status read={locations} label="Places"/> : locations.data.items.map(p=>
      <button aria-pressed={p.entityId===place} onClick={()=>set(p.entityId)}>{p.displayName}</button>)}
    {locations.pagination}
    {place && (!view.data ? <Status read={view} label="Place"/> : <article class="st-panel"><h3>{view.data.displayName}</h3>
      {view.data.location?.displayName}</article>)}
  </section>;
}
export function FloorPlanMapEditor() {
  return useStage().veilOpen ? <Atlas/> : <KnownPlaces/>;
}
function Atlas() {
  const { focusId, busy, save } = useStage();
  const [chosen, choose] = useState(focusId);
  const [search, find] = useState("");
  const places = useList<EntityHead>("places", { limit: 100, q: search.trim() }, search ? 180 : 0);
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
  const floorId = chosen ?? floors.find(f => f.place?.level === "floor" && floorOrder(f) === 0)?.entityId ?? floors[0]?.entityId;
  const clusters = mobile && !drawing;
  return <section class={"stack"+(mobile && drawing ? " st-full-map" : "")}>
    <div class="row st-heading"><h2>Atlas &amp; Maps</h2>
      {mobile && <button class="primary" onClick={() => draw(!drawing)}>{drawing ? "Done" : "Interact / Fullscreen Map"}</button>}
      <button aria-expanded={creating} onClick={() => create(!creating)}>New floor</button>
    </div>
    {creating && <form class="row" onSubmit={async e => {
      e.preventDefault();
      const result = await save<{ placeId: string; headSeq: number }>("places", { canonicalName: name, level: "floor",
        expectedHeadSeq: places.data?.asOfStateSeq }, "Floor created");
      if (result) { choose(result.placeId); create(false); edit(""); }
    }}><input required aria-label="Floor name" value={name} onInput={e => edit(e.currentTarget.value)} />
      <button disabled={busy}>Create floor</button></form>}
    <div class="row"><input type="search" aria-label="Search floors" placeholder="Find a floor or room" value={search}
      onInput={e => { find(e.currentTarget.value); places.reset(); }} />{places.pagination}
      <h3>{clusters ? "Room / Region List" : "Floor Plan"} · {human(floors.find(p => p.entityId === floorId)?.canonicalName, "Selected place")}</h3>
    </div>
    {!places.data ? <Status label="Places" read={places} /> : !floorId ? <Empty>Choose New floor to draw a plan.</Empty> :
      <div class="st-building">
        <nav class="st-floors" aria-label="Floor elevator">{floors.map(f =>
          <button aria-pressed={floorId === f.entityId} onClick={() => choose(f.entityId)}>{actorName(f)}</button>)}</nav>
        <FloorView key={floorId} floorId={floorId} places={places.data} clusters={clusters} />
      </div>}
  </section>;
}

function FloorView({ floorId, places, clusters }: { floorId: string; places: Page<EntityHead>; clusters: boolean }) {
  const stage = useStage();
  const prefix = "places/" + enc(floorId);
  const read = useStageRead<Floor>(prefix + "/floor-plan");
  const roster = useList<Person>("cast", { placeId: floorId, limit: 100 });
  const recent = useStageRead<Chronicle>("chronicle?limit=5");
  const [focus, set] = useState<Focus>();
  const [tool, change] = useState<Tool>("Inspect");
  const [selected, select] = useState<ElementKey>();
  const [editing, edit] = useState(false);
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
  const missing = read.error instanceof StudioError && read.error.error.code === "not_found";
  if (!read.data && !missing) return <Status label="Floor plan" read={read} />;
  const data = read.data;
  const { scaleMeters, walls, rooms, fixtures, anchorZones } = data ?? blank;
  const plan: Plan = { geometryMode:data?.geometryMode ?? "metric_grid", scaleMeters, walls, rooms, fixtures, anchorZones };
  const revision = { expectedHeadSeq: data?.asOfStateSeq ?? places.asOfStateSeq, realityId: places.realityId };
  const tokens: Token[] = (roster.data?.items ?? []).flatMap(p => p.presence !== "away" && p.physicalParent?.mode === "at_place" ?
    [{ id: p.entityId, name: actorName(p), pose: p.physicalParent.pose }] : []);
  const portals = data?.portals ?? created;
  const current = portals.find(p => p.portalId === portal);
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
    if (busy) return;
    const p = { x: Math.round(point.x/scaleMeters)*scaleMeters, y: Math.round(point.y/scaleMeters)*scaleMeters };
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
    {!clusters && <div class="row">
      <button aria-pressed={editing} onClick={() => { edit(!editing); mode("Inspect"); }}>Edit Map</button>
      {legend}
      {missing && <small>No plan yet. Use Edit Map to start drawing.</small>}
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
    {!roster.data && <Status read={roster} label="People on this floor" />}
    {clusters ? <>
      {rooms.map((room,i)=><article class="st-panel">{human(room.name ?? room.label,"Room "+(i+1))}</article>)}
      {[...new Set([...anchorZones.map(a => a.name), ...tokens.map(t => t.pose.anchorZone ?? "Elsewhere")])].map(group => {
        const here = tokens.filter(t => (t.pose.anchorZone ?? "Elsewhere") === group);
        return <article class="st-panel stack"><h3>{human(group,"Zone")} · {here.length} {here.length === 1 ? "person" : "people"}</h3>
          <div class="row">{here.map(tokenButton)}</div></article>;
      })}
      {!tokens.length && !anchorZones.length && !rooms.length && roster.data && <Empty>Use Floor Plan to add a zone or place a character.</Empty>}
    </> : <>
      <MetricCanvas plan={plan} people={tokens} active={actor} zone={local} editing={editing ? tool : "Inspect"}
        origin={origin} pick={editing ? pick : clear} select={actorId => set({ actorId })} place={(id,p) => void place(id,p)} draw={draw} clear={clear} />
      <div class="row">{tokens.map(tokenButton)}</div>
    </>}
    {roster.pagination}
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
  </div>;
}
