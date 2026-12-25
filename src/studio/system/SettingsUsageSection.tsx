// UX §§9.4, 9.8 and API §11. Search one scoped registry locally and page measured call usage.
import { useMemo, useState } from "preact/hooks";
import { allPages } from "../library/client";
import { useUnsavedChanges } from "../shell/SheetStack";
import { Action, Checks, Choice, count, date, PageButtons, Problem, query, ReadStatus, Search, storyHome, title,
  useAction, useGet, usePages, useRead, words, WorldPicker, type Page, type SectionProps } from "./controls";

type Field = { enum?: string[]; type?: string; minimum?: number; maximum?: number };
type Setting = {
  key: string; label: string; section: string; unit?: string; advice?: string; value: unknown; default: unknown;
  changed: boolean; source: string; schema?: Field & { anyOf?: Field[] }; orNone?: boolean; none?: string;
};
const scopes: Record<string,string> = { global: "Global", world: "This World", branch: "This Story" };
const sectionLabels: Record<string,string> = { ui: "Reading & display", wiki: "Living Wiki & canon", rph: "Context & tools" };
const presentation = { parchment: "Frame letters", redactions: "Cover marked redactions" };
type Rules = Record<keyof typeof presentation, boolean>;
const ruleKeys = Object.keys(presentation) as (keyof Rules)[];
function draft(key: string, value: unknown): string | Rules {
  if (value == null) return "";
  if (key === "ui.presentationRules" && typeof value === "object" &&
    "parchment" in value && typeof value.parchment === "boolean" && "redactions" in value && typeof value.redactions === "boolean") {
    return { parchment: value.parchment, redactions: value.redactions };
  }
  return typeof value === "object" ? JSON.stringify(value, null, 2) : String(value);
}
function display(item: Setting) {
  const value = item.default;
  if (value == null) return title(item.none ?? "None");
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (Array.isArray(value)) return value.length + " entries";
  const fields = draft(item.key, value);
  if (typeof fields === "object") return ruleKeys.map(k => presentation[k] + (fields[k] ? " on" : " off")).join(", ");
  return words(fields, "Custom");
}
type Address = { scope: string; worldId?: string; branchId?: string };

function SettingRow({ item, address, client, record }: SectionProps & { item: Setting; address: Address; record(item: Setting): void }) {
  const [input, change] = useState(() => draft(item.key, item.value));
  const action = useAction();
  useUnsavedChanges(JSON.stringify(input)!==JSON.stringify(draft(item.key,item.value)),action.busy);
  const label = words(item.label, "Setting");
  const unit = words(item.unit ?? "", "").trim();
  const advice = words(item.advice ?? "", "").trim();
  const { key, orNone } = item;
  const schema = item.schema?.anyOf?.find(s => s.type !== "null") ?? item.schema ?? {};
  const numeric = schema.type === "integer" || schema.type === "number" || typeof item.default === "number";
  const structured = schema.type === "array" || schema.type === "object" || (item.default != null && typeof item.default === "object");
  const toggle = schema.type === "boolean" || typeof item.default === "boolean";
  const none = orNone ? title(item.none ?? "None") : undefined;
  const options = schema.enum?.map(v => [v, title(v)] as const);
  if (none) options?.unshift(["", none]);
  function save(reset: boolean) {
    return action.run(async () => {
      const value = reset ? undefined : typeof input === "object" ? input : orNone && input === "" ? null :
        structured ? JSON.parse(input) : numeric ? Number(input) : toggle ? input === "true" : input;
      const response = await client.write<{ values: Record<string, unknown>; sources: Record<string, string> }>(
        "/settings/values", { ...address, key, value, resetToDefault: reset }, undefined, "PUT");
      const result = response.values[key];
      record({ ...item, value: result, changed: JSON.stringify(result) !== JSON.stringify(item.default), source: response.sources[key] ?? "default" });
      change(draft(key, result));
    });
  }
  return <form class="sys-line stack" data-draft-owner onSubmit={e => { e.preventDefault(); void save(false); }}>
    <div class="row">
      {typeof input === "object" ? <div role="group" aria-label={label}>
        <strong>{label}</strong>
        {ruleKeys.map(k => <Checks key={k} label={presentation[k]} selected={input[k]} change={v => change({ ...input, [k]: v })} />)}
      </div> : options ? <Choice label={label} value={input} onChange={change} options={options} /> :
        toggle ? <Checks label={label} selected={input === "true"} change={v => change(String(v))} /> :
        <label>{label}{structured ? <textarea value={input} rows={5} onInput={e => change(e.currentTarget.value)} /> :
          numeric ? <input value={input} type="number" step={schema.type === "integer" ? 1 : "any"} min={schema.minimum}
            max={schema.maximum} required={!orNone} placeholder={none} onInput={e => change(e.currentTarget.value)} /> :
            <input value={input} required={!orNone} placeholder={none} onInput={e => change(e.currentTarget.value)} />}</label>}
      <div class="row">
        <button disabled={action.busy} class="primary">Save</button>
        <button type="button" disabled={action.busy} onClick={() => save(true)}>Reset to Default</button>
      </div>
    </div>
    <small>Default · {display(item)}{unit && " " + unit} · {scopes[item.source] ?? "Shipped"}
      {advice && " · " + advice}</small>
    {structured && action.error instanceof SyntaxError ? <p role="alert">Check the brackets, commas and quotation marks.</p> :
      <Problem error={action.error} />}
  </form>;
}

function Registry({ client, address }: SectionProps & { address: Address }) {
  const [text, search] = useState("");
  const [changed, filter] = useState(false);
  // The fixed settings registry now extends past the default page, with Wiki keys sorted last.
  const path = "/settings" + query({ ...address, limit: 200 });
  const registry = useRead(signal => allPages<Setting>(client, path, signal), [client, path]);
  const [updated, change] = useState<Record<string,Setting>>({});
  const index = useMemo(() => registry.data?.map(item => updated[item.key] ?? item).map(row => ({ row,
    text: [row.label,row.key,row.section,row.unit,row.advice,sectionLabels[row.section]].join(" ").toLowerCase(),
  })), [registry.data, updated]);
  if (!index) return <ReadStatus {...registry} label="Settings" />;
  const rows = index.filter(r => (!changed || r.row.changed) && r.text.includes(text.trim().toLowerCase())).map(r => r.row);
  return <>
    <div class="sys-grid">
      <Search label="Search settings" value={text} change={search} />
      <Checks label="Changed from default" selected={changed} change={filter} />
    </div>
    {!rows.length && <p>No matching settings. Clear the search or change the filter.</p>}
    {[...Map.groupBy(rows, r => r.section)].map(([section, group]) => <section class="sys-card stack" key={section}>
      <h2>{sectionLabels[section] ?? title(section)}</h2>
      {group.map(row => <SettingRow key={row.key} item={row} record={item => change(old => ({ ...old, [item.key]: item }))} {...{ address, client }} />)}
    </section>)}
  </>;
}

export function SettingsSection({ client, story }: SectionProps) {
  const [scope, choose] = useState("global");
  const address = { scope, worldId: scope !== "global" ? story?.worldId : undefined,
    branchId: scope === "branch" ? story?.branchId : undefined };
  return <>
    <div class="row">{Object.entries(scopes).map(([key, label]) =>
      <button key={key} aria-pressed={key === scope} onClick={() => choose(key)}>{label}</button>)}</div>
    <div class="row">Related · <a href={storyHome(story) + "/system/connections"}>Connections</a>
      <a href={story ? storyHome(story) + "/workshop/guidance" : "#/worlds"}>Company &amp; Guidance</a></div>
    {scope !== "global" && !story ? <p>Choose a story above to see these settings.</p> :
      <Registry key={JSON.stringify(address)} {...{ client, address }} />}
  </>;
}

export type Usage = {
  day: string; worldId: string; worldTitle?: string; seatRole: string; connectionId: string; modelId: string;
  lane: string; calls: number; weightedTokens?: number; costUsd?: number; cacheHitPercent?: number;
  zoneCacheHitPercent?: (number | null)[]; input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number;
};
const raw = { input: "Input", cacheRead: "Cache Read", cacheWrite: "Cache Write", output: "Output", reasoning: "Reasoning" };
export const cacheLayers = ["Static", "Session", "Scene", "Current Turn"] as const;
const metric = (value?: number | null) => value == null ? "—" : count(value);

function Ledger({ row }: { row: Usage }) {
  const external = row.lane === "Tracked in Antigravity";
  return <tr>
    <td>{date(Date.parse(row.day + "T12:00:00"))}<br />{words(row.worldTitle ?? row.worldId, "World")}</td>
    <td>{title(row.seatRole, "Agent")}<br /><small>{words(row.modelId, "Model")} · {count(row.calls)} calls</small></td>
    {external ? <td colSpan={2}><strong>Tracked in Antigravity</strong></td> : <>
      <td><strong>{metric(row.weightedTokens)} weighted tokens</strong>
        <p>{Object.entries(raw).map(([key,label]) => label + " " + metric(row[key as keyof typeof raw])).join(" · ")}</p>
        {row.costUsd != null && <small>{row.costUsd.toLocaleString("en-US",{style:"currency",currency:"USD",maximumFractionDigits:6})}</small>}
      </td>
      <td>{row.cacheHitPercent == null ? "Not measured" : metric(row.cacheHitPercent) + "%"}
        {cacheLayers.map((name,i) => <p>{name} · {row.zoneCacheHitPercent?.[i] == null ? "—" : metric(row.zoneCacheHitPercent[i]) + "%"}</p>)}</td>
    </>}
  </tr>;
}

export function UsageSection({ client,story }: SectionProps) {
  const [days, choose] = useState("30");
  const [worldId, select] = useState(story?.worldId ?? "");
  const [role, filter] = useState("");
  const [to, end] = useState(Date.now);
  const pages = usePages();
  const read = useGet<Page<Usage>>(client, "/usage" + query({ from: to - Number(days) * 86400000, to, worldId,
    seatRole: role.trim(), cursor: pages.cursor }), role ? 250 : 0);
  return <>
    <h2>Usage &amp; Cache Ledger</h2>
    <div class="sys-grid">
      <Choice label="Period" value={days} onChange={v => { choose(v); pages.reset(); }}
        options={[["1","Last day"],["7","Last 7 days"],["30","Last 30 days"],["90","Last 90 days"]]} />
      <WorldPicker client={client} value={worldId} choose={v => { select(v); pages.reset(); }} />
      <Search label="Agent role" value={role} change={v => { filter(v); pages.reset(); }} />
    </div>
    <div class="row"><button onClick={() => { end(Date.now()); pages.reset(); }}>Refresh</button></div>
    {read.data ? <>
      {!read.data.items.length ? <p>No calls in this period.</p> : <div class="sys-table">
        <table><thead><tr><th>Day · World</th><th>Agent</th><th>Weighted Tokens &amp; raw usage</th><th>Prompt Cache Layers · Hit rate</th></tr></thead>
          <tbody>{read.data.items.map(row => <Ledger row={row} />)}</tbody></table>
      </div>}
      <PageButtons {...pages} next={read.data.nextCursor} />
    </> : <ReadStatus {...read} label="Usage" />}
  </>;
}
