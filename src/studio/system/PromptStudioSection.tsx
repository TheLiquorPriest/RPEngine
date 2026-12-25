// UX §§8, 9.4, API §§8, 11.2. Arrange monotone slots and compare the compiler’s measured prefixes.
import { useUnsavedChanges } from "../shell/SheetStack";
import { useState } from "preact/hooks";
import type { Reader, StudioScope } from "../wiki/reader";
import { MacroField } from "../macros/UniformMacroEditor";
import { StudioError } from "../workshop/http";
import { Action, Checks, useRead, query, branch, Choice, count, id, Problem, ReadStatus, title, useAction, useGet, useWatch,
  type SectionProps, type Story } from "./controls";

type Slot = { id: string; slot: string; zone: number; content: string; volatility?: string; orderIndex?: number };
type Difference = { zone: number; nextBlockId?: string; previousBlockId?: string; blockIds?: string[]; firstDivergentByte?: number };
type Turn = { turnSeq: number; ratio?: number; change?: Difference };
type Breakdown = { note?: Note & {zone:number}; closingCraftReminder?: {roles:string[];enabled:boolean}; slots: Slot[]; zones: { zone: number; estimatedTokens: number }[];
  turns: Turn[]; prefixBreak?: Difference; unchangedPrefixRatio?: number; cacheHitRatio?: number };
type Note = { scope: string; text: string };
type Scoped = SectionProps & { story: Story };
const closingSlot = "POST_HISTORY_CRAFT";
const slotName = (name:string) => name === closingSlot ? "Closing Craft Reminder" : title(name,"Prompt block");
const zones = ["Static", "Session", "Scene", "Current Turn"];
const examples = ["Role guidance, Blueprint guidance and tool schemas", "Origin lens, enduring identity and canon",
  "Place, scene references and recalled memories", "Working mind, clock, perceptions and latest beat"];
const volatility = ["static", "session_stable", "working_set", "volatile"];
const percent = (ratio: number) => count(Math.round(ratio * 1000) / 10) + "%";

function Director({ client, story, refresh, reader, scope }: Scoped & Options & { refresh(): void }) {
  const path = branch(story) + "/director-note";
  const read = useGet<Note>(client, path);
  const [draft, edit] = useState<Note>();
  const value = draft ?? read.data;
  useUnsavedChanges(!!draft);
  if (!value) return <ReadStatus {...read} label="Director’s Note" />;
  return <section class="sys-card stack">
    <h2>Director’s Notes</h2>
    <small>For the Author, Narrator and GM only.</small>
    <Choice label="Applies to" value={value.scope} onChange={scope => edit({ ...value, scope })}
      options={[["scene","This Scene / Next Turn"], ["chapter","This Chapter"], ["branch","Whole Branch"]]} />
    <span class="pill">{value.scope === "branch" ? "Zone 1 · Branch pillar · refreshes session cache once" :
      value.scope === "chapter" ? "Zone 2 · Carries across scenes" : "Zone 3 · Instant · zero cache break"}</span>
    {reader && scope ? <MacroField {...scope} reader={reader} template={value.text} fixedZone
      cacheZone={value.scope === "branch" ? 1 : value.scope === "chapter" ? 2 : 3}
      onChange={text => edit({ ...value,text })} /> :
      <textarea aria-label="Director’s Note" value={value.text} rows={4} onInput={e => edit({ ...value, text: e.currentTarget.value })} />}
    <Action done="Note saved" disabled={!draft} perform={async () => {
      await client.write(path, { text:value.text,scope:value.scope }, undefined, "PUT");
      edit(undefined);
      read.refresh();
      refresh();
    }}>Save note</Action>
  </section>;
}

function Diagnostics({ data }: { data: Breakdown }) {
  const [current, previous] = data.turns;
  const delta = current?.change ?? data.prefixBreak;
  const changed = delta?.nextBlockId || delta?.previousBlockId || delta?.blockIds?.[0];
  const item = data.slots.find(s => s.id === changed);
  return <section class="sys-card stack">
    <h2>Cache-Prefix Break Diagnostics</h2>
    {current && previous && <p>Turn {previous.turnSeq} → Turn {current.turnSeq}
      {previous.ratio != null && current.ratio != null && " · " + percent(previous.ratio) + " → " + percent(current.ratio)}</p>}
    {data.unchangedPrefixRatio != null && <small>{percent(data.unchangedPrefixRatio)} unchanged in the last saved prefix</small>}
    {delta ? <div class="callout" data-tone="warn">
      <strong>{current?.change ? "Turn" : "Saved prompt"} · Zone {delta.zone} · {item ? slotName(item.slot) : "Changed block"}</strong>
      {delta.firstDivergentByte != null && <p>First different byte · {count(delta.firstDivergentByte)}</p>}
      <details><summary>Technical IDs</summary><pre>{JSON.stringify(delta, null, 2)}</pre></details>
    </div> : <p>{previous ? "No recorded prefix break." : "Two recorded turns are needed to compare cache hits."}</p>}
  </section>;
}

function Canvas({ data, story, client, refresh }: Scoped & { data: Breakdown; refresh(): void }) {
  const [draft, set] = useState<Slot[]>();
  const [checks, mark] = useState<Record<string, { content: string; zone: number; valid: boolean }>>({});
  const slots = draft ?? data.slots;
  const save = useAction();
  useUnsavedChanges(!!draft,save.busy);
  function move(key: string, zone: number, before?: string) {
    const item = slots.find(s => s.id === key);
    if (!item || key === before || item.slot === closingSlot && zone !== 3) return;
    const result = slots.filter(s => s !== item);
    result.splice(before ? result.findIndex(s => s.id === before) : result.length, 0, { ...item, zone });
    set(result);
  }
  function verified(slot: Slot) {
    if (slot.volatility && volatility.indexOf(slot.volatility) > slot.zone) return false;
    if (!slot.content.includes("{{")) return true;
    const check = checks[slot.id];
    return check && check.content === slot.content && check.zone === slot.zone ? check.valid : undefined;
  }
  return <>
    <div class="row"><h2>Prompt Cache Layers</h2>
      {draft && <small>Token counts reflect the last save.</small>}</div>
    {zones.map((label, zone) => {
      const group = slots.filter(s => s.zone === zone && s.slot !== "craft-preset");
      const total = data.zones.find(z => z.zone === zone)?.estimatedTokens;
      return <article key={label} class="sys-card stack" onDragOver={e => e.preventDefault()} onDrop={e => {
        e.preventDefault();
        move(e.dataTransfer!.getData("application/x-prompt-slot"), zone);
      }}>
        <div class="row"><h3>Zone {zone} · {label}</h3>
          {total != null && <span class="pill">{count(total)} tokens</span>}</div>
        <small>{examples[zone]}</small>
        {group.map((slot, index) => {
          const valid = verified(slot);
          return <div key={slot.id} class="sys-line stack" draggable
            onDragStart={e => e.dataTransfer!.setData("application/x-prompt-slot", slot.id)}
            onDrop={e => {
              e.preventDefault();
              e.stopPropagation();
              move(e.dataTransfer!.getData("application/x-prompt-slot"), zone, slot.id);
            }}>
            <div class="row">
              <strong>{slotName(slot.slot)}</strong>
              <span class="pill" data-tone={valid ? "pos" : "warn"}>@cacheZone · {valid == null ? "Check macros" : valid ? "Valid" : "Review zone"}</span>
              <button disabled={!index} onClick={() => move(slot.id, zone, group[index - 1].id)}>Move up</button>
              <button disabled={index === group.length - 1} onClick={() => move(slot.id, zone, group[index + 2]?.id)}>Move down</button>
              {slot.slot !== closingSlot && <Choice label="Zone" value={String(zone)} options={zones.map((z,n) => [String(n),z])}
                onChange={value => move(slot.id, Number(value))} />}
            </div>
            <textarea aria-label={slotName(slot.slot)} rows={3} value={slot.content} onInput={e =>
              set(slots.map(s => s === slot ? { ...s, content: e.currentTarget.value } : s))} />
            {slot.content.includes("{{") && <Action perform={async () => {
              const response = await client.write<{ results: { cacheZoneRank: number; diagnostics: { severity: string }[] }[] }>(
                "/worlds/" + id(story.worldId) + "/macros/evaluate",
                { branchId: story.branchId, surface: "markdown_prose", template: slot.content, audiences: ["omniscient"], cacheZone: zone });
              const valid = response.results.length > 0 && response.results.every(r =>
                r.cacheZoneRank <= zone && !r.diagnostics.some(d => d.severity === "error"));
              mark(old => ({ ...old, [slot.id]: { content: slot.content, zone, valid } }));
            }}>Validate macros</Action>}
            <button onClick={() => set(slots.filter(s => s !== slot))}>Remove block</button>
          </div>;
        })}
        <form class="row" onSubmit={e => {
          e.preventDefault();
          const label = String(new FormData(e.currentTarget).get("label")).trim();
          if (!label) return;
          set([...slots, { id: crypto.randomUUID(), zone, slot: label.replaceAll(" ", "-"), content: "" }]);
          e.currentTarget.reset();
        }}>
          <label>Block name<input name="label" required maxLength={128} pattern="[a-zA-Z0-9 .\-]+" /></label>
          <button>Add block</button>
        </form>
        {zone < 3 && <small class="eyebrow">Cache Breakpoint {zone + 1}</small>}
      </article>;
    })}
    <div class="row">
      <button class="primary" disabled={!draft || save.busy || slots.some(s => !verified(s))}
        onClick={() => save.run(async () => {
          await client.write(branch(story) + "/prompt-studio", { slots: slots.map((s, orderIndex) => ({ ...s, orderIndex })) }, undefined, "PUT");
          set(undefined);
          refresh();
        })}>Save prompt</button>
      <button disabled={!draft || save.busy} onClick={() => set(undefined)}>Discard edits</button>
      <Problem error={save.error} />
    </div>
  </>;
}

const roles = ["narrator","author","co-writer","editor","gm","co-gm","keeper","clerk","stage-director","referee","workshop-architect"];
function Reminder({ client, story, data, refresh }: Scoped & { data: Breakdown; refresh(): void }) {
  const saved = data.closingCraftReminder;
  const [chosen, choose] = useState<string[]>(saved?.roles ?? ["narrator"]);
  const [enabled, set] = useState(saved?.enabled ?? true);
  const slot = data.slots.find(s => s.slot === closingSlot);
  const [text, edit] = useState<string>();
  useUnsavedChanges(text!=null || enabled!==(saved?.enabled ?? true) ||
    JSON.stringify(chosen)!==JSON.stringify(saved?.roles ?? ["narrator"]));
  const file = useRead(async signal => {
    if (slot) return slot.content;
    try {
      const content = await client.get<{content:string}>("/guidance/artifacts/content" +
        query({ ...story, path:".prompts/closing-craft-reminder.md",full:true }),signal);
      return content.content;
    } catch (error) {
      if (error instanceof StudioError && error.error.code === "not_found") return "";
      throw error;
    }
  },[client,story,slot]);
  return <section class="sys-card stack">
    <h2>Closing Craft Reminder</h2>
    <div class="row"><span class="pill">Zone 3 · Current Turn</span><small>Narrator only by default. Cast never receives this.</small></div>
    <Checks label="Include a closing reminder" selected={enabled} change={set} />
    {file.data == null ? <ReadStatus {...file} label="Reminder" /> :
      <label>Reminder<textarea rows={4} value={text ?? file.data} onInput={e => edit(e.currentTarget.value)} /></label>}
    <div class="sys-grid">{roles.map(role => <Checks label={role === "gm" ? "GM" : title(role)}
      selected={chosen.includes(role)} change={on => choose(on ? [...chosen,role] : chosen.filter(r => r !== role))} />)}</div>
    <div class="row">
      <button onClick={() => choose(["narrator"])}>Narrator only</button>
      <Action primary done="Reminder saved" disabled={enabled && !chosen.length || file.data == null} perform={async () => {
        const base = branch(story);
        const current = await client.get<Breakdown>(base + "/prompt-cache-layers");
        const slots = [...current.slots];
        if (text != null) {
          const i = slots.findIndex(s => s.slot === closingSlot);
          const next = { id:slot?.id ?? crypto.randomUUID(), slot:closingSlot, content:text, zone:3, roles:chosen };
          if (i === -1) slots.push(next);
          else slots[i] = { ...slots[i], ...next };
        }
        await client.write(base + "/prompt-studio",{ slots,closingCraftReminder:{ enabled,roles:chosen } },undefined,"PUT");
        edit(undefined);
        refresh();
      }}>Save reminder</Action>
    </div>
  </section>;
}

type Options = { directing?: boolean; inspector?: boolean; reader?: Reader; scope?: StudioScope };
// Reading a filtered stack and editing the complete document are separate
// operations so one role can never overwrite another role's hidden blocks.
function Inspector({ client,story }: Scoped) {
  const [role, select] = useState("narrator");
  const path = branch(story) + "/prompt-cache-layers" + query({seatId:role});
  const read = useWatch<Breakdown>(client,path,10000);
  const data = read.data;
  return <>
    <div class="row"><h2>Prompt Cache Layers</h2>
      <Choice label="Preview role" value={role} onChange={select}
        options={roles.map(name => [name,name === "gm" ? "GM" : title(name)])} />
      <button onClick={read.refresh}>Refresh</button>
    </div>
    {!data ? <ReadStatus {...read} label="Compiled prompt" /> : <>
      <Problem error={read.error} />
      <div class="sys-grid cache-stack">{zones.map((label,zone) => {
        const total = data.zones.find(row => row.zone === zone)?.estimatedTokens;
        const slots = data.slots.filter(s => s.zone === zone);
        return <article class="sys-card stack">
          <h3>{label}</h3>
          <small class="pill">@cacheZone · {zone}</small>
          <strong>{total == null ? "Count unavailable" : count(total) + " tokens"}</strong>
          <small>{examples[zone]}</small>
          {slots.map(row => <details key={row.id}>
            <summary>{slotName(row.slot)}</summary><pre>{row.content}</pre>
          </details>)}
          {data.note?.zone === zone && <details><summary>Director’s Notes</summary><pre>{data.note.text}</pre></details>}
          {zone === 3 && data.closingCraftReminder?.enabled && data.closingCraftReminder.roles.includes(role) &&
            !slots.some(s => s.slot === closingSlot) && <small>Closing Craft Reminder · Enabled for this role</small>}
        </article>;
      })}</div>
      {data.cacheHitRatio != null && <p>{percent(data.cacheHitRatio)} cache hit rate</p>}
      <Diagnostics data={data} />
    </>}
  </>;
}
function Studio(props: Scoped & Options) {
  const read = useWatch<Breakdown>(props.client, branch(props.story) + "/prompt-cache-layers", false);
  return <>
    {props.directing && <Director {...props} refresh={read.refresh} />}
    {read.data ? <>
      <Problem error={read.error} />
      {props.directing ? <Reminder {...props} data={read.data} refresh={read.refresh} /> : <>
        <Diagnostics data={read.data} />
        <Canvas {...props} data={read.data} refresh={read.refresh} />
      </>}
    </> : <ReadStatus {...read} label="Prompt" />}
  </>;
}

export function PromptStudioSection(props: SectionProps & Options) {
  if (!props.story) return <p>Choose a story to arrange its prompt.</p>;
  return <div class="stack" data-draft-owner>{props.inspector ? <Inspector {...props} story={props.story} /> :
    <Studio {...props} story={props.story} />}</div>;
}
