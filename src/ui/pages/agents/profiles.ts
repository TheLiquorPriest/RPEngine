// What the Agents page makes of what each agent runs on, and the writes its table and its profiles make (Q5: "connections agent/effort
// profiles, bulk edit for agents"): where each of an agent's connection, model and effort comes from, in words; the profiles the
// settings hold, row by row; and, as the keys the many-write route takes (`PUT /api/v1/settings/many`), what one press writes: the
// chosen agents' own settings set or taken away at a level, the table saved as a profile, a profile copied, renamed or removed (the
// levels whose `profile` names it moved or taken back with it), and the profile in force at a level. Pure: the page sends the writes.

import type { ListedDefinition, RunSource } from "rp-harness/contract";
import type { LayerLevel, SettingView } from "../../../shared/api";
import type { JsonValue } from "../../../shared/json";
import { SET_AT_WORDS } from "../settings/model";

/** What an agent runs on, each a setting of its own and a field of a profile's row. */
export const FIELDS = ["connection", "model", "effort"] as const;
export type Field = (typeof FIELDS)[number];

/** One key as the many-write route takes it: its value (null sets `~`), or taken away. */
export interface ManyWrite {
  key: string;
  value: JsonValue | null;
  remove?: true;
}

/** The writes of one press at one level, in the order they are sent. */
export interface LevelWrites {
  level: LayerLevel;
  writes: ManyWrite[];
}

/** An agent's own setting of a field (`agents.<definition>.connection`). */
export function ownKey(agent: string, field: Field): string {
  return `agents.${agent}.${field}`;
}

/** A field of a profile's row (`profiles.<profile>.<selector>.effort`). */
export function rowKey(profile: string, selector: string, field: Field): string {
  return `profiles.${profile}.${selector}.${field}`;
}

/** The setting that names the profile in force. */
export const PROFILE_KEY = "profile";

// ---------------------------------------------------------------- where each comes from

/** A profile's row, in words: every agent's, a lane's or a tier's, or the agent's own. */
export function selectorWords(selector: string): string {
  if (selector === "*") return "every agent's row";
  if (selector.startsWith("lane:")) return `the row of the lane ${selector.slice(5)}`;
  if (selector.startsWith("tier:")) return `the row of the tier ${selector.slice(5)}`;
  return `the row of ${selector}`;
}

/** Where one of what an agent runs on comes from, in words; `level`: the level that sets its own setting, where one does. */
export function sourceWords(from: RunSource, level: LayerLevel | null): string {
  switch (from.by) {
    case "setting":
      return level === null ? "its own setting" : `its own setting, ${SET_AT_WORDS[level]}`;
    case "profile":
      return `the profile ${from.profile}, ${selectorWords(from.selector)}`;
    case "connection-setting":
      return "the effort set for its connection";
    case "definition":
      return "its definition";
    case "default":
      return "your default connection";
    case "connection":
      return "its connection's own";
    case "provider":
      return "its provider's own";
  }
}

/** The level whose file sets an agent's own setting of a field, from the settings read; null where none does. */
export function ownLevel(settings: readonly SettingView[], agent: string, field: Field): LayerLevel | null {
  return settings.find((s) => s.key === ownKey(agent, field))?.from ?? null;
}

/** An agent's field as a cell says it: the value, and the level its model is really sent at beside an effort it has none so high. */
export function fieldWords(agent: ListedDefinition, field: Field): string {
  const run = agent.runsOn;
  if (field === "connection") return run.connection?.name ?? "none resolves";
  if (field === "model") return run.model ?? "none named";
  if (run.effort === null) return "its provider's own";
  return run.sent !== null && run.sent !== run.effort ? `${run.effort} (sent ${run.sent})` : run.effort;
}

/** Whether an agent's row matches what he typed: every word is in its name, its description, or what it runs on and where that comes from. */
export function agentMatches(agent: ListedDefinition, query: string, settings: readonly SettingView[]): boolean {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w !== "");
  if (words.length === 0) return true;
  const hay = [agent.name, agent.description, ...FIELDS.flatMap((f) => [fieldWords(agent, f), sourceWords(agent.runsOn.from[f], ownLevel(settings, agent.name, f))])].join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

// ---------------------------------------------------------------- the profiles

/** A field of a profile's row as a file sets it: its value (null for `~`, which leaves it to the next row); absent where nothing sets it. */
export type RowFields = Partial<Record<Field, JsonValue>>;

/** Each profile the settings hold, by name, with its rows by selector, each with what it sets. */
export function profilesOf(settings: readonly SettingView[]): Map<string, Map<string, RowFields>> {
  const out = new Map<string, Map<string, RowFields>>();
  for (const s of settings) {
    const names = s.setFor?.kind === "profile" ? s.setFor.names : undefined;
    const [profile, selector] = names ?? [];
    if (profile === undefined || selector === undefined) continue;
    const field = FIELDS.find((f) => s.pattern.endsWith(`.${f}`));
    const rows = out.get(profile) ?? new Map<string, RowFields>();
    const row = rows.get(selector) ?? {};
    if (field !== undefined && s.from !== null) row[field] = s.value;
    rows.set(selector, row);
    out.set(profile, rows);
  }
  return out;
}

/** What each level the page reads sets `profile` to, nearest last; a level that sets nothing is left out. */
export function profileSetAt(settings: readonly SettingView[]): { level: LayerLevel; value: JsonValue }[] {
  return (settings.find((s) => s.key === PROFILE_KEY)?.set ?? []).filter((at) => at.level !== "shipped").map((at) => ({ level: at.level, value: at.value }));
}

/** Why a name cannot be a new profile's, in words; null where it can. */
export function profileNameProblem(name: string, profiles: { has(name: string): boolean }): string | null {
  if (name === "") return "Name the profile.";
  if (name.includes(".")) return "A profile's name holds no dot.";
  if (profiles.has(name)) return `A profile named ${name} is there already: choose another name, or remove it first.`;
  return null;
}

/** Why a row cannot be added for what he typed, in words; null where it can: an agent's name, `lane:<lane>`, `tier:<tier>` or `*`. */
export function selectorProblem(selector: string): string | null {
  if (selector === "") return "Say what the row is for: an agent's name, lane:<lane>, tier:<tier>, or * for every agent.";
  if (selector === "lane:" || selector === "tier:") return `Name the ${selector.slice(0, -1)} after ${selector}`;
  return null;
}

/** The rows of the table as they stand now, as a profile's rows: each agent's connection, model and effort, where one resolves. */
export function savedWrites(profile: string, agents: readonly ListedDefinition[]): ManyWrite[] {
  return agents.flatMap((a) => {
    const run = a.runsOn;
    const fields: [Field, string | null][] = [
      ["connection", run.connection?.name ?? null],
      ["model", run.model],
      ["effort", run.effort],
    ];
    return fields.flatMap(([field, value]) => (value === null ? [] : [{ key: rowKey(profile, a.name, field), value }]));
  });
}

/** A profile's rows written again under another name, each field as it is set (`~` kept). */
function copiedWrites(rows: ReadonlyMap<string, RowFields>, to: string): ManyWrite[] {
  return [...rows].flatMap(([selector, row]) => FIELDS.flatMap((f) => (row[f] === undefined ? [] : [{ key: rowKey(to, selector, f), value: row[f] }])));
}

/** A profile's rows taken away, each field it sets. */
function removedWrites(rows: ReadonlyMap<string, RowFields>, name: string): ManyWrite[] {
  return [...rows].flatMap(([selector, row]) => FIELDS.flatMap((f): ManyWrite[] => (row[f] === undefined ? [] : [{ key: rowKey(name, selector, f), value: null, remove: true }])));
}

/** A profile copied under a new name: every row it has. Profiles are read from the global file alone, so it is written there. */
export function copyWrites(rows: ReadonlyMap<string, RowFields>, to: string): LevelWrites[] {
  return [{ level: "global", writes: copiedWrites(rows, to) }];
}

/**
 * A profile renamed: its rows written under the new name and taken away under the old, and every level the page reads whose
 * `profile` names the old named the new, the global one in the same write.
 */
export function renameWrites(settings: readonly SettingView[], rows: ReadonlyMap<string, RowFields>, from: string, to: string): LevelWrites[] {
  const naming = profileSetAt(settings).filter((at) => at.value === from);
  const moved = (level: LayerLevel): ManyWrite[] => (naming.some((at) => at.level === level) ? [{ key: PROFILE_KEY, value: to }] : []);
  return [{ level: "global" as LayerLevel, writes: [...copiedWrites(rows, to), ...removedWrites(rows, from), ...moved("global")] }, ...naming.filter((at) => at.level !== "global").map((at) => ({ level: at.level, writes: moved(at.level) }))];
}

/** A profile removed: its rows taken away, and `profile` taken away at every level the page reads that names it, so no level names what is gone. */
export function removeWrites(settings: readonly SettingView[], rows: ReadonlyMap<string, RowFields>, name: string): LevelWrites[] {
  const naming = profileSetAt(settings).filter((at) => at.value === name);
  const back = (level: LayerLevel): ManyWrite[] => (naming.some((at) => at.level === level) ? [{ key: PROFILE_KEY, value: null, remove: true }] : []);
  return [{ level: "global" as LayerLevel, writes: [...removedWrites(rows, name), ...back("global")] }, ...naming.filter((at) => at.level !== "global").map((at) => ({ level: at.level, writes: back(at.level) }))];
}

/** The levels whose `profile` names a profile, in words: "every chat, this chat". */
export function namingWords(settings: readonly SettingView[], name: string): string[] {
  return profileSetAt(settings)
    .filter((at) => at.value === name)
    .map((at) => SET_AT_WORDS[at.level].replace(/^for /, ""));
}

// ---------------------------------------------------------------- the chosen rows

/** What the form does to one field of the chosen agents: leaves it, sets it, sets `~`, or takes their own setting away. */
export type FieldChoice = { do: "leave" } | { do: "set"; value: string } | { do: "none" } | { do: "back" };

export const LEAVE: FieldChoice = { do: "leave" };

/** The writes of one press of the form for the chosen agents: each field set, `~` or taken away, as its choice says. */
export function chosenWrites(agents: readonly string[], choices: Readonly<Record<Field, FieldChoice>>): ManyWrite[] {
  return agents.flatMap((agent) =>
    FIELDS.flatMap((field): ManyWrite[] => {
      const choice = choices[field];
      const key = ownKey(agent, field);
      if (choice.do === "set") return [{ key, value: choice.value }];
      if (choice.do === "none") return [{ key, value: null }];
      if (choice.do === "back") return [{ key, value: null, remove: true }];
      return [];
    }),
  );
}

/** Each chosen agent's own settings taken away at the level: what the profile, else its definition, says then holds. */
export function backWrites(agents: readonly string[]): ManyWrite[] {
  return chosenWrites(agents, { connection: { do: "back" }, model: { do: "back" }, effort: { do: "back" } });
}

/** What changed of each agent between two reads, in words: "keeper: Flash · m1 · low → Deep · m2 · high"; an agent that did not change is left out. */
export function changedWords(before: readonly ListedDefinition[], after: readonly ListedDefinition[], names: readonly string[]): string[] {
  const line = (a: ListedDefinition): string => FIELDS.map((f) => fieldWords(a, f)).join(" · ");
  return names.flatMap((name) => {
    const was = before.find((a) => a.name === name);
    const now = after.find((a) => a.name === name);
    if (was === undefined || now === undefined) return [];
    const [from, to] = [line(was), line(now)];
    return from === to ? [] : [`${name}: ${from} → ${to}`];
  });
}
