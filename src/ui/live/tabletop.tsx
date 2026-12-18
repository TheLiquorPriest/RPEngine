// 4.1.1 PLAN §§2B, 4. Use the indexed story scene and the current
// place's fixtures. Only recorded positions receive a square or a zone.
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { PlaceRecord, StagePerson } from "../../shared/api";
import { createStore, useSelect } from "../store";
import { useApp } from "../app";
import { replyOf } from "../client";
import { counted, errorWords } from "../words";

interface Table {
  name: string; summary?: string; place?: PlaceRecord; people?: StagePerson[];
}

export function MapView({ table }: { table: Table }) {
  const { place, people } = table;
  const fixtures = place?.features.fixtures ?? [];
  const present = place?.here.filter(row => row.kind === "person") ?? [];
  // Keep relative positions without allocating a cell for every empty
  // coordinate. Shared squares stack. Wider scenes scroll inside the map.
  const markers = [
    ...fixtures.map(f => ({ name: f.name, at: f.at, note: f.at.join(", "), person: false })),
    ...present.map(row => ({ name: row.name, at: row.square, person: true,
      note: row.zone || row.square?.join(", ") || row.words || "Present" })),
  ];
  const axis = (n: number) => [...new Set(markers.flatMap(m => m.at ? [m.at[n]!] : []))].sort((a, b) => a - b);
  const xs = axis(0), ys = axis(1);
  const cells = new Map<string, typeof markers>();
  for (const marker of markers) {
    const cell = marker.at?.join() ?? "unplaced";
    if (!cells.has(cell)) cells.set(cell, []);
    cells.get(cell)!.push(marker);
  }
  return <section>
    <small>Location</small>
    <h2>{table.name}</h2>
    <p>{table.summary}</p>
    <div class="g-map" style={{ gridTemplateColumns: "repeat(" + Math.max(1, xs.length) + ",minmax(6rem,1fr))" }}>
      {[...cells].map(([key, items]) => {
        const at = items[0]!.at;
        return <div key={key} style={at ? { gridColumn: xs.indexOf(at[0]) + 1, gridRow: ys.indexOf(at[1]) + 1 }
          : { gridRow: ys.length + 1, gridColumn: "1 / -1" }}>
          {items.map(item => <div class={item.person ? "g-person" : ""}>
            <strong>{item.name}</strong><p>{item.note}</p>
          </div>)}
        </div>;
      })}
      {!fixtures.length && !present.length && <p>No positions recorded.</p>}
    </div>
    <small>Perceptions</small>
    {people?.map(person => <div class="g-check"><strong>{person.name}</strong>
      <span>{counted(person.perceptions.length, "perception")}</span></div>)}
    {!people?.length && <p>No perceptions recorded.</p>}
  </section>;
}

const visible = createStore(true);
export function Tabletop({ chat, revision, stage }: {
  chat: string; revision: number; stage: ComponentChildren;
}) {
  const { client } = useApp();
  const active = useSelect(client.visible ?? visible, shown => shown);
  const [table, show] = useState<Table>({ name: "Tabletop" });
  const [problem, fail] = useState("");
  useEffect(() => {
    if (!active) return;
    const owner = new AbortController();
    const { signal } = owner;
    fail("");
    const report = (error: unknown) => { if (!signal.aborted) fail(errorWords(error)); };
    void client.call("GET /api/v1/chats/:chat/story", { chat }, { signal, query: { part: "scene" } }).then(replyOf)
      .then(async story => {
        if (signal.aborted) return;
        const fields = story.timeline.scene.items.find(s => s.id === story.current.scene)?.fields;
        const summary = typeof fields?.summary === "string" ? fields.summary : undefined;
        const location = fields?.place ?? fields?.location;
        const place = typeof location === "string" ? location :
          replyOf(await client.call("GET /api/v1/chats/:chat/state", { chat }, { signal })).hud?.place?.id;
        if (signal.aborted) return;
        show(old => ({ people: old.people, name: "Tabletop", summary }));
        if (!place) return;
        const record = replyOf(await client.call("GET /api/v1/chats/:chat/places/:place", { chat, place }, { signal }));
        if (!signal.aborted) show(old => ({ ...old, name: record.name, place: record }));
      }).catch(report);
    void client.call("GET /api/v1/chats/:chat/perceptions", { chat }, { signal, query: { count: 1 } }).then(replyOf)
      .then(result => { if (!signal.aborted) show(old => ({ ...old, people: result.turns.at(-1)?.people })); }).catch(report);
    return () => owner.abort();
  }, [client, chat, revision, active]);
  return <div class="g-columns"><div class="g-stack">
    {problem && <p role="alert">{problem}</p>}<MapView table={table} />
  </div><div class="g-stack">{stage}</div></div>;
}
