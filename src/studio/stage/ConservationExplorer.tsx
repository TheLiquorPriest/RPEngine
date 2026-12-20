// UX §6.3, API §4 and CORE §3.3. Render the single ordered chain from the
// kernel. Its transitive loads never create a second physical relationship.
import { useState } from "preact/hooks";
import type { EntityHead } from "../../kernel/cow/read";
import type { KernelRelation, PhysicalParentEdge } from "../../kernel/types";
import { enc } from "./client";
import { actorName, Empty, human, Selection, Status, title, useList, useStage, useStageRead } from "./state";

type Load = { massKg: number; volumeL: number };
type Hop = { entityId: string; name?: string };
export type Conservation = {
  breadcrumb: Hop[]; rollups: (Load & { entityId: string; capacity?: Partial<Load> })[];
  legalRelations: KernelRelation[]; physicalParent?: PhysicalParentEdge; asOfTurnSeq?: number;
};
export function Breadcrumb({ hops, select }: { hops: Hop[]; select(id: string): void }) {
  return <nav class="row st-trail" aria-label="Physical Location Breadcrumb">{hops.map((hop, i) => <>
    {i > 0 && <span aria-hidden="true">→</span>}
    <button onClick={() => select(hop.entityId)}>{human(hop.name, "Selected item")}</button>
  </>)}</nav>;
}
const labels: Record<string,string[]> = {
  owned_by: ["Owned by", "Owns"], granted_use: ["Granted Use", "May use"], home_place: ["Home", "Home of"],
  leased_to: ["Leased to", "Leases"], held_in_trust: ["Held in trust", "Holds in trust"], borrowed_from: ["Borrowed from", "Lent to"],
};
function LoadBar({ value, capacity, unit }: { value: number; capacity?: number; unit: string }) {
  return <label>{unit === "kg" ? "Mass" : "Volume"} · {value}{capacity != null && " / " + capacity} {unit}
    {capacity != null && capacity > 0 ? <progress max={capacity} value={value} /> : <small> · No capacity set</small>}</label>;
}
function Transfer({ entityId, head, realityId }: { entityId: string; head: number; realityId: string }) {
  const { busy, save } = useStage();
  const [destination, set] = useState<EntityHead>();
  const [mode, change] = useState("inside");
  const place = destination?.kind === "place";
  const edge = (id: string): PhysicalParentEdge => place ? { mode: "at_place", pose: { realityId, placeId: id } } :
    mode === "inside" ? { mode, parentEntityId: id } : mode === "upon" ? { mode, surfaceEntityId: id } :
      { mode: "part_of", hostEntityId: id };
  return <div class="st-panel stack">
    <h3>Move to a new location</h3>
    <Selection list="entities" label="destination" select={(_, item) => set(item)} value={destination?.entityId}
      filter={e => e.entityId !== entityId && ["person","place","container","vehicle","item"].includes(e.kind)} />
    <div class="row">
      {!place && <select aria-label="How to transfer" value={mode} onChange={e => change(e.currentTarget.value)}>
        <option value="inside">Inside</option><option value="upon">Upon</option><option value="part_of">Part of</option>
      </select>}
      {destination && <span>{place && "At "}{actorName(destination)}</span>}
      <button class="primary" disabled={!destination || busy} onClick={() => void save("entities/" + enc(entityId) + "/transfer",
        { physicalParent: edge(destination!.entityId), expectedHeadSeq: head, realityId }, "Transferred to " + actorName(destination))}>Transfer</button>
    </div>
  </div>;
}

export function ConservationExplorer() {
  const { focusId, go } = useStage();
  const [q, find] = useState("");
  const list = useList<EntityHead>("entities", { q: q.trim(), limit: 50 }, q ? 180 : 0);
  const items = list.data?.items ?? [];
  const target = focusId ?? items.find(e => e.kind === "item" || e.kind === "container")?.entityId ?? items[0]?.entityId;
  const read = useStageRead<Conservation>(target ? "entities/" + enc(target) + "/conservation" : undefined);
  const data = read.data;
  const select = (id: string) => go("conservation", id);
  const name = (id: string) => human(items.find(e => e.entityId === id)?.canonicalName ??
    data?.breadcrumb.find(h => h.entityId === id)?.name, "Selected item");
  const item = items.find(e => e.entityId === target);
  return <section class="stack">
    <h2>Conservation</h2>
    <div class="row">
      <input type="search" placeholder="Find an item, person or place" aria-label="Find an entity" value={q}
        onInput={e => { find(e.currentTarget.value); list.reset(); }} />
      <select aria-label="Inspect entity" value={target} onChange={e => select(e.currentTarget.value)}>
        {!item && <option value={target}>{target ? name(target) : "Choose an entity"}</option>}
        {items.map(e => <option value={e.entityId}>{actorName(e)} · {title(e.kind)}</option>)}
      </select>{list.pagination}
    </div>
    {!list.data ? <Status read={list} label="Entities" /> : !target ?
      <Empty action={<button onClick={() => go("gm")}>Create Person or Item</button>}>No matching entities are here yet.</Empty> :
      !data ? <Status read={read} label="Location" /> : <div class="st-split">
        <article class="stack">
          <h3>Physical location</h3>
          <Breadcrumb hops={data.breadcrumb.map(h => ({ ...h, name: h.name ?? name(h.entityId) }))} select={select} />
          {data.rollups.map((load,i) => <details class="st-panel" open={i === 0 || !!load.capacity} key={load.entityId}>
            <summary>{name(load.entityId)} · Contents</summary>
            <div class="stack">
              <LoadBar value={load.massKg} capacity={load.capacity?.massKg} unit="kg" />
              <LoadBar value={load.volumeL} capacity={load.capacity?.volumeL} unit="L" />
              {items.filter(e => {
                const p = e.physicalParent;
                return p && (p.mode === "inside" ? p.parentEntityId : p.mode === "upon" ? p.surfaceEntityId :
                  p.mode === "part_of" ? p.hostEntityId : undefined) === load.entityId;
              }).map(child => <button onClick={() => select(child.entityId)}>{actorName(child)}</button>)}
              {list.data?.nextCursor && <small>Contents shown from this page. Loads include all nested items.</small>}
            </div>
          </details>)}
        </article>
        <aside class="stack">
          <h3>Rights &amp; home</h3>
          {!data.legalRelations.length && <small>No ownership or home is recorded.</small>}
          {data.legalRelations.map(r => {
            const forward = r.fromEntityId === target;
            const other = forward ? r.toEntityId : r.fromEntityId;
            return <button class="st-right" onClick={() => select(other)}>
              <span class="pill">{labels[r.type]?.[forward ? 0 : 1] ?? title(r.type)}</span> {name(other)}
            </button>;
          })}
          {(!item || ["person","item","container","vehicle"].includes(item.kind)) &&
            <Transfer key={target} entityId={target} head={data.asOfTurnSeq ?? list.data.asOfTurnSeq} realityId={list.data.realityId} />}
        </aside>
      </div>}
  </section>;
}
