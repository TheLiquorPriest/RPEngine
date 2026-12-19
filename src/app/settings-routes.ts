// The Settings page's routes (plan §14: "both config files as forms… every limit editable"; §5.2,
// §5.4 "Config"; §2.1 point 5): every setting of the registry (`App.settings`, every area's list and
// RPH's), with the value in force for a chat, its default, the level and file it comes from, what each
// level sets, when a change takes effect, one line on what it does, the section and group the page
// finds it in, a number's unit and the advice the page gives beside a value past what is usual; a
// setting set per connection once for each connection, and one set per agent once for each definition
// in force; and a value written into the config file of one level, as the user would write it.
//
// The levels are those of the agents' tree that have a config file, farthest first: the shipped
// `RPE-global.yml`, the user's own, a character's `RPE.yml` (every chat of that character) and the chat's `RPE.yml`. They are read by the one reader of the
// config levels (`config-read.ts`), as every area reads them. The shipped one is never written. A
// write changes only the key's own lines, so the user's comments and the rest of the file stay as they
// were. The write is a function as well as a route (`writeSetting`), for the parts of RPE that write a
// setting for the user.

import { dirname } from "node:path";
import { mkdir } from "node:fs/promises";
import type { JsonValue, LayerLevel } from "rp-harness/contracts";
import { ConfigError, type InstallFact, limitsOf, managedTiming, SERVER_SETTING_DEFS, SERVER_SETTINGS } from "./config";
import { diskTexts, type LevelFile, readConfig } from "./config-read";
import { oneFileAtATime, readText, writeWhole } from "./disk";
import { type Exactly, type Holds, type Infer, type Mutually, route, RouteError, shape } from "./routes";
import { defaultFor, type Effect, EFFECT_WORDS, groupOf, isMapping, keyFor, type Mapping, type Names, namesOf, pathOf, SECTIONS, type Setting, type SettingAdvice, setFor, settingOfKey, type Takes, takenValue, takesWords, unitOf, valueAt } from "./setting-list";
import { LayoutRefused, withKeyAt, yamlMapping } from "./yaml";

export const SETTINGS_PATH = "/api/v1/settings";

/** One value read from a user's agent or profile folder YAML file at a level. */
export interface FolderSettingEntry {
  level: LayerLevel;
  file: string;
  value: JsonValue;
}

/** All folder-backed per-agent, standing-session, and profile settings read across user levels. */
export interface FolderSettingsRead {
  /** Pattern (`agents.<definition>.*`) -> agent name -> entries farthest first. */
  definitions: Map<string, Map<string, FolderSettingEntry[]>>;
  /** Standing session key -> entries farthest first (`_all/config.yml` `session.<key>.profile`). */
  standing: Map<string, FolderSettingEntry[]>;
  /** Profile display name -> selector (`*`, `lane:*`, `tier:*`, `<agent>`) -> `{ file, fields }`. */
  profiles: Map<string, Map<string, { file: string; fields: Record<string, JsonValue> }>>;
}

/** One validated folder-backed setting write (`value: undefined` removes the key). */
export interface FolderSettingWrite {
  kind: "definition" | "standing" | "profile";
  pattern: string;
  names: readonly string[];
  value: JsonValue | undefined;
}

/** Folder-backed storage for per-agent, standing-session, and profile settings (4.64 (c)-(d)). */
export interface FolderSettingsStore {
  read(user: string, chat: string | null): Promise<FolderSettingsRead>;
  write(user: string, level: LayerLevel, chat: string | null, writes: readonly FolderSettingWrite[]): Promise<void>;
  renameProfile(user: string, profile: string, to: string | null): Promise<void>;
}

export interface SettingsDeps {
  /** The registry: every setting RPH and RPE read. */
  settings: readonly Setting[];
  /**
   * The config files of a chat's levels, farthest first; for no chat, those every chat shares. A level the chat has no folder for yet is
   * left out, unless `make` asks for it: a write at a chat's level makes the chat's folder as its first turn would, so that turn reads it.
   */
  levels(chat: string | null, make?: boolean): Promise<LevelFile[]>;
  /** Every level's config file there is, whichever chat is open: the user's own, then each character's and each chat's, with where each is in words. */
  everyLevel(): Promise<LevelFound[]>;
  /** The model layer's connections, for the settings set per connection. */
  connections(): Promise<{ id: string; name: string }[]>;
  /** The names of the agent definitions in force for a chat (null: as a new chat takes them), for the settings set per agent. */
  definitions(user: string, chat: string | null): Promise<string[]>;
  /** The install's facts, as config.json and the environment give them: listed, never written here. */
  facts(): InstallFact[];
  /** Per-agent keys in a config file that are no longer read there (added or changed after carry, or without a target). */
  unread?(user: string, chat: string | null): Promise<UnreadSetting[]>;
  /** Carries unread per-agent keys (all, or one specific level/key) into the agents' own files and profile folders. */
  carry?(user: string, chat: string | null, only?: { level?: LayerLevel; key?: string }): Promise<{ carried: number; files: string[] }>;
  /** Folder-backed reader/writer for per-agent, standing-session, and profile settings (4.64). */
  folderSettings?: FolderSettingsStore;
}

/** A level's config file, with where it is in words: every chat, a character's chats, a chat. */
export interface LevelFound extends LevelFile {
  readonly where: string;
}

const T = shape.text();
const layerLevel = shape.named("LayerLevel", "A level of the agents' tree: what ships, the user's own, a character's, a chat's.", shape.oneOf("shipped", "global", "character", "chat"));
const rphTakes = shape.named(
  "SettingTakes",
  "One of RPH's shapes of a value: a whole number, at least `least` and at most `most` where it has one; a number, at least `least` where it has one and at most `most` where it has one; one of `values`; yes or no; a line of text that is not blank; a list of names; or a mapping of names, each to one of `values`.",
  shape.union(
    shape.object({ type: shape.literal("whole"), least: shape.number(), most: shape.optional(shape.number()) }),
    shape.object({ type: shape.literal("number"), least: shape.optional(shape.number()), most: shape.optional(shape.number()) }),
    shape.object({ type: shape.literal("oneOf"), values: shape.list(T, { readonly: true }) }),
    shape.object({ type: shape.literal("yesNo") }),
    shape.object({ type: shape.literal("text") }),
    shape.object({ type: shape.literal("texts") }),
    shape.object({ type: shape.literal("choices"), values: shape.list(T, { readonly: true }) }),
  ),
);
const takes = shape.named(
  "Takes",
  "What a level may set a setting to: one of RPH's shapes; a table of names, each to a value of `of` (with `whole`, such a value alone for every name); or a list of records, each holding every field.",
  shape.union(
    rphTakes,
    shape.object({ type: shape.literal("table"), of: rphTakes, whole: shape.optional(shape.literal(true)) }),
    shape.object({ type: shape.literal("records"), fields: shape.list(shape.object({ name: T, takes: rphTakes, about: T }), { readonly: true }) }),
  ),
);
const effect = shape.named("Effect", "When a change to a setting is in force: at its next use, from the next turn, or from RPE's next start.", shape.oneOf("use", "turn", "start"));
// The registry's own types, which the readers read by: the declaration says the same. Their fields are readonly; a reply's carry them written.
type Written<T> = T extends readonly (infer I)[] ? readonly Written<I>[] : T extends object ? { -readonly [K in keyof T]: Written<T[K]> } : T;
type LevelMirrored = Holds<Exactly<Infer<typeof layerLevel>, LayerLevel>>;
type TakesMirrored = Holds<Mutually<Infer<typeof takes>, Written<Takes>>>;
type EffectMirrored = Holds<Exactly<Infer<typeof effect>, Effect>>;

const advice = shape.named(
  "Advice",
  "A line the Settings page shows beside a setting's control while its value is below `below` or above `above`, saying what such a value does; the value is taken all the same.",
  shape.object({ below: shape.optional(shape.number()), above: shape.optional(shape.number()), says: T }),
);
type AdviceMirrored = Holds<Mutually<Infer<typeof advice>, Written<SettingAdvice>>>;

const setForView = shape.named(
  "SetFor",
  "What a setting set for one connection, one agent, one row of a profile, one standing session or one tool at a time is set for here: a connection, an agent definition, a profile's row, a session or a tool; the name, id or key its key writes; the name the page shows; whether one is in force now by that name; and, for a key with more than one name, each name in turn.",
  shape.object({ kind: shape.oneOf("connection", "definition", "profile", "standing", "tool"), key: T, name: T, known: shape.yesNo(), names: shape.optional(shape.list(T)) }),
);

const settingView = shape.named(
  "SettingView",
  "A setting as the Settings page shows it.",
  shape.object({
    key: shape.field(T, "As a config file writes it; one set for a connection or an agent names it."),
    pattern: shape.field(T, "The key as declared, with `<connection>`, `<definition>`, `<profile>`, `<selector>` or `<key>` where it names one: the same for every connection's, agent's or profile's row."),
    name: shape.field(T, "What the page calls it."),
    about: shape.field(T, "One line on what it does."),
    section: shape.field(T, "The section of the page it is shown in."),
    group: shape.field(T, "The group within its section, in plain words."),
    unit: shape.field(shape.nullable(T), "The unit a number is in (ms, seconds, bytes, tokens…), from the end of its key; null for a count and for anything not a number."),
    effect: shape.field(effect, "When a change to it is in force."),
    effectWords: shape.field(T, "The same, in words: at its next use, from the next turn, from RPE's next start."),
    row: shape.field(shape.nullable(T), "Its row of Appendix D.1; null for a value beyond D.1, listed for the owner's approval."),
    value: shape.field(shape.json(), "The value in force; for a setting every level of which applies, all of theirs together."),
    default: shape.json(),
    from: shape.field(shape.nullable(layerLevel), "The level whose file decides the value in force; null where no file does, and the default holds."),
    file: shape.field(shape.nullable(T), "That level's file, as the Files page names it."),
    set: shape.field(shape.list(shape.object({ level: layerLevel, file: T, value: shape.json() })), "What each level's file sets, farthest first; a level that sets nothing is left out."),
    joined: shape.field(shape.yesNo(), "Every level's value applies, not the nearest alone."),
    takes,
    takesWords: shape.field(T, "What it takes, in words."),
    values: shape.optional(shape.record(T), "Plain-word labels for each choice of a oneOf setting, by value."),
    none: shape.field(shape.nullable(T), "What no value means, where the default is none or `~` may be set."),
    unset: shape.field(shape.nullable(T), "What holds where no level sets it, where that is not what `~` means: a definition's own value for one set per agent."),
    orNone: shape.field(shape.yesNo(), "`~` may be set (`none: true` in a write)."),
    levels: shape.field(shape.list(layerLevel), "The levels it may be set at here."),
    setFor: shape.optional(setForView, "For one set per connection, per agent, per profile's row or per standing session, what this one is for."),
    advice: shape.field(shape.list(advice), "The lines the page shows while a value passes what is usual."),
    passed: shape.field(shape.nullable(shape.object({ value: shape.json(), why: T })), "A value a file sets that the setting does not take, and why: the default holds in its place."),
  }),
);
export type SettingView = Infer<typeof settingView>;

const installFact = shape.named(
  "InstallFact",
  "One of the install's facts, which the command line sets and no page writes: its key in config.json, what it is, its value, and where it was given (config.json, the environment, or where the install put the data folder).",
  shape.object({ key: T, name: T, value: shape.json(), from: shape.oneOf("config.json", "environment", "install") }),
);
type FactMirrored = Holds<Exactly<Infer<typeof installFact>, InstallFact>>;

const unreadSetting = shape.named(
  "UnreadSetting",
  "A per-agent key set in a level's config file where it is no longer read (added or changed after carry, or having no place in the agents' own files): its level, file, optional line, dotted key, key path parts, value, the harness's own sentence saying where it lives now or why it cannot be carried, and whether the Carry it press can carry it.",
  shape.object({
    level: layerLevel,
    file: T,
    line: shape.optional(shape.number()),
    key: T,
    parts: shape.list(T),
    value: shape.json(),
    message: T,
    carriable: shape.yesNo(),
  }),
);
export type UnreadSetting = Infer<typeof unreadSetting>;

const settingsCarry = shape.named(
  "SettingsCarry",
  "Carries per-agent keys still set in a level's config file into the agents' own files or profile folders: every carriable key of the chat's levels (or global levels when `chat` is omitted), or one specific `level` and/or `key`.",
  shape.object({
    chat: shape.optional(shape.nullable(shape.text({ blank: false }))),
    level: shape.optional(layerLevel),
    key: shape.optional(shape.text({ blank: false })),
  }),
);
export type SettingsCarry = Infer<typeof settingsCarry>;

const settingsReply = shape.named(
  "SettingsReply",
  "Each section of the page in order with one line on it; each level's config file, farthest first, with what is wrong with one that cannot be read (its settings are then passed over); every setting; any per-agent keys set in a config file where they are no longer read; and the install's facts.",
  shape.object({
    chat: shape.nullable(T),
    sections: shape.list(shape.object({ title: T, about: T })),
    files: shape.list(shape.object({ level: layerLevel, file: T, problem: shape.nullable(T) })),
    settings: shape.list(settingView),
    unread: shape.list(unreadSetting),
    facts: shape.list(installFact),
  }),
);
export type SettingsReply = Infer<typeof settingsReply>;

const settingsWrite = shape.named(
  "SettingsWrite",
  "A key written at a level, a chat's or a character's naming the chat (a character's: any chat of that character; left out or null: no chat): its value, null to take the key away at that level, or `none: true` to set `~`.",
  shape.object({ level: layerLevel, chat: shape.optional(shape.nullable(shape.text({ blank: false }))), key: shape.text({ blank: false }), value: shape.optional(shape.json()), none: shape.optional(shape.yesNo()) }),
);
export type SettingsWrite = Infer<typeof settingsWrite>;

const settingsWriteMany = shape.named(
  "SettingsWriteMany",
  "Many keys written at one level in one write of its config file, a chat's or a character's naming the chat (a character's: any chat of that character): each key with its value (null sets `~`), or `remove: true` to take the key away at that level. Each value is checked as one write is; all are written, or none.",
  shape.object({
    level: layerLevel,
    chat: shape.optional(shape.nullable(shape.text({ blank: false }))),
    writes: shape.list(shape.object({ key: shape.text({ blank: false }), value: shape.field(shape.nullable(shape.json()), "The value; null sets `~`. Passed over where `remove` is true."), remove: shape.optional(shape.literal(true)) })),
  }),
);
export type SettingsWriteMany = Infer<typeof settingsWriteMany>;

/** Every setting as the levels' files stand now, for a chat's levels (null: those every chat shares). */
async function settingsNow(deps: SettingsDeps, user: string, chat: string | null): Promise<SettingsReply> {
  const [texts, connections, definitions, unread, folders] = await Promise.all([
    deps.levels(chat).then(diskTexts),
    deps.connections(),
    deps.definitions(user, chat),
    deps.unread ? deps.unread(user, chat) : Promise.resolve([]),
    deps.folderSettings ? deps.folderSettings.read(user, chat) : Promise.resolve(null),
  ]);
  const read = readConfig(texts, null, deps.settings);
  const extraUnread: UnreadSetting[] = [];
  let carriedUnderstudy: { value: "spirit" | "off"; level: LayerLevel; file: string } | null = null;
  for (const l of read.levels) {
    if (l.level === "shipped") continue;
    const pm = valueAt(l.config, ["cast", "playerMind"]);
    if (pm === undefined) continue;
    if (typeof pm === "boolean") carriedUnderstudy = { value: pm ? "spirit" : "off", level: l.level, file: l.file };
    if (!unread.some((u) => u.level === l.level && u.key === "cast.playerMind")) {
      extraUnread.push({
        level: l.level,
        file: l.file,
        key: "cast.playerMind",
        parts: ["cast", "playerMind"],
        value: pm,
        message: "Your character's mind is kept by their understudy now: set cast.understudy.",
        carriable: false,
      });
    }
  }
  const allUnread = extraUnread.length === 0 ? unread : [...unread, ...extraUnread];
  const settings: SettingView[] = [];
  // Every row of every profile a folder (or config fallback) sets any field of, by profile then selector.
  const profileRows = new Map<string, string[]>();
  if (folders !== null) {
    for (const [profile, rowsMap] of folders.profiles) {
      for (const selector of rowsMap.keys()) profileRows.set(`${profile}\n${selector}`, [profile, selector]);
    }
  } else {
    for (const def of deps.settings) if (setFor(def) === "profile") for (const names of read.namedAll(def)) profileRows.set(names.join("\n"), names);
  }
  const rows = [...profileRows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, names]) => names);

  /** Resolves a folder-backed setting (`definition`, `standing`, `profile`) from `folders`. */
  const folderResolved = (def: Setting, key: string, named: Infer<typeof setForView>): { value: JsonValue; from: LayerLevel | null; file: string | null; set: FolderSettingEntry[]; passed: { value: JsonValue; why: string } | null } => {
    const allowedLevels = new Set(read.levelsOf(def).map((l) => l.level));
    let rawEntries: FolderSettingEntry[] = [];
    if (named.kind === "definition") {
      rawEntries = (folders!.definitions.get(def.key)?.get(named.key) ?? []).filter((e) => allowedLevels.has(e.level));
    } else if (named.kind === "standing") {
      rawEntries = (folders!.standing.get(named.key) ?? []).filter((e) => allowedLevels.has(e.level));
    } else if (named.kind === "profile") {
      const [profile, selector] = named.names ?? [];
      const field = def.key.split(".").at(-1);
      const row = profile !== undefined && selector !== undefined ? folders!.profiles.get(profile)?.get(selector) : undefined;
      if (row !== undefined && field !== undefined && Object.hasOwn(row.fields, field) && allowedLevels.has("global")) {
        rawEntries = [{ level: "global", file: row.file, value: row.fields[field]! }];
      }
    }
    const deciding = rawEntries.at(-1) ?? null;
    if (deciding === null) {
      return { value: defaultFor(def, named.names ?? named.key), from: null, file: null, set: [], passed: null };
    }
    if (deciding.value === null) {
      if (def.orNone === true) return { value: null, from: deciding.level, file: deciding.file, set: rawEntries, passed: null };
      return { value: defaultFor(def, named.names ?? named.key), from: deciding.level, file: deciding.file, set: rawEntries, passed: { value: null, why: `${key} takes no ~: it takes ${takesWords(def)}.` } };
    }
    const checked = takenValue(def, deciding.value, key, false);
    if (!checked.ok) {
      return { value: defaultFor(def, named.names ?? named.key), from: deciding.level, file: deciding.file, set: rawEntries, passed: { value: deciding.value, why: checked.why } };
    }
    return { value: checked.value, from: deciding.level, file: deciding.file, set: rawEntries, passed: null };
  };

  // In the order of the page's sections and of the groups within each; the registry's order within a group (`sort` keeps it).
  for (const def of [...deps.settings].sort((a, b) => groupOf(a).order - groupOf(b).order)) {
    const { section, group } = groupOf(def);
    const view = (named?: Infer<typeof setForView>): SettingView => {
      const name = named?.names ?? named?.key;
      const key = keyFor(def, name);
      const useFolder = folders !== null && named !== undefined && (named.kind === "definition" || named.kind === "standing" || named.kind === "profile");
      let value: JsonValue;
      let from: LayerLevel | null;
      let file: string | null;
      let set: { level: LayerLevel; file: string; value: JsonValue }[];
      let passed: { value: JsonValue; why: string } | null;
      if (useFolder) {
        const res = folderResolved(def, key, named);
        value = res.value;
        from = res.from;
        file = res.file;
        set = res.set.map((s) => ({ level: s.level, file: s.file, value: s.value }));
        passed = res.passed;
      } else {
        const deciding = read.deciding(def, name);
        const r = read.read(def, name);
        value = r.value;
        from = deciding?.level ?? null;
        file = deciding?.file ?? null;
        set = read.setAt(def, name).map((s) => ({ level: s.level, file: s.file, value: s.value }));
        passed = r.passed;
        if (def.key === "cast.understudy" && carriedUnderstudy !== null && !set.some((s) => s.level !== "shipped")) {
          value = carriedUnderstudy.value;
          from = carriedUnderstudy.level;
          file = carriedUnderstudy.file;
        }
      }
      return {
        key,
        pattern: def.key,
        name: def.name,
        about: def.about,
        section,
        group,
        unit: unitOf(def),
        effect: def.effect,
        effectWords: EFFECT_WORDS[def.effect],
        row: def.row ?? null,
        value,
        default: defaultFor(def, name),
        from,
        file,
        set,
        joined: def.joined === true,
        takes: def.takes as Written<Takes>,
        takesWords: takesWords(def),
        ...(def.values !== undefined ? { values: { ...def.values } } : {}),
        none: def.none ?? null,
        unset: def.unset ?? null,
        orNone: def.orNone === true,
        levels: read
          .levelsOf(def)
          .filter((l) => l.level !== "shipped")
          .map((l) => l.level),
        ...(named !== undefined ? { setFor: named } : {}),
        advice: (def.advice ?? []).map((a) => ({ ...a })),
        passed,
      };
    };
    const kind = setFor(def);
    const named = new Set(
      kind === null || kind === "profile"
        ? []
        : folders !== null && kind === "definition"
          ? [...(folders.definitions.get(def.key)?.keys() ?? [])]
          : folders !== null && kind === "standing"
            ? [...folders.standing.keys()]
            : read.named(def),
    );
    if (kind === null) settings.push(view());
    else if (kind === "connection") {
      // Each connection under each name or id a file sets it by, or by its id where none does; then the names no connection has.
      for (const c of connections) {
        const keys = [c.id, c.name].filter((key) => named.has(key));
        for (const key of keys.length === 0 ? [c.id] : keys) settings.push(view({ kind, key, name: c.name, known: true }));
      }
      const known = new Set(connections.flatMap((c) => [c.id, c.name]));
      for (const key of [...named].filter((key) => !known.has(key)).sort()) settings.push(view({ kind, key, name: key, known: false }));
    } else if (kind === "standing") {
      // Each standing session a file sets it for, by its key: a session has a row only where one is set.
      for (const key of [...named].sort()) settings.push(view({ kind, key, name: key, known: true }));
    } else if (kind === "tool") {
      // Each tool with a default of its own, then any other tool a file sets it for.
      const defaults = Object.keys(def.defaults ?? {}).sort();
      const known = new Set(defaults);
      for (const key of defaults) settings.push(view({ kind, key, name: key, known: true }));
      for (const key of [...named].filter((key) => !known.has(key)).sort()) settings.push(view({ kind, key, name: key, known: true }));
    } else if (kind === "definition") {
      // Each definition in force, by its name; then the names a file sets it for that no definition in force has.
      for (const d of definitions) settings.push(view({ kind, key: d, name: d, known: true }));
      const known = new Set(definitions);
      for (const key of [...named].filter((key) => !known.has(key)).sort()) settings.push(view({ kind, key, name: key, known: false }));
    } else {
      const known = new Set(["*", ...definitions]);
      for (const names of rows) settings.push(view({ kind, key: names.join("."), name: names.join(" · "), known: known.has(names[1] ?? ""), names }));
    }
  }
  return { chat, sections: SECTIONS.map((s) => ({ ...s })), files: read.levels.map((l) => ({ level: l.level, file: l.file, problem: l.problem })), settings, unread: allUnread, facts: deps.facts() };
}

/** A key checked for a level: its setting, the names its key writes, and what is written there; undefined takes the key away. */
interface CheckedWrite {
  key: string;
  def: Setting;
  name: Names | undefined;
  value: JsonValue | undefined;
}

/** Refused, in RPE's words, for the shipped file and for a chat's or a character's level with no chat named. */
function checkedLevel(level: LayerLevel, chat: string | null): void {
  if (level === "shipped") throw new RouteError(400, "The shipped file is never written: set the value at the global level, a character's or a chat's.");
  if ((level === "chat" || level === "character") && chat === null) throw new RouteError(400, level === "chat" ? 'Name the chat whose level this is: "chat": "<its id>".' : 'Name a chat of the character whose level this is: "chat": "<its id>".');
}

/** A key to write at `level`: `value` written (null takes it away, unless `none`), or `~` with `none`. Refused for a key no setting has, a level it is not read from, and a value it does not take. */
function checkedWrite(settings: readonly Setting[], level: LayerLevel, key: string, value: JsonValue, none: boolean): CheckedWrite {
  const found = settingOfKey(settings, key);
  if (found === null) throw new RouteError(400, `RPE reads no setting "${key}".`);
  const { def, name } = found;
  if (def.levels !== undefined && !def.levels.includes(level)) throw new RouteError(400, `${key} is read from the ${def.levels.filter((l) => l !== "shipped").join(" and ")} level alone.`);
  if (none) {
    if (def.orNone !== true) throw new RouteError(400, `${key} takes no ~: it takes ${takesWords(def)}.`);
    return { key, def, name, value: null };
  }
  if (value === null) return { key, def, name, value: undefined };
  const taken = takenValue(def, value, key, true);
  if (!taken.ok) throw new RouteError(400, taken.why);
  return { key, def, name, value: taken.value };
}

/** A config file's text with one key written, only its own lines changed. */
function splicedWith(settings: readonly Setting[], text: string, file: string, write: CheckedWrite): string {
  let doc: Record<string, unknown>;
  try {
    doc = yamlMapping(text, file);
  } catch (error) {
    throw new RouteError(409, error instanceof Error ? error.message : String(error));
  }
  const full = pathOf(write.def, write.name);
  const parent = full.slice(0, -1);
  let path = full;
  let written = write.value;
  // A key written short at this level (`hold: true` for `hold: { on: true }`): its own setting is written in its place, and
  // another key of that mapping is written with the short one's value kept beside it.
  const above = valueAt(doc as Mapping, parent);
  if (above !== undefined && !isMapping(above)) {
    const short = settings.find((d) => d.short === true && JSON.stringify(pathOf(d).slice(0, -1)) === JSON.stringify(parent));
    if (short === write.def) path = parent;
    else if (short !== undefined) {
      path = parent;
      written = { [pathOf(short).at(-1) ?? ""]: above, ...(write.value === undefined ? {} : { [full.at(-1) ?? ""]: write.value }) };
    }
  }
  try {
    return withKeyAt(text, path, written, file);
  } catch (error) {
    // His file in a layout the splice does not follow: nothing is written, and the answer names the line.
    if (error instanceof LayoutRefused) throw new RouteError(409, error.message);
    throw error;
  }
}

/** Writes checked keys into one level's config file and/or agent/profile folders: each key's own lines change, in order; any refused, nothing is written. */
async function writeAt(deps: Pick<SettingsDeps, "settings" | "levels" | "folderSettings">, level: LayerLevel, chat: string | null, writes: readonly CheckedWrite[], user = ""): Promise<void> {
  const folderWrites: FolderSettingWrite[] = [];
  const configWrites: CheckedWrite[] = [];
  for (const w of writes) {
    const kind = setFor(w.def);
    if (deps.folderSettings !== undefined && (kind === "definition" || kind === "standing" || kind === "profile")) {
      folderWrites.push({ kind, pattern: w.def.key, names: w.name === undefined ? [] : namesOf(w.name), value: w.value });
    } else {
      configWrites.push(w);
    }
  }
  if (configWrites.length > 0) {
    const levels = await deps.levels(chat, level === "chat" || level === "character");
    const target = levels.find((l) => l.level === level);
    if (target === undefined) throw new RouteError(409, `The ${level} level has no config file.`);
    await oneFileAtATime(target.disk, async () => {
      const before = (await readText(target.disk)) ?? "";
      const text = configWrites.reduce((at, write) => splicedWith(deps.settings, at, target.file, write), before);
      // Check the final batch under the file lock. Removing an override
      // exposes the shipped value, and a batch may change both intervals.
      const { startMs, askEveryMs, heartbeat } = SERVER_SETTING_DEFS;
      if (level === "global" && configWrites.some(w => w.key === startMs.key || w.key === askEveryMs.key || w.key === heartbeat.key)) {
        const shipped = await diskTexts(levels.filter(l => l.level === "shipped"));
        try {
          managedTiming(limitsOf(readConfig([...shipped, { level, file: target.file, text }], null, SERVER_SETTINGS)));
        } catch (error) {
          if (error instanceof ConfigError) throw new RouteError(400, error.message);
          throw error;
        }
      }
      if (text === before) return;
      await mkdir(dirname(target.disk), { recursive: true });
      await writeWhole(target.disk, text);
    });
  }
  if (folderWrites.length > 0 && deps.folderSettings !== undefined) {
    await deps.folderSettings.write(user, level, chat, folderWrites);
  }
}

/**
 * Writes one setting into one level's config file (or agent/profile folder for per-agent, standing, and profile keys),
 * as the user would write it: only the key's own lines change. Refused, in RPE's words, for a key no setting has, a level
 * it is not read from, a value it does not take, the shipped file, and a chat with no folder yet.
 */
export async function writeSetting(deps: Pick<SettingsDeps, "settings" | "levels" | "folderSettings">, asked: SettingsWrite, user = ""): Promise<void> {
  if (asked.value === undefined && asked.none !== true) throw new RouteError(400, 'Send the setting\'s "value" (null takes the key away at that level), or "none": true to set ~.');
  const chat = asked.chat ?? null;
  checkedLevel(asked.level, chat);
  await writeAt(deps, asked.level, chat, [checkedWrite(deps.settings, asked.level, asked.key, asked.value ?? null, asked.none === true)], user);
}

/**
 * Writes many settings into one level's config file (or agent/profile folders) in one batch, each checked as one write is,
 * in order: all of them, or none, refused naming the first key that cannot be written.
 */
export async function writeSettings(deps: Pick<SettingsDeps, "settings" | "levels" | "folderSettings">, asked: SettingsWriteMany, user = ""): Promise<void> {
  const chat = asked.chat ?? null;
  checkedLevel(asked.level, chat);
  const writes = asked.writes.map((w) => (w.remove === true ? checkedWrite(deps.settings, asked.level, w.key, null, false) : checkedWrite(deps.settings, asked.level, w.key, w.value, w.value === null)));
  if (writes.length === 0) return;
  await writeAt(deps, asked.level, chat, writes, user);
}

// ---------------------------------------------------------------- a profile renamed or removed, at every level

const profileNaming = shape.named("ProfileNaming", "A level whose config file names a profile as the one in force: its level, and where it is in words (every chat, a character's chats, a chat).", shape.object({ level: layerLevel, where: T }));

const profileNamingReply = shape.named("ProfileNamingReply", "Every level, of every character and every chat whether open or not, whose config file names the profile as the one in force.", shape.object({ profile: T, levels: shape.list(profileNaming) }));

const profileChange = shape.named(
  "ProfileChange",
  "A profile renamed (`to`: its new name, which holds no dot and no other profile has) or removed (`to`: null).",
  shape.object({ profile: shape.text({ blank: false }), to: shape.nullable(shape.text({ blank: false })) }),
);

const profileChanged = shape.named(
  "ProfileChanged",
  "The profile renamed or removed, and every level whose `profile` named it: renamed, each now names the new name; removed, each is taken back to no profile.",
  shape.object({ profile: T, to: shape.nullable(T), levels: shape.list(profileNaming) }),
);

/** A level's file as read for a change at every level: its text (null where there is none) and what it holds. Refused, naming it, where it does not read: what it names cannot be known. */
async function readLevel(found: LevelFound): Promise<{ found: LevelFound; text: string | null; doc: Mapping }> {
  const text = await readText(found.disk);
  if (text === null) return { found, text, doc: {} };
  try {
    return { found, text, doc: yamlMapping(text, found.file) as Mapping };
  } catch (error) {
    throw new RouteError(409, `The file of ${found.where} does not read, so whether it names the profile cannot be known; nothing was changed. ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Every level whose config file names `profile` as the one in force, with its text. */
async function levelsNaming(deps: Pick<SettingsDeps, "everyLevel">, profile: string): Promise<{ found: LevelFound; text: string | null; doc: Mapping }[]> {
  const read = await Promise.all((await deps.everyLevel()).map(readLevel));
  return read.filter((l) => l.doc.profile === profile);
}

/** A file's text with the key at `path` written (undefined takes it away), refused where his layout does not let it be. */
function spliced(text: string, path: readonly string[], value: JsonValue | undefined, file: string): string {
  try {
    return withKeyAt(text, path, value, file);
  } catch (error) {
    if (error instanceof LayoutRefused) throw new RouteError(409, `${error.message} Nothing was changed.`);
    throw error;
  }
}

interface FileEdit {
  found: LevelFound;
  before: string | null;
  after: string;
}

/**
 * Writes each file's new text, all of them or none: a file changed since it was read is refused, and each file written before the
 * refusal, or before a write that failed, gets its old text back.
 */
async function writeAll(edits: readonly FileEdit[]): Promise<void> {
  const done: FileEdit[] = [];
  try {
    for (const edit of edits) {
      await oneFileAtATime(edit.found.disk, async () => {
        if ((await readText(edit.found.disk)) !== edit.before) throw new RouteError(409, `The file of ${edit.found.where} changed while this was written; nothing was changed. Try again.`);
        await mkdir(dirname(edit.found.disk), { recursive: true });
        await writeWhole(edit.found.disk, edit.after);
      });
      done.push(edit);
    }
  } catch (error) {
    for (const edit of done.reverse()) await oneFileAtATime(edit.found.disk, () => writeWhole(edit.found.disk, edit.before ?? ""));
    throw error;
  }
}

/**
 * Renames a profile (its folder moved/updated under the new name) or removes it (its folder taken away), and moves every level whose `profile`
 * names it, of every character and every chat whether open or not, to the new name, or takes it back to no profile: every file
 * written, or none.
 */
export async function changeProfile(deps: Pick<SettingsDeps, "levels" | "everyLevel" | "folderSettings">, asked: Infer<typeof profileChange>, user = ""): Promise<Infer<typeof profileChanged>> {
  const { profile, to } = asked;
  if (deps.folderSettings !== undefined) {
    const folders = await deps.folderSettings.read(user, null);
    if (!folders.profiles.has(profile)) throw new RouteError(404, `There is no profile ${profile}.`);
    if (to !== null) {
      if (to.includes(".")) throw new RouteError(400, `A profile's name holds no dot, and ${to} has one: choose a name without.`);
      if (folders.profiles.has(to)) throw new RouteError(400, `A profile named ${to} is there already: choose another name, or remove it first.`);
    }
    const naming = await levelsNaming(deps, profile);
    const edits: FileEdit[] = naming.map((level) => ({
      found: level.found,
      before: level.text,
      after: spliced(level.text ?? "", ["profile"], to ?? undefined, level.found.file),
    }));
    await deps.folderSettings.renameProfile(user, profile, to);
    await writeAll(edits);
    return { profile, to, levels: naming.map((l) => ({ level: l.found.level, where: l.found.where })) };
  }
  const global = (await deps.levels(null)).find((l) => l.level === "global");
  if (global === undefined) throw new RouteError(409, "Your own level has no config file.");
  const own = await readLevel({ ...global, where: "every chat" });
  const tables = own.doc.profiles;
  if (!isMapping(tables) || !Object.hasOwn(tables, profile)) throw new RouteError(404, `There is no profile ${profile}.`);
  if (to !== null) {
    if (to.includes(".")) throw new RouteError(400, `A profile's name holds no dot, and ${to} has one: choose a name without.`);
    if (Object.hasOwn(tables, to)) throw new RouteError(400, `A profile named ${to} is there already: choose another name, or remove it first.`);
  }
  const naming = await levelsNaming(deps, profile);
  // Each file's new text, the user's own first: its table moved or taken away, then each file's own `profile` where it names the profile.
  const edits = new Map<string, FileEdit>();
  let ownText = own.text ?? "";
  if (to !== null) ownText = spliced(ownText, ["profiles", to], tables[profile] ?? null, own.found.file);
  edits.set(own.found.disk, { found: own.found, before: own.text, after: spliced(ownText, ["profiles", profile], undefined, own.found.file) });
  for (const level of naming) {
    const held = edits.get(level.found.disk);
    edits.set(level.found.disk, { found: held?.found ?? level.found, before: held?.before ?? level.text, after: spliced(held?.after ?? level.text ?? "", ["profile"], to ?? undefined, level.found.file) });
  }
  await writeAll([...edits.values()]);
  return { profile, to, levels: naming.map((l) => ({ level: l.found.level, where: l.found.where })) };
}

const settingsValues = shape.named(
  "SettingsValues",
  "The values in force of the settings whose keys begin with what was asked, by key, and the install's facts: what a page reads of its own settings, without the rest of each setting.",
  shape.object({
    values: shape.record(shape.json()), facts: shape.list(installFact),
    own: shape.optional(shape.record(shape.json()), "Explicit values at the chat level."),
    meta: shape.optional(shape.record(shape.object({ name: T, unit: shape.nullable(T), none: shape.nullable(T), takes }))),
  }),
);

/** The values in force of the settings under `under` (a prefix of their keys), each set once for all (none set per connection or per agent), for a chat's levels (null: those every chat shares). */
async function valuesNow(deps: SettingsDeps, chat: string | null, under: string, withMeta = false): Promise<Infer<typeof settingsValues>> {
  const read = readConfig(await diskTexts(await deps.levels(chat)), null, deps.settings);
  const prefixes = under.split(",").map(p => p.trim()).filter(Boolean);
  const result: Infer<typeof settingsValues> = { values: {}, facts: deps.facts() };
  if (chat) result.own = {};
  if (withMeta) result.meta = {};
  for (const def of deps.settings) {
    if (!prefixes.some(p => def.key.startsWith(p)) || setFor(def) !== null) continue;
    result.values[def.key] = read.read(def).value;
    if (result.meta) result.meta[def.key] = { name: def.name, unit: unitOf(def), none: def.none ?? null, takes: def.takes };
    if (result.own) {
      const entry = read.setAt(def).find(e => e.level === "chat");
      if (entry) result.own[def.key] = entry.value;
    }
  }
  return result;
}

/** What the Settings page's routes do, as functions: for the parts of RPE that read and write settings as the user would (the Assistant's tools). */
export interface SettingsService {
  /** Every setting as the levels' files stand, for a chat's levels (null: those every chat shares). */
  read(user: string, chat: string | null): Promise<SettingsReply>;
  /** Writes one setting into one level's config file (`writeSetting`) and answers every setting as it then stands. */
  write(user: string, asked: SettingsWrite): Promise<SettingsReply>;
}

export function settingsService(deps: SettingsDeps): SettingsService {
  return {
    read: (user, chat) => settingsNow(deps, user, chat),
    write: async (user, asked) => {
      await writeSetting(deps, asked, user);
      return await settingsNow(deps, user, asked.chat ?? null);
    },
  };
}

/** `GET` and `PUT /api/v1/settings`, `PUT /api/v1/settings/many`, and `GET /api/v1/settings/values`. */
export function settingsRoutes(deps: SettingsDeps) {
  const service = settingsService(deps);
  return [
    route({
      method: "GET",
      path: SETTINGS_PATH,
      access: "page",
      group: "settings",
      does: "Every setting RPH and RPE read, with the value in force for a chat (or for every chat), its default, the level and file it comes from, when a change takes effect, what it does and where the page shows it; one set per connection or per agent once for each.",
      query: { chat: shape.optional(T, "The chat whose levels are read; left out or empty, the levels every chat shares.") },
      reply: settingsReply,
      handle: ({ user, query }) => service.read(user, query.chat || null),
    }),
    route({
      method: "GET",
      path: `${SETTINGS_PATH}/values`,
      access: "page",
      group: "settings",
      does: "The values in force of the settings whose keys begin with `under` (a page's own: `pages.`), for a chat or for every chat, and the install's facts: what a page reads of its own settings at its start, without each setting's words, levels and advice.",
      query: {
        under: shape.field(shape.text({ blank: false }), "A prefix or comma-separated prefixes, such as `engine.,taps.,things.`."),
        meta: shape.optional(shape.yesNo(), "Include names, units, meanings of null and accepted values."),
        chat: shape.optional(T, "The chat whose levels are read; left out or empty, the levels every chat shares."),
      },
      reply: settingsValues,
      handle: ({ query }) => valuesNow(deps, query.chat || null, query.under, query.meta),
    }),
    route({
      method: "PUT",
      path: SETTINGS_PATH,
      access: "page",
      group: "settings",
      does: "Writes one setting into one level's config file, as the user would write it, and answers every setting as it then stands.",
      body: settingsWrite,
      reply: settingsReply,
      handle: ({ user, body }) => service.write(user, body),
    }),
    route({
      method: "PUT",
      path: `${SETTINGS_PATH}/many`,
      access: "page",
      group: "settings",
      does: "Writes many settings into one level's config file in one write, as the user would write them (each key's own lines changed, in order), each value checked as one write is: all of them, or none, refused naming the first key that cannot be written. Answers every setting as it then stands. The Agents page sets many agents and saves profiles through it.",
      body: settingsWriteMany,
      reply: settingsReply,
      handle: async ({ user, body }) => {
        await writeSettings(deps, body, user);
        return await settingsNow(deps, user, body.chat ?? null);
      },
    }),
    route({
      method: "GET",
      path: `${SETTINGS_PATH}/profile/naming`,
      access: "page",
      group: "settings",
      does: "Every level whose config file names a profile as the one in force (`profile`): yours, and every character's and every chat's, open or not, each with where it is in words. The Agents page names them before a profile is removed.",
      query: { profile: shape.field(shape.text({ blank: false }), "The profile's name.") },
      reply: profileNamingReply,
      handle: async ({ query }) => ({ profile: query.profile, levels: (await levelsNaming(deps, query.profile)).map((l) => ({ level: l.found.level, where: l.found.where })) }),
    }),
    route({
      method: "PUT",
      path: `${SETTINGS_PATH}/profile`,
      access: "page",
      group: "settings",
      does: "Renames a profile (`to` its new name) or removes it (`to` null): its table moved or taken away in your own file, and every level whose `profile` names it, of every character and every chat whether open or not, moved to the new name or taken back to no profile. Every file is written, or none; refused in plain words for a name with a dot, a name another profile has, a profile that is not there, and a file that does not read. Answers the levels it moved or took back.",
      body: profileChange,
      reply: profileChanged,
      handle: ({ user, body }) => changeProfile(deps, body, user),
    }),
    route({
      method: "POST",
      path: `${SETTINGS_PATH}/carry`,
      access: "page",
      group: "settings",
      does: "Carries per-agent keys set in a level's config file where they are no longer read (every carriable key, or one named by `level` and/or `key`) into the agents' own files or profile folders, recording them as carried, and answers every setting as it then stands.",
      body: settingsCarry,
      reply: settingsReply,
      handle: async ({ user, body }) => {
        if (deps.carry === undefined) throw new RouteError(501, "Carrying per-agent config keys is not wired here.");
        const chat = body.chat ?? null;
        const only = body.level !== undefined || body.key !== undefined ? { ...(body.level !== undefined ? { level: body.level } : {}), ...(body.key !== undefined ? { key: body.key } : {}) } : undefined;
        await deps.carry(user, chat, only);
        return await settingsNow(deps, user, chat);
      },
    }),
  ] as const;
}
