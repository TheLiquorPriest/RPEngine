// UX §§8, 9.4, API §§8, 11.2. Arrange monotone slots and compare the compiler’s measured prefixes.
import { useState } from "preact/hooks";
import { Action, branch, Choice, count, id, Problem, ReadStatus, title, useAction, useGet, useWatch,
  type SectionProps, type Story } from "./controls";

type Slot = { id: string; slot: string; zone: number; content: string; volatility?: string; orderIndex?: number };
type Difference = { zone: number; nextBlockId?: string; previousBlockId?: string; blockIds?: string[]; firstDivergentByte?: number };
type Turn = { turnSeq: number; ratio?: number; change?: Difference };
type Breakdown = { slots: Slot[]; zones: { zone: number; estimatedTokens: number }[];
  turns: Turn[]; prefixBreak?: Difference; unchangedPrefixRatio?: number; cacheHitRatio?: number };
type Note = { scope: string; text: string };
type Scoped = SectionProps & { story: Story };
const zones = ["Static", "Session-Stable", "Scene-Stable", "Volatile"];
const examples = ["Role guidance, Blueprint guidance and tool schemas", "Origin lens, enduring identity and canon",
  "Place, scene references and recalled memories", "Working mind, clock, perceptions and latest beat"];
const volatility = ["static", "session_stable", "working_set", "volatile"];
const percent = (ratio: number) => count(Math.round(ratio * 1000) / 10) + "%";

function Director({ client, story, refresh }: Scoped & { refresh(): void }) {
  const path = branch(story) + "/director-note";
  const read = useGet<Note>(client, path);
  const [draft, edit] = useState<Note>();
  const value = draft ?? read.data;
  if (!value) return <ReadStatus {...read} label="Director’s Note" />;
  return <section class="sys-card stack">
    <h2>Director’s Note</h2>
    <small>For the Author, Narrator and GM only.</small>
    <Choice label="Applies to" value={value.scope} onChange={scope => edit({ ...value, scope })}
      options={[["scene","This Scene"], ["chapter","This Chapter"], ["branch","Whole Branch"]]} />
    <textarea aria-label="Director’s Note" value={value.text} rows={4} onInput={e => edit({ ...value, text: e.currentTarget.value })} />
    <Action done="Note saved" disabled={!draft} perform={async () => {
      await client.write(path, value, undefined, "PUT");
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
      <strong>{current?.change ? "Turn" : "Saved prompt"} · Zone {delta.zone} · {title(item?.slot ?? changed ?? "", "Changed block")}</strong>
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
  function move(key: string, zone: number, before?: string) {
    const item = slots.find(s => s.id === key);
    if (!item || key === before) return;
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
    <div class="row"><h2>4-Zone KV-Cache Inspector</h2>
      {draft && <small>Token counts reflect the last save.</small>}</div>
    {zones.map((label, zone) => {
      const group = slots.filter(s => s.zone === zone);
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
              <strong>{title(slot.slot, "Prompt block")}</strong>
              <span class="pill" data-tone={valid ? "pos" : "warn"}>@cacheZone · {valid == null ? "Check macros" : valid ? "Valid" : "Review zone"}</span>
              <button disabled={!index} onClick={() => move(slot.id, zone, group[index - 1].id)}>Move up</button>
              <button disabled={index === group.length - 1} onClick={() => move(slot.id, zone, group[index + 2]?.id)}>Move down</button>
              <Choice label="Zone" value={String(zone)} options={zones.map((z,n) => [String(n),z])}
                onChange={value => move(slot.id, Number(value))} />
            </div>
            <textarea aria-label={title(slot.slot)} rows={3} value={slot.content} onInput={e =>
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

function Studio(props: Scoped) {
  const read = useWatch<Breakdown>(props.client, branch(props.story) + "/prompt-studio", false);
  return <>
    {read.data ? <>
      <Diagnostics data={read.data} />
      <Problem error={read.error} />
      <Canvas {...props} data={read.data} refresh={read.refresh} />
    </> : <ReadStatus {...read} label="Prompt" />}
    <Director {...props} refresh={read.refresh} />
  </>;
}

export function PromptStudioSection({ client, story }: SectionProps) {
  return story ? <Studio client={client} story={story} /> : <p>Choose a story to arrange its prompt.</p>;
}
