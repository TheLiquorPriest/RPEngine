// UX §6.6, API §§2, 4, 6–7. Edit story records at their returned cut,
// and bind the world-clock confirmation to the exact preview and reality.
import { useState } from "preact/hooks";
import type { EntityHead } from "../../kernel/cow/read";
import type { RealityHeader } from "../../kernel/types";
import { enc, query, type Chronicle, type Mutation } from "./client";
import { actorName, Confirm, Empty, human, Segments, Selection, Status, title, useList, useStage, useStageRead } from "./state";
import { StagePanels } from "./StagePanels";

type Kind = "arcs" | "threads" | "horizons" | "quests";
type StoryRecord = { id: string; title: string; dueClockMs?: number; payload: {
  text?: string; order?: number; struck?: boolean; category?: string;
} };
const categories = { arcs: ["Arc","Premise","Chapter","Scene","Beat"], threads: ["Thread","Secret"],
  horizons: ["Horizon"], quests: ["Quest"] };
function StoryForm({ kind, record, head, close }: { kind: Kind; record?: StoryRecord; head: number; close(): void }) {
  const { save, busy } = useStage();
  const [expectedHeadSeq] = useState(head);
  const [name, set] = useState(record?.title ?? "");
  const [category, group] = useState(record?.payload.category ?? categories[kind][0]);
  const [text, edit] = useState(record?.payload.text ?? "");
  const [order, rank] = useState(record?.payload.order ?? 0);
  const [due, schedule] = useState(String(record?.dueClockMs ?? ""));
  return <form class="st-panel stack" onSubmit={async e => {
    e.preventDefault();
    const body = { title: name.trim(), payload: { ...record?.payload, category, text, order }, expectedHeadSeq,
      dueClockMs: due ? Number(due) : undefined };
    if (await save("story/" + kind + (record ? "/" + enc(record.id) : ""), body, category + " saved", record ? "PATCH" : "POST")) close();
  }}>
    <div class="row">
      <label>Kind<select value={category} onChange={e => group(e.currentTarget.value)}>
        {categories[kind].map(c => <option>{c}</option>)}</select></label>
      <label>Title<input required maxLength={512} value={name} onInput={e => set(e.currentTarget.value)} /></label>
      <label>Order<input type="number" value={order} onInput={e => rank(e.currentTarget.valueAsNumber)} /></label>
      {(kind === "horizons" || kind === "quests") && <label>Due at world time (ms)
        <input type="number" value={due} onInput={e => schedule(e.currentTarget.value)} /></label>}
    </div>
    <label>Notes<textarea rows={5} value={text} onInput={e => edit(e.currentTarget.value)} /></label>
    <div class="row"><button class="primary" disabled={busy || !name.trim()}>Save {human(category)}</button>
      <button type="button" onClick={close}>Cancel</button></div>
  </form>;
}
function Records({ kind }: { kind: Kind }) {
  const { save, busy } = useStage();
  const list = useList<StoryRecord>("story/" + kind);
  const [editing, edit] = useState<StoryRecord | "new">();
  if (!list.data) return <Status label={title(kind)} read={list} />;
  const head = list.data.asOfTurnSeq;
  function strike(r: StoryRecord) {
    void save("story/" + kind + "/" + enc(r.id), { expectedHeadSeq: head, payload: { ...r.payload, struck: !r.payload.struck } },
      r.payload.struck ? "Restored" : "Entry struck", "PATCH");
  }
  const create = <button class="primary" onClick={() => edit("new")}>Add {categories[kind][0]}</button>;
  return <section class="stack">
    {editing ? <StoryForm kind={kind} record={editing === "new" ? undefined : editing} head={head} close={() => edit(undefined)} /> :
      <div class="row">{create}
        {kind === "arcs" && <small>Choose Premise, Chapter, Scene or Beat in the editor.</small>}</div>}
    {!list.data.items.length && !editing && <p>No {kind} yet. Add one above to begin.</p>}
    {list.data.items.toSorted((a,b) => (a.payload.order ?? 0)-(b.payload.order ?? 0)).map(r =>
      <article class="st-panel stack" key={r.id}><small>{human(r.payload.category,categories[kind][0])}</small>
        <h3>{r.payload.struck ? <s>{human(r.title)}</s> : human(r.title)}</h3>
        <p class="st-prose">{human(r.payload.text, "")}</p>
        <div class="row"><button disabled={!!editing} onClick={() => edit(r)}>Edit</button>
          {r.payload.struck ? <button disabled={busy} onClick={() => strike(r)}>Restore</button> :
            <Confirm label="Strike" target={r.title} accept={() => strike(r)} />}</div>
      </article>)}
    {list.pagination}
  </section>;
}
function TriageItem({ item, head }: { item: EntityHead; head: number }) {
  const { busy, save } = useStage();
  const [mode, show] = useState("");
  const [name, edit] = useState(item.canonicalName);
  const [dest, select] = useState<EntityHead>();
  const change = async (data: object) => {
    if (await save("entities/" + enc(item.entityId), { ...data, expectedHeadSeq: head }, "Entity updated", "PATCH")) show("");
  };
  return <article class="st-panel stack"><h4>{actorName(item)} · {title(item.kind)}</h4>
    <div class="row">
      <button disabled={busy} onClick={() => void change({ standing: "canon" })}>Promote to Canon</button>
      <button aria-pressed={mode === "edit"} onClick={() => show("edit")}>Edit</button>
      <button aria-pressed={mode === "merge"} onClick={() => show("merge")}>Merge</button>
      <Confirm label="Retract" target={actorName(item)} accept={() => void change({ retract: true })} />
    </div>
    {mode === "edit" && <div class="row">
      <input aria-label="New name" value={name} onInput={e => edit(e.currentTarget.value)} />
      <button disabled={busy || !name.trim()} onClick={() => void change({ canonicalName: name.trim() })}>Save name</button>
    </div>}
    {mode === "merge" && <><Selection list="entities" label="merge target" value={dest?.entityId} select={(_,v) => select(v)}
      filter={e => e.kind === item.kind && e.entityId !== item.entityId} />
      {dest && <Confirm label="Merge into" target={actorName(dest)} accept={() => void change({ mergeIntoEntityId: dest.entityId })} />}</>}
  </article>;
}
export function Story() {
  const { subRoute, go } = useStage();
  const [kind, set] = useState<Kind>(subRoute === "quests" ? "quests" : "arcs");
  const triage = useList<EntityHead>("entities", { standing: "provisional" });
  return <section class="stack">
    <h2>Story &amp; Quests</h2>
    <div class="st-split">
      <div class="stack">
        <Segments items={["Arcs","Threads","Horizons","Quests"]} current={title(kind)} change={v => set(v.toLowerCase() as Kind)} />
        <Records key={kind} kind={kind} />
      </div>
      <aside class="stack"><h3>Provisional Entity Triage</h3>
        {!triage.data ? <Status read={triage} label="Provisional entries" /> :
          triage.data.items.length ? triage.data.items.map(item => <TriageItem item={item} head={triage.data!.asOfTurnSeq} key={item.entityId} />) :
            <Empty action={<button onClick={() => go("gm")}>Create Person or Item</button>}>No provisional entries need a decision.</Empty>}
        {triage.pagination}
      </aside>
    </div>
  </section>;
}

type Clock = { clockEpochMs: number; previousClockMs: number; headSeq: number; dryRun: boolean };
function Operations({ realityId }: { realityId: string }) {
  const { busy, save } = useStage();
  const [name, edit] = useState("");
  const [kind, choose] = useState("person");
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
      if (await save("gm/spawn", { kind, canonicalName: name.trim(), realityId }, "Created " + human(name))) edit("");
    }}>
      <h3>Create Person or Item</h3>
      <div class="row"><select aria-label="Create as" value={kind} onChange={e => choose(e.currentTarget.value)}>
        <option value="person">Person</option><option value="item">Item</option></select>
        <input aria-label="Name" placeholder="Name" maxLength={512} required value={name} onInput={e => edit(e.currentTarget.value)} />
        <button class="primary" disabled={busy || !name.trim()}>Create Person or Item</button></div>
    </form>
    <form class="st-panel stack" onSubmit={async e => {
      e.preventDefault();
      const result = await save<Mutation & { total: number; notation: string }>("gm/trial", { realityId, notation },
        "Trial resolved", "POST", { readOnly: true });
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
        {preview && <p>World time · {preview.previousClockMs / 60000} → {preview.clockEpochMs / 60000} minutes</p>}
        <button disabled={busy || !(elapsedMs > 0)} onClick={() => void advance()}>{preview ? "Advance World Clock" : "Preview"}</button>
        {preview && <button onClick={() => review(undefined)}>Cancel</button>}
      </div>
    </div>
  </div>;
}
function History({ realityId }: { realityId: string }) {
  const { edits, busy, undo } = useStage();
  const read = useStageRead<Chronicle>(query("chronicle", { limit: 1, realityId }));
  const rows = new Map([...(read.data?.gmEdits ?? []), ...edits.filter(e => e.realityId === realityId)].map(e => [e.receiptId,e]));
  return <div class="stack">
    <h3>Direct GM Edit History</h3>
    {!read.data?.gmEdits && <small>Showing changes made here since opening Stage.</small>}
    {read.error != null && <Status read={read} label="Edit history" />}
    {[...rows.values()].map(e => <div class="row st-panel">
      <span>{human(e.summary,"World edit")}</span>
      <button disabled={busy} onClick={() => void undo(e.receiptId,true,realityId).catch(() => undefined)}>Undo</button>
    </div>)}
    {read.data && !rows.size && <p>Undoable changes will appear here.</p>}
  </div>;
}
export function GmDesk() {
  const realities = useStageRead<RealityHeader[]>("realities?limit=200");
  const [id, select] = useState<string>();
  if (!realities.data) return <Status read={realities} label="Realities" />;
  const active = id ?? realities.data.find(r => r.activeScene)?.realityId ?? realities.data[0]?.realityId;
  return <section class="stack">
    <div class="row st-heading"><h2>GM Stewardship Desk</h2>
      {realities.data.length > 1 && <label>Reality<select value={active} onChange={e => select(e.currentTarget.value)}>
        {realities.data.map(r => <option value={r.realityId}>{human(r.label,"Unnamed reality")}</option>)}</select></label>}
    </div>
    {active ? <div class="st-split" key={active}>
      <Operations realityId={active} />
      <aside class="stack"><StagePanels slot="gm.desk.panel" realityId={active} /><History realityId={active} /></aside>
    </div> : <Empty>No reality is available for this branch.</Empty>}
  </section>;
}
