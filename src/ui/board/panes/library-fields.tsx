// §§5.4–5.5. Render the stored declaration in order. Only a declared part
// reference links timeline entries. Labels and hints are plain text.
import { libraryWords as words } from "./library-words";
import { useState } from "preact/hooks";
import type { JsonValue } from "../../../shared/api";
import type { PaneDefinition, PaneField } from "../../../shared/panes";
import { Rows } from "./library-read";

type Spec = Exclude<PaneField, string>;
export interface Entry {
  key: string;
  field: PaneField;
  repeat?: string;
}

export function entries(d: PaneDefinition): Entry[] {
  return d.parts ? d.parts.map(p => ({ key: p.key, field: p, repeat: p.repeat }))
    : Object.entries(d.fields).map(([key, field]) => ({ key, field }));
}

export function matches(e: Entry, name: string) {
  if (!e.repeat) return e.key === name;
  const prefix = e.repeat.replace(/N+$/, "");
  return name.length === e.repeat.length && name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length));
}

function spec(f: PaneField): Spec {
  if (typeof f !== "string") return f;
  if (f.startsWith("enum(")) return { enum: f.slice(5, -1).split(",").map(s => s.trim()) };
  const name = f.replace(/\?$|\[\]$/, "");
  switch (name) {
    case "part": case "text": case "number": case "boolean": case "time": case "ref":
      return f.endsWith("[]") ? { type: "list", items: name } : { type: name, required: !f.endsWith("?") };
    default: throw new Error("Unknown field");
  }
}

export function heading(key: string, field: PaneField) {
  const s = spec(field);
  return [s.label, key, "enum" in s ? words.choice : s.type, s.required === false ? words.optional : words.required].filter(Boolean).join(" · ");
}

export function Schema({ definition }: { definition: PaneDefinition }) {
  return <div class="lib-row">
    <strong>{definition.label} · {definition.storage} · v{definition.version}</strong>
    <Rows items={entries(definition)}>{e => <div key={e.key}>
      <strong>{heading(e.key, e.field)}</strong>
      <pre class="rpe-pre">{JSON.stringify(e.field, null, 2)}</pre>
    </div>}</Rows>
  </div>;
}

type Link = (key: string) => void;
type Change = (value?: JsonValue) => void;

function record(value?: JsonValue): Record<string, JsonValue> {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function Field({ name, field, value, change, link }: {
  name: string; field: PaneField; value?: JsonValue; change?: Change; link?: Link;
}) {
  const s = spec(field);
  const label = heading(name, field);
  const [folded, fold] = useState(false);
  function body() {
    if (value === undefined && !change) return <span>{words.absent}</span>;
    if ("enum" in s || s.type === "boolean") {
      if (!change) return <span>{String(value)}</span>;
      const choices = "enum" in s ? s.enum : ["true", "false"];
      return <select aria-label={name} value={value === undefined ? "" : String(value)} onChange={e => {
        const v = e.currentTarget.value;
        change(!v ? undefined : "enum" in s ? v : v === "true");
      }}>
        <option value="">{words.choose}</option>
        {choices.map(v => <option key={v} value={v}>{v}</option>)}
      </select>;
    }
    if (s.type === "list") {
      const list = Array.isArray(value) ? value : [];
      return <>
        <span class="rpe-meta">{list.length} {words.items} {s.min ?? (s.required === false ? 0 : 1)}{s.max !== undefined && words.max + s.max}</span>
        <Rows items={list}>{(item, i) => <div key={i}>
          <Field name={name + " " + (i + 1)} field={s.items} value={item} link={link}
            change={change && (v => change(list.with(i, v ?? null)))} />
          {change && <button onClick={() => change(list.filter((_, j) => j !== i))}>{words.remove} {i + 1}</button>}
        </div>}</Rows>
        {change && <button disabled={s.max !== undefined && list.length >= s.max} onClick={() => change([...list, null])}>{words.add}</button>}
      </>;
    }
    if (s.type === "record" || s.type === "ref") {
      const fields: Record<string, PaneField> = s.type === "record" ? s.fields : {
        space: "text", kind: "text", id: "text", rev: "text", part: "text?", digest: "text",
      };
      const data = record(value);
      return <Rows items={Object.entries(fields)}>{([k, f]) => <Field key={k} name={k} field={f}
        value={Object.hasOwn(data, k) ? data[k] : undefined} link={link} change={change && (v => {
          const next = v === undefined ? { ...data } : { ...data, [k]: v };
          if (v === undefined) delete next[k];
          change(next);
        })} />}</Rows>;
    }
    const text = value == null ? "" : String(value);
    if (!change) return s.type === "part" && link ? <button onClick={() => link(text)}>{words.go} {text}</button> :
      <div class="lib-text">{text || words.empty}</div>;
    if (s.type === "text") return <textarea rows={3} aria-label={name} value={text} onInput={e => change(e.currentTarget.value)} />;
    if (s.type === "number") return <input aria-label={name} type="number" step="any" value={text}
      onInput={e => change(e.currentTarget.value ? e.currentTarget.valueAsNumber : undefined)} />;
    if (s.type === "time") return <input aria-label={name} type="time" step={1} value={text}
      onInput={e => change(e.currentTarget.value || undefined)} />;
    return <input aria-label={name} value={text} onInput={e => change(e.currentTarget.value || undefined)} />;
  }
  return <div class="lib-field">
    <button aria-expanded={!folded} onClick={() => fold(!folded)}>{label}</button>
    {!folded && <>
      {s.hint && <span class="rpe-meta">{s.hint}</span>}
      {body()}
      {change && value !== undefined && s.required === false && <button onClick={() => change()}>{words.omit} {name}</button>}
    </>}
  </div>;
}

export function Value({ field, name, text, link }: { field: PaneField; name: string; text: string; link: Link }) {
  const s = spec(field);
  let value: JsonValue = text;
  if ("type" in s && ["list", "record", "ref", "boolean", "number"].includes(s.type)) {
    try { value = JSON.parse(text); } catch {
      return <><p>{words.wrongSchema}</p><pre class="rpe-pre">{text}</pre></>;
    }
  }
  return <Field name={name} field={field} value={value} link={link} />;
}

export interface Draft {
  key: string;
  value: JsonValue;
}

export function Fields({ definition, parts, change }: {
  definition: PaneDefinition; parts: Draft[]; change(next: Draft[]): void;
}) {
  const [index, choose] = useState(0);
  const [repeated, set] = useState("");
  const fields = entries(definition);
  const entry = fields[index];
  if (!entry) return <p>{words.noFields}</p>;
  const key = entry.repeat ? repeated : entry.key;
  const valid = matches(entry, key);
  const selected = parts.find(p => p.key === key);
  const update: Change = value => {
    const rest = parts.filter(p => p.key !== key);
    if (value !== undefined) rest.push({ key, value });
    change(rest);
  };
  return <>
    <label>{words.field}
      <select value={index} onChange={e => { choose(Number(e.currentTarget.value)); set(""); }}>
        {fields.map((f, i) => <option key={f.key} value={i}>{heading(f.key, f.field)}</option>)}
      </select>
    </label>
    {entry.repeat && <label>{words.partName} · {entry.repeat}
      <input value={repeated} onInput={e => set(e.currentTarget.value)} />
    </label>}
    {valid ? <Field key={key} field={entry.field} name={key} value={selected?.value} change={update} /> :
      <p>{words.digits}</p>}
    <h4>{words.changed} · {parts.length}</h4>
    <Rows items={parts}>{p => <div class="lib-actions" key={p.key}>
      <button onClick={() => { choose(fields.findIndex(e => matches(e, p.key))); set(p.key); }}>{p.key}</button>
      <button onClick={() => change(parts.filter(other => p !== other))}>{words.discard} {p.key}</button>
    </div>}</Rows>
  </>;
}
