// The open agent's whole form (build 2's 2.11; plan §5.4, §14 Agents): every field of its definition's header but `name`, and its text,
// read from its file as it is written and saved as his own file at a level, through the one writer of a definition's header
// (`src/shared/definition-file.ts`): a field he did not change keeps its lines and its comments. A list is one name a line (a name may hold a
// comma: `world:scene(full, map)`); `purposes:`, `limits:` and `skills:` are rows. `model:` is the connection its definition names, which
// its own setting and the profile in force stand over. Its name changes only by "Make a copy", a new agent of that name; a shipped
// definition is reset to its default, one of his own deleted; its file opens on Files.

import type { ListedDefinition } from "rp-harness/contract";
import { useState } from "preact/hooks";
import type { ConnectionShown, RegisteredTool } from "../../../shared/api";
import { useApp } from "../../app";
import { Badge, Banner, Button, Section } from "../../../frontend/components";
import { useRead } from "../../reading";
import { useUiSetting } from "../../ui-settings";
import { errorWords } from "../../words";
import { EFFORTS } from "../../halted";
import { guidanceFolder } from "../files/kinds";
import { filesCalls, readWhole, type WriteLevel, writeLevels } from "../files/model";
import { type Header, type HeaderMap, type HeaderSet, type HeaderValue, readHeader, renamed, rewrite, splitFile } from "../../../shared/definition-file";
import { namedOf } from "./profiles-view";
import { MODE_WORDS, SET_MODES } from "./skills";

/** The limits a header sets, in the order the form shows them, each with its words; `time` and `callTime` in seconds. */
export const HEADER_LIMITS: readonly { key: string; words: string }[] = [
  { key: "calls", words: "Calls in a run" },
  { key: "tokensIn", words: "Tokens in, in a run" },
  { key: "tokensOut", words: "Tokens out, in a run" },
  { key: "time", words: "Seconds of a run" },
  { key: "callTokensIn", words: "Tokens in, in a call" },
  { key: "callTokensOut", words: "Tokens out, in a call" },
  { key: "callTime", words: "Seconds of a call" },
  { key: "toolRounds", words: "Rounds of tools in a run" },
  { key: "toolsPerAnswer", words: "Tools in one answer" },
  { key: "toolsAtOnce", words: "Tools run at once" },
  { key: "messages", words: "Messages it is sent" },
];

/** The tiers and lanes the design names, offered beside those the definitions in force name. */
export const TIERS = ["top", "head", "staff", "cast", "none"] as const;
export const LANES = ["gm", "story", "record", "reply", "cast", "world", "build", "none"] as const;

/** The form as he edits it: each field of the header in the shape its control holds. */
export interface Draft {
  description: string;
  model: string;
  effort: string;
  tools_as: string;
  tier: string;
  lane: string;
  writer: string;
  tools: string[];
  out_of_reach: string[];
  reads: string;
  given: string;
  opening: string;
  /** `starts:` absent: it may start any agent. */
  startsAny: boolean;
  starts: string;
  purposes: { name: string; names: string }[];
  limits: Record<string, string>;
  /** Each skill the header names, and `*`, with its mode; "" where it names none. */
  skills: Record<string, string>;
}

/** The fields of the header the form writes, each by the draft's field that holds it. */
export type FormField = Exclude<keyof Draft, "startsAny">;

const text = (value: HeaderValue | null | undefined): string => (typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "");
const list = (value: HeaderValue | null | undefined): string[] => (Array.isArray(value) ? [...(value as readonly string[])] : typeof value === "string" && value !== "" ? [value] : []);
const isMap = (value: HeaderValue | null | undefined): value is HeaderMap => typeof value === "object" && value !== null && !Array.isArray(value);
const lines = (names: readonly string[]): string => names.join("\n");

/** A list as one name a line, the blank lines left out. */
export function namesOf(written: string): string[] {
  return written
    .split("\n")
    .map((n) => n.trim())
    .filter((n) => n !== "");
}

/** The draft a definition's file starts the form at: each field as its header writes it; one the header's reader does not take (a text over several lines) from what RPH read of it. */
export function draftOf(header: Header, agent: Pick<ListedDefinition, "description">): Draft {
  const f = header.fields;
  const purposes = isMap(f.purposes) ? Object.entries(f.purposes).map(([name, names]) => ({ name, names: lines(list(names)) })) : [];
  const limits = Object.fromEntries(HEADER_LIMITS.map(({ key }) => [key, isMap(f.limits) ? text(f.limits[key]) : ""]));
  const skills = isMap(f.skills) ? Object.fromEntries(Object.entries(f.skills).map(([skill, mode]) => [skill, text(mode)])) : {};
  return {
    description: header.unread.includes("description") ? agent.description : text(f.description),
    model: text(f.model),
    effort: text(f.effort),
    tools_as: text(f.tools_as),
    tier: text(f.tier),
    lane: text(f.lane),
    writer: text(f.writer),
    tools: list(f.tools),
    out_of_reach: list(f.out_of_reach),
    reads: lines(list(f.reads)),
    given: lines(list(f.given)),
    opening: lines(list(f.opening)),
    startsAny: f.starts === undefined || f.starts === null,
    starts: lines(list(f.starts)),
    purposes,
    limits,
    skills,
  };
}

/** A copy of a definition as a new agent of his for every chat: its file under the new name, its header naming it so from the start. */
export function copyOf(text: string, name: string): { path: string; text: string } {
  return { path: `@global/${guidanceFolder("global", "agents")}/${name}.md`, text: renamed(text, name) };
}

/** Why a limit as typed cannot be written; null where it can (blank: none). */
export function limitProblem(key: string, typed: string): string | null {
  const t = typed.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isInteger(n) && n > 0 ? null : `The limit ${key} is a whole number above 0, or blank for none; “${t}” is not.`;
}

/** A field of the draft as the header writes it: null takes it out of the header. */
export function headerValue(draft: Draft, field: FormField): HeaderValue | null {
  const one = (value: string): string | null => (value.trim() === "" ? null : value.trim());
  const many = (names: readonly string[]): string[] | null => (names.length === 0 ? null : [...names]);
  switch (field) {
    case "description":
    case "model":
    case "effort":
    case "tools_as":
    case "tier":
    case "lane":
    case "writer":
      return one(draft[field]);
    case "tools":
      return [...draft.tools];
    case "out_of_reach":
      return many(draft.out_of_reach);
    case "reads":
      return namesOf(draft.reads);
    case "given":
      return namesOf(draft.given);
    case "opening":
      return many(namesOf(draft.opening));
    case "starts":
      return draft.startsAny ? null : namesOf(draft.starts);
    case "purposes": {
      const rows = draft.purposes.filter((p) => p.name.trim() !== "");
      return rows.length === 0 ? null : Object.fromEntries(rows.map((p) => [p.name.trim(), namesOf(p.names)]));
    }
    case "limits": {
      const set = HEADER_LIMITS.flatMap(({ key }) => (draft.limits[key]?.trim() ?? "") === "" ? [] : [[key, Number(draft.limits[key])] as const]);
      return set.length === 0 ? null : Object.fromEntries(set);
    }
    case "skills": {
      const set = Object.entries(draft.skills).filter(([, mode]) => mode !== "");
      return set.length === 0 ? null : Object.fromEntries(set);
    }
  }
}

/**
 * What a save writes into the header: each field he touched whose value is not what the header says (one the header's reader does not
 * take, whenever he touched it), null where he emptied it. A field he did not touch is not named, so its lines stay as written.
 */
export function headerChanges(header: Header, draft: Draft, touched: ReadonlySet<FormField>): HeaderSet {
  const set: Record<string, HeaderValue | null> = {};
  for (const field of touched) {
    const value = headerValue(draft, field);
    if (header.unread.includes(field) || JSON.stringify(header.fields[field] ?? null) !== JSON.stringify(value)) set[field] = value;
  }
  return set;
}

/** A list written one name a line. */
function ListField(props: { label: string; hint: string; value: string; onInput(value: string): void; field: string }) {
  return (
    <label class="lre-field" data-form-field={props.field}>
      <span class="label">{props.label}</span>
      <textarea class="lre-input" rows={Math.max(3, props.value.split("\n").length + 1)} value={props.value} spellcheck={false} onInput={(e) => props.onInput((e.currentTarget as HTMLTextAreaElement).value)} />
      <span class="rpe-meta">{props.hint}</span>
    </label>
  );
}

/** A choice among words, with "none" for the field left out of the header. */
function ChoiceField(props: { label: string; field: string; value: string; none: string; choices: readonly { value: string; words: string }[]; onChange(value: string): void; hint?: string }) {
  const known = props.value === "" || props.choices.some((c) => c.value === props.value);
  return (
    <label class="lre-field" data-form-field={props.field}>
      <span class="label">{props.label}</span>
      <select class="lre-input" value={props.value} onChange={(e) => props.onChange((e.currentTarget as HTMLSelectElement).value)}>
        <option value="">{props.none}</option>
        {props.choices.map((c) => (
          <option key={c.value} value={c.value}>
            {c.words}
          </option>
        ))}
        {known ? null : <option value={props.value}>{props.value}</option>}
      </select>
      {props.hint === undefined ? null : <span class="rpe-meta">{props.hint}</span>}
    </label>
  );
}

/** A name typed, with the names offered. */
function NameField(props: { label: string; field: string; value: string; offered: readonly string[]; hint: string; onInput(value: string): void }) {
  const id = `rpe-form-${props.field}`;
  return (
    <label class="lre-field" data-form-field={props.field}>
      <span class="label">{props.label}</span>
      <input class="lre-input" list={id} value={props.value} spellcheck={false} onInput={(e) => props.onInput((e.currentTarget as HTMLInputElement).value)} />
      <datalist id={id}>
        {props.offered.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
      <span class="rpe-meta">{props.hint}</span>
    </label>
  );
}

/** Names picked among those offered, each a box, grouped where groups are given; a name picked that is not offered stays, marked. */
function Picks(props: { label: string; field: string; picked: readonly string[]; groups: readonly { name: string; items: readonly string[] }[]; mark?(name: string): string | null; onPick(picked: string[]): void }) {
  const toggle = (name: string, on: boolean): void => props.onPick(on ? [...props.picked, name] : props.picked.filter((n) => n !== name));
  return (
    <fieldset class="lre-stack rpe-picks" data-form-field={props.field}>
      <legend class="label">{`${props.label} (${props.picked.length})`}</legend>
      <div class="rpe-pick-box lre-stack">
        {props.groups.map((g) => (
          <div key={g.name} class="lre-stack">
            {g.name === "" ? null : <span class="rpe-caption">{g.name}</span>}
            <div class="lre-inline rpe-wrap">
              {g.items.map((name) => {
                const mark = props.mark?.(name) ?? null;
                return (
                  <label key={name} class="lre-inline">
                    <input type="checkbox" checked={props.picked.includes(name)} onChange={(e) => toggle(name, (e.currentTarget as HTMLInputElement).checked)} /> <code>{name}</code>
                    {mark === null ? null : <Badge tone="warn">{mark}</Badge>}
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

export interface AgentFormProps {
  chat: string | null;
  agent: ListedDefinition;
  /** Every definition in force, for `writer:`, `starts:` and the tiers and lanes they name. */
  agents: readonly ListedDefinition[];
  connections: readonly ConnectionShown[];
  /** Called when a file was written, so the page reads again. */
  onChanged(): void;
  onFile(path: string): void;
}

/** The form whole, with the read of its file and of what it offers, and the presses that save, reset, copy and apply. */
export function AgentForm(props: AgentFormProps) {
  const app = useApp();
  const { chat, agent } = props;
  const files = filesCalls(app.client, chat);
  const piece = useUiSetting("filePieceBytes");
  const query = chat === null ? {} : { chat };
  const file = useRead(() => readWhole(files, agent.path, piece), [agent.path, chat]);
  const tools = useRead(() => app.client.call("GET /api/v1/agents/:agent/tools", { agent: agent.name }, { query }), [agent.name, chat]);
  const skills = useRead(() => app.client.call("GET /api/v1/agents/skills", {}, { query }), [chat]);
  const header = file.value === null ? null : readHeader(file.value);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [touched, setTouched] = useState<ReadonlySet<FormField>>(new Set());
  const [body, setBody] = useState<string | null>(null);
  const [level, setLevel] = useState<WriteLevel>(chat === null ? "global" : "chat");
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [copyAs, setCopyAs] = useState("");
  const held = draft ?? (header === null ? null : draftOf(header, agent));
  const bodyText = body ?? (file.value === null ? "" : splitFile(file.value).body);
  const change = <K extends keyof Draft>(field: K, value: Draft[K], counts: FormField = field as FormField): void => {
    if (held === null) return;
    setDraft({ ...held, [field]: value });
    setTouched((was) => new Set([...was, counts]));
  };
  const registered: readonly RegisteredTool[] = tools.value?.registered ?? [];
  const press = (what: string, go: () => Promise<void>): void => {
    if (busy !== null) return;
    setBusy(what);
    setProblem(null);
    setSaid(null);
    go().then(
      () => setBusy(null),
      (error: unknown) => {
        setBusy(null);
        setProblem(errorWords(error));
      },
    );
  };
  const save = (): void =>
    press("save", async () => {
      if (file.value === null || header === null || held === null) return;
      const wrong = HEADER_LIMITS.map(({ key }) => limitProblem(key, held.limits[key] ?? "")).find((p) => p !== null);
      if (wrong !== undefined && wrong !== null) throw new Error(wrong);
      const text = rewrite(file.value, headerChanges(header, held, touched), bodyText);
      await files.save(agent.path, level, text);
      setSaid(`Saved as your own file ${level === "global" ? "for every chat" : level === "chat" ? "for this chat" : "for this character"}. What a lead's session holds changes from its next session, or at once with Apply now.`);
      setDraft(null);
      setTouched(new Set());
      setBody(null);
      file.again();
      props.onChanged();
    });
  const reset = (): void =>
    press("reset", async () => {
      await files.remove(agent.path);
      setAsking(false);
      setSaid(agent.replaces.some((r) => r.level === "shipped") ? "Your file is gone: the shipped definition is in force again." : "Your definition is deleted.");
      props.onChanged();
    });
  const copy = (): void =>
    press("copy", async () => {
      const name = copyAs.trim();
      if (name === "") throw new Error("Name the new agent.");
      if (props.agents.some((a) => a.name === name)) throw new Error(`An agent named ${name} is in force already: choose another name.`);
      if (file.value === null) throw new Error("Its file is still being read.");
      const made = copyOf(file.value, name);
      const written = await files.save(made.path, "global", made.text);
      setSaid(`Copied to ${written.file?.path ?? made.path}: a new agent of yours named ${name}.`);
      props.onChanged();
    });
  const apply = (): void =>
    press("apply", async () => {
      const done = await files.applyNow();
      setSaid(done.note);
    });
  const shippedOne = agent.replaces.some((r) => r.level === "shipped");
  const others = props.agents.map((a) => a.name).filter((n) => n !== agent.name);
  const families = [...new Set(registered.map((t) => t.family))].sort();
  const offeredTools = held === null ? [] : [...new Set([...registered.map((t) => t.name), ...held.tools])];
  const toolGroups = [
    ...families.map((family) => ({ name: family, items: registered.filter((t) => t.family === family).map((t) => t.name).sort() })),
    ...(held === null ? [] : [{ name: "Not registered", items: held.tools.filter((n) => !registered.some((t) => t.name === n)).sort() }]),
  ].filter((g) => g.items.length > 0);
  const skillNames = held === null ? [] : [...new Set(["*", ...Object.keys(held.skills), ...(skills.value?.skills.map((s) => s.name) ?? [])])];
  return (
    <Section id="change" title="Change it">
      {file.problem === null ? null : <p class="rpe-line">{file.problem}</p>}
      {held === null ? (
        <p class="lre-muted rpe-line">Reading its file…</p>
      ) : (
        <div class="lre-stack" data-form>
          <p class="rpe-meta">Every field of its definition but its name, which is its file's: a new name is a new agent, made with Make a copy below. A field you leave as it is keeps its lines and their comments.</p>
          <label class="lre-field" data-form-field="description">
            <span class="label">Description</span>
            <textarea class="lre-input" rows={2} value={held.description} onInput={(e) => change("description", (e.currentTarget as HTMLTextAreaElement).value)} />
            <span class="rpe-meta">What a lead reads when it chooses whom to hand a task.</span>
          </label>
          <div class="lre-inline rpe-wrap">
            <NameField label="Tier" field="tier" value={held.tier} offered={[...new Set([...TIERS, ...namedOf(props.agents, "tier")])]} hint="top, head, staff, cast, or none outside the company. A profile's tier: row selects it by this." onInput={(v) => change("tier", v)} />
            <NameField label="The agent's lane" field="lane" value={held.lane} offered={[...new Set([...LANES, ...namedOf(props.agents, "lane")])]} hint="A profile's lane: row selects it by this." onInput={(v) => change("lane", v)} />
          </div>
          <div class="lre-inline rpe-wrap">
            <ChoiceField
              label="Its connection"
              field="model"
              value={held.model}
              none="none named"
              choices={[{ value: "default", words: "your default connection" }, ...props.connections.map((c) => ({ value: c.name, words: c.model === undefined ? c.name : `${c.name} · ${c.model}` }))]}
              hint="The connection its definition names. Its own setting (in the table or under Its settings) and the profile in force stand over it."
              onChange={(v) => change("model", v)}
            />
            <ChoiceField label="Effort" field="effort" value={held.effort} none="none: its connection's own" choices={EFFORTS.map((e) => ({ value: e, words: e }))} onChange={(v) => change("effort", v)} />
            <ChoiceField
              label="Its tools offered"
              field="tools_as"
              value={held.tools_as}
              none="as the connection does best"
              choices={[
                { value: "auto", words: "auto: as the connection does best" },
                { value: "native", words: "native tool calls" },
                { value: "text", words: "as text" },
              ]}
              onChange={(v) => change("tools_as", v)}
            />
            <ChoiceField label="Its reply goes to a writer" field="writer" value={held.writer} none="none: it writes its own" choices={others.map((n) => ({ value: n, words: n }))} onChange={(v) => change("writer", v)} />
          </div>
          <Picks
            label="Its tools"
            field="tools"
            picked={held.tools}
            groups={toolGroups.length === 0 ? [{ name: "", items: offeredTools }] : toolGroups}
            mark={(name) => (tools.value !== null && !registered.some((t) => t.name === name) ? "not registered" : null)}
            onPick={(picked) => change("tools", picked)}
          />
          <Picks
            label="Families its search does not reach"
            field="out_of_reach"
            picked={held.out_of_reach}
            groups={[{ name: "", items: [...new Set([...families, ...held.out_of_reach])].sort() }]}
            onPick={(picked) => change("out_of_reach", picked)}
          />
          <ListField label="Instruction files it reads" field="reads" hint="One a line; rules for the always-on rules." value={held.reads} onInput={(v) => change("reads", v)} />
          <ListField label="What it is given at a run's start" field="given" hint="One name a line, as chat:history[scene-window] or file:scratch/scene.md." value={held.given} onInput={(v) => change("given", v)} />
          <div class="lre-stack" data-form-field="purposes">
            <span class="label">For a purpose a start names, what it is given in place of the list above</span>
            {held.purposes.map((p, i) => (
              <div key={i} class="lre-stack rpe-entry">
                <div class="lre-inline rpe-wrap">
                  <label class="lre-field">
                    <span class="label">Purpose</span>
                    <input class="lre-input" value={p.name} spellcheck={false} onInput={(e) => change("purposes", held.purposes.map((q, j) => (j === i ? { ...q, name: (e.currentTarget as HTMLInputElement).value } : q)))} />
                  </label>
                  <Button size="sm" variant="ghost" icon="close" onClick={() => change("purposes", held.purposes.filter((_, j) => j !== i))}>
                    Take it out
                  </Button>
                </div>
                <ListField label="Given for it" field={`purposes/${p.name}`} hint="One name a line." value={p.names} onInput={(v) => change("purposes", held.purposes.map((q, j) => (j === i ? { ...q, names: v } : q)))} />
              </div>
            ))}
            <span>
              <Button size="sm" variant="ghost" icon="plus" onClick={() => change("purposes", [...held.purposes, { name: "", names: "" }])}>
                Add a purpose
              </Button>
            </span>
          </div>
          <ListField label="Given once, as its session opens" field="opening" hint="One name a line; a lead's opening block holds it for the session." value={held.opening} onInput={(v) => change("opening", v)} />
          <div class="lre-stack" data-form-field="starts">
            <label class="lre-inline">
              <input type="checkbox" checked={held.startsAny} onChange={(e) => change("startsAny", (e.currentTarget as HTMLInputElement).checked, "starts")} /> It may start any agent with task, delegate and job_start
            </label>
            {held.startsAny ? null : <ListField label="The agents it may start" field="starts-list" hint={`One a line; none at all lets it start no agent. Agents in force: ${props.agents.map((a) => a.name).join(", ")}.`} value={held.starts} onInput={(v) => change("starts", v)} />}
          </div>
          <fieldset class="lre-stack" data-form-field="limits">
            <legend class="label">Its limits</legend>
            <p class="rpe-meta">Blank is no limit of its own. Its own settings under Its settings stand over these.</p>
            <div class="lre-inline rpe-wrap">
              {HEADER_LIMITS.map(({ key, words }) => {
                const wrong = limitProblem(key, held.limits[key] ?? "");
                return (
                  <label key={key} class="lre-field rpe-limit">
                    <span class="label">{words}</span>
                    <input class="lre-input" inputMode="numeric" value={held.limits[key] ?? ""} onInput={(e) => change("limits", { ...held.limits, [key]: (e.currentTarget as HTMLInputElement).value })} />
                    {wrong === null ? null : <span class="lre-neg rpe-meta">{wrong}</span>}
                  </label>
                );
              })}
            </div>
          </fieldset>
          <fieldset class="lre-stack" data-form-field="skills">
            <legend class="label">How each skill stands before it</legend>
            <p class="rpe-meta">* is every skill not named. Your choices on the Skills view stand over these.</p>
            <div class="rpe-pick-box lre-stack">
              {skillNames.map((skill) => (
                <label key={skill} class="lre-inline rpe-wrap" data-form-skill={skill}>
                  <code>{skill}</code>
                  <select class="lre-input" value={held.skills[skill] ?? ""} onChange={(e) => change("skills", { ...held.skills, [skill]: (e.currentTarget as HTMLSelectElement).value })}>
                    <option value="">{skill === "*" ? "not named: listed" : "not named: as * says"}</option>
                    {SET_MODES.map((m) => (
                      <option key={m} value={m}>
                        {MODE_WORDS[m]}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </fieldset>
          <label class="lre-field">
            <span class="label">Its text</span>
            <textarea class="lre-input rpe-editor" value={bodyText} spellcheck={false} onInput={(e) => setBody((e.currentTarget as HTMLTextAreaElement).value)} />
          </label>
          <div class="lre-inline rpe-wrap">
            <label class="lre-field">
              <span class="label">Save it as yours at</span>
              <select class="lre-input" value={level} onChange={(e) => setLevel((e.currentTarget as HTMLSelectElement).value as WriteLevel)}>
                {writeLevels(chat).map((l) => (
                  <option key={l} value={l}>
                    {l === "global" ? "every chat" : l === "chat" ? "this chat" : "this character"}
                  </option>
                ))}
              </select>
            </label>
            <Button busy={busy === "save"} onClick={save}>
              Save as mine
            </Button>
          </div>
        </div>
      )}
      {said === null ? null : (
        <Banner tone="info" icon="check" title="Done">
          <span data-said>{said}</span>
        </Banner>
      )}
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Not done">
          <span data-problem>{problem}</span>
        </Banner>
      )}
      <div class="lre-inline rpe-wrap">
        {chat === null ? null : (
          <Button size="sm" variant="ghost" busy={busy === "apply"} onClick={apply}>
            Apply now
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => props.onFile(agent.path)}>
          Open its file on Files
        </Button>
        {agent.level === "shipped" ? null : asking ? (
          <Banner tone="warn" icon="alert" title={shippedOne ? "Reset to the shipped definition?" : "Delete your definition?"}>
            <span>Your file goes{shippedOne ? ", and the shipped definition is in force in its place" : ", and nothing replaces it"}.</span>
            <div class="lre-inline">
              <Button variant="danger" busy={busy === "reset"} onClick={reset}>
                Yes
              </Button>
              <Button variant="ghost" onClick={() => setAsking(false)}>
                No
              </Button>
            </div>
          </Banner>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>
            {shippedOne ? "Reset to the shipped definition" : "Delete my definition"}
          </Button>
        )}
      </div>
      <div class="lre-inline rpe-wrap">
        <label class="lre-field">
          <span class="label">A new agent as a copy of this one, named</span>
          <input class="lre-input" value={copyAs} spellcheck={false} onInput={(e) => setCopyAs((e.currentTarget as HTMLInputElement).value)} />
        </label>
        <Button size="sm" busy={busy === "copy"} onClick={copy}>
          Make a copy
        </Button>
      </div>
    </Section>
  );
}
