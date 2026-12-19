// Settings (plan §14, §5.2, §5.4 "Config", §2.1 point 5): every setting RPH and RPE read, found by what it does. The page is in
// sections of plain words, chosen from a row of them (a column beside the settings where the page is wide); a search over every
// setting's name and what it does; and a filter to the settings he changed. Each setting shows what it does, the control that fits
// it, its unit, the advice its value passes, what was shipped and a way back to it, and where it is set. With a chat open he chooses
// whether a change is for every chat or for this chat alone. The settings set for one connection or one agent at a time are a table,
// a row for each. The install's facts, and what waits for the server's command line, are listed under Server and service.

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Badge, Banner, Button, Disclosure, PageHeader, SearchField } from "../../../frontend/components";
import type { ExternalEntry, LayerLevel, LoreBooks, SettingsReply, SettingView, SwitchEntry } from "../../../shared/api";
import type { JsonValue } from "../../../shared/json";
import { useApp } from "../../app";
import { useRead } from "../../reading";
import type { RpeClient } from "../../client";
import type { ModelPickerClient, ModelPurpose } from "../../model-picker";
import type { PageEntry } from "../../page-entry";
import { useUiSetting, useUiSettings } from "../../ui-settings";
import { errorWords, LEVEL_WORDS } from "../../words";
import { LevelBar } from "./levelbar";
import { type ChangeLevel, indexSetting, isChanged, type SectionShown, sectionsOf, settingMatches } from "./model";
import { linkedProse, type RowActions, SettingRow } from "./row";
import { SettingsTable } from "./table";
import { type McpSignInActions, useMcpSignIn } from "./mcp-signin";
import { WaitingSection } from "./waiting";
import { chooseShowIds, showIdsChosen } from "../../kept/app";

// ---------------------------------------------------------------- the calls and the state over them

export interface SettingsCalls {
  read(): Promise<SettingsReply>;
  /** Writes `key` at `level`: `value` null takes it away there, and `none` sets `~`. */
  write(level: LayerLevel, key: string, value: JsonValue, none: boolean): Promise<SettingsReply>;
  /** Carries unread per-agent keys from config files into agent folders and profile folders. */
  carry?(level?: LayerLevel, key?: string): Promise<SettingsReply>;
}

// Concurrent editors in one shell can ask for the same level. Only share
// reads in flight. Layer values, permissions and named rows can change.
const reads = new WeakMap<object, Map<string | null, Promise<SettingsReply>>>();
type Definition = Pick<SettingView, "name" | "about" | "group" | "section" | "unit">;
const definitions = new WeakMap<object, Map<string, Definition>>();
const grouped = new WeakMap<SettingsReply, SectionShown[]>();

function layout(reply: SettingsReply) {
  let known = grouped.get(reply);
  if (!known) {
    known = sectionsOf(reply.sections, reply.settings);
    grouped.set(reply, known);
  }
  return known;
}

function readSettings(client: Pick<RpeClient, "call"> & Partial<Pick<RpeClient, "state" | "lifetime">>, chat: string | null) {
  const scope = client.lifetime?.() ?? client.state ?? client;
  const pending = reads.get(scope) ?? new Map<string | null, Promise<SettingsReply>>();
  reads.set(scope, pending);
  const current = pending.get(chat);
  if (current) return current;
  const read = client.call("GET /api/v1/settings", {}, { query: chat === null ? {} : { chat } }).then(reply => {
    // Reuse the static, normalized search text across chats. The actual
    // levels, advice and named choices always come from this chat's reply.
    const previous = definitions.get(scope);
    const next = new Map<string, Definition>();
    for (const row of reply.settings) {
      const old = next.get(row.pattern) ?? previous?.get(row.pattern);
      const { name, about, group, section, unit } = row;
      const definition = old && name === old.name && about === old.about && group === old.group && section === old.section && unit === old.unit
        ? old : { name, about, group, section, unit };
      next.set(row.pattern, definition);
      indexSetting(row, definition);
    }
    definitions.set(scope, next);
    return reply;
  }).finally(() => pending.delete(chat));
  pending.set(chat, read);
  return read;
}

/** The calls for `chat` (null: the levels every chat shares). */
export function settingsCalls(client: Pick<RpeClient, "call">, chat: string | null): SettingsCalls {
  return {
    read: () => readSettings(client, chat),
    write: (level, key, value, none) => client.call("PUT /api/v1/settings", {}, { body: { level, chat, key, value, none } }),
    carry: (level, key) => client.call("POST /api/v1/settings/carry", {}, { body: { chat, ...(level !== undefined ? { level } : {}), ...(key !== undefined ? { key } : {}) } }),
  };
}

/** What a page over the settings holds: the settings once read, or why they could not be; the key a write is out for; and RPE's refusal of the last write, by its key. */
export interface SettingsShown {
  reply: SettingsReply | null;
  loading: boolean;
  problem: string | null;
  busy: string | null;
  refusal: { key: string; words: string } | null;
}

export const NO_SETTINGS: SettingsShown = { reply: null, loading: true, problem: null, busy: null, refusal: null };

export interface SettingsControl extends RowActions {
  stop(): void;
}

/** The state over the calls: the settings at once, and as RPE answers each write; nothing once `stop()` is called. `written` is told of each write RPE took. */
export function settingsControl(calls: SettingsCalls, onChange: (shown: SettingsShown) => void, written: () => void = () => undefined): SettingsControl {
  let shown = NO_SETTINGS;
  let alive = true;
  const show = (next: SettingsShown): void => {
    if (!alive) return;
    shown = next;
    onChange(next);
  };
  calls.read().then(
    (reply) => show({ ...shown, reply, loading: false, problem: null }),
    (error: unknown) => show({ ...shown, loading: false, problem: errorWords(error) }),
  );
  const write = (key: string, level: LayerLevel, value: JsonValue, none: boolean): void => {
    show({ ...shown, busy: key, refusal: null });
    calls.write(level, key, value, none).then(
      (reply) => {
        show({ ...shown, reply, busy: null });
        written();
      },
      (error: unknown) => show({ ...shown, busy: null, refusal: { key, words: errorWords(error) } }),
    );
  };
  const carry = (level?: LayerLevel, key?: string): void => {
    if (calls.carry === undefined) return;
    const tag = key ?? "__carry__";
    show({ ...shown, busy: tag, refusal: null });
    calls.carry(level, key).then(
      (reply) => {
        show({ ...shown, reply, busy: null });
        written();
      },
      (error: unknown) => show({ ...shown, busy: null, refusal: { key: tag, words: errorWords(error) } }),
    );
  };
  return {
    onWrite: write,
    onTakeAway: (key, level) => write(key, level, null, false),
    onCarry: carry,
    stop() {
      alive = false;
    },
  };
}

/**
 * The settings of a chat's levels (null: those every chat shares), read and written by one control while the page is open; `written`
 * hears of each write RPE took. A change of `again` reads them again (a definition added by a file written), what was read staying
 * shown until the new read comes.
 */
export function useSettings(chat: string | null, written: () => void = () => undefined, again: unknown = null): { shown: SettingsShown; actions: RowActions } {
  const app = useApp();
  // The page's own settings (pages.*) are read again after each write.
  const ui = useUiSettings();
  const [shown, setShown] = useState<SettingsShown>(NO_SETTINGS);
  const [control, setControl] = useState<SettingsControl | null>(null);
  const readFor = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (readFor.current !== chat) setShown(NO_SETTINGS);
    readFor.current = chat;
    const made = settingsControl(settingsCalls(app.client, chat), setShown, () => {
      ui.reread();
      written();
    });
    setControl(made);
    return () => made.stop();
  }, [chat, again]);
  return { shown, actions: { onWrite: (key, level, value, none) => control?.onWrite(key, level, value, none), onTakeAway: (key, level) => control?.onTakeAway(key, level), onCarry: (level, key) => control?.onCarry?.(level, key) } };
}

// ---------------------------------------------------------------- the view

/** The settings that name a connection or a definition, by key: each is chosen among them rather than typed. */
const NAMES: Readonly<Record<string, "connections" | "definitions">> = { "turn.passConnection": "connections", "embedding.connection": "connections", "pictures.connection": "connections", "rules.classifier.connection": "connections", "rules.judge": "connections", "calls.refusalFallback": "connections", "turn.lead": "definitions" };

/** Resolves the connection and model purpose for any `*.model` setting on the Settings page. */
export function modelContextFor(s: SettingView, all: readonly SettingView[]): { connection: string | null; of: ModelPurpose } | null {
  if (s.takes.type !== "text" || !s.key.endsWith(".model")) return null;
  const of: ModelPurpose =
    s.key === "embedding.model"
      ? "embedding"
      : s.key === "pictures.model"
        ? "picture"
        : s.key === "rules.classifier.model"
          ? "classifier"
          : "chat";
  const siblingKey = `${s.key.slice(0, -".model".length)}.connection`;
  const siblingVal = all.find((other) => other.key === siblingKey)?.value;
  const connection = typeof siblingVal === "string" && siblingVal.trim() !== "" ? siblingVal.trim() : "default";
  return { connection, of };
}

/** The section the facts of the install and what waits for the server are shown under. */
const SERVER_SECTION = "Server and service";

/** Note shown beside the stream / whole-reply hold settings (`4.01-tasks.md` §5.1 line 602). */
const STREAM_HOLD_NOTE = "With streaming off, a reply that takes longer than the hold arrives by Go on, on the turn's page.";
const STREAM_HOLD_KEYS: ReadonlySet<string> = new Set(["reply.wholeHoldSeconds", "reply.releaseParts", "lumiverse.reply.holdSeconds"]);

function displayOf(reply: SettingsReply | null, query: string, changed: boolean, section: string | null, key: string | null, offset: number, size: number) {
  const all = reply ? layout(reply) : [];
  const filtering = !!query.trim() || changed;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = filtering && reply ? reply.settings.filter(s => settingMatches(s, words) && (!changed || isChanged(s))) : [];
  const start = offset < matches.length ? offset : 0;
  const found = reply && filtering ? sectionsOf(reply.sections, matches.slice(start, start + size)) : [];
  const target = section ?? (key && reply?.settings.find(s => s.key === key)?.section);
  const current = all.find(s => s.title === target) ?? all[0];
  return { all, found, current, count: matches.length, start, size, filtering, changedCount: all.reduce((n, s) => n + s.changed, 0) };
}

export interface SettingsViewProps extends RowActions {
  display?: ReturnType<typeof displayOf>;
  onPage?(offset: number): void;
  openGroup?(title: string): boolean;
  toggleGroup?(title: string): void;
  /** Optional RPE client for loading models in model-name settings. */
  client?: ModelPickerClient;
  chat: string | null;
  shown: SettingsShown;
  /** Where a change goes: every chat, or this chat (with a chat open). */
  level: ChangeLevel;
  onLevel(level: ChangeLevel): void;
  query: string;
  onQuery(query: string): void;
  changedOnly: boolean;
  onChangedOnly(on: boolean): void;
  /** The section shown; null for the first, or the one that holds `openKey`. */
  section: string | null;
  onSection(title: string): void;
  /** The setting the address names: its section is shown and it is marked. */
  openKey: string | null;
  /** His connections' and definitions' names, which the settings that name one are chosen among. */
  connections: readonly string[] | null;
  definitions: readonly string[] | null;
  books: LoreBooks | null;
  switches: readonly SwitchEntry[] | null;
  switchesProblem: string | null;
  external?: readonly ExternalEntry[] | null;
  externalProblem?: string | null;
  mcpSignIn?: McpSignInActions | null;
  onGo(page: "connections" | "agents" | "cast" | "files" | "storage"): void;
}

function SectionBody(props: SettingsViewProps & { shownSection: SectionShown }) {
  const section = props.shownSection;
  const prose = (text: string) => linkedProse(text, props.chat, props.onGo);
  // The profiles a file sets, which `profile` is chosen among; a connection an agent or a profile's row runs on, among his and `default`.
  const allSettings = props.shown.reply?.settings ?? [];
  const profiles = [...new Set(allSettings.flatMap((s) => (s.setFor?.kind === "profile" && s.setFor.names?.[0] !== undefined ? [s.setFor.names[0]] : [])))];
  const choices = (s: SettingView): readonly string[] | null => {
    if (s.key === "profile" || s.pattern === "standing.<key>.profile") return profiles.length === 0 ? null : profiles;
    if (s.pattern.endsWith(".<definition>.connection") || s.pattern.endsWith(".<selector>.connection")) return props.connections === null ? null : ["default", ...props.connections];
    const from = NAMES[s.key];
    return from === undefined ? null : from === "connections" ? props.connections : props.definitions;
  };
  const modelContext = (s: SettingView) => modelContextFor(s, allSettings);
  const refusalOf = (key: string): string | null => (props.shown.refusal !== null && props.shown.refusal.key === key ? props.shown.refusal.words : null);
  const unread = props.shown.reply?.unread ?? [];
  return (
    <section class="rpe-set-section" data-section={section.title}>
      <div class="rpe-set-sectionhead">
        <h3 class="lre-section-title">{section.title}</h3>
        <p class="rpe-meta">{prose(section.about)}</p>
      </div>
      {section.title === "Agents" ? (
        <p class="rpe-line rpe-meta">{prose("Set models, effort and limits together in Agents. Manage model windows and reply lengths in Connections.")}</p>
      ) : section.title === "Files and storage" ? (
        <p class="rpe-line rpe-meta">{prose("Open Files to edit guidance or Storage to check space and make a backup.")}</p>
      ) : section.title === "Connections and model calls" ? (
        <p class="rpe-line rpe-meta">{prose("Manage providers and test reply formats in Connections.")}</p>
      ) : null}
      {section.groups.map((group) => (
        <div key={group.title} class="rpe-set-group" data-group={group.title}>
          <h4 class="rpe-set-grouptitle">
            {!props.openGroup ? group.title : (
              <button type="button" class="lre-btn ghost sm" aria-expanded={props.openGroup(group.title)} onClick={() => props.toggleGroup?.(group.title)}>
                {props.openGroup(group.title) ? "▾ " : "▸ "}{group.title} ({group.settings.length})
              </button>
            )}
          </h4>
          {props.openGroup && !props.openGroup(group.title) ? null : group.table !== null ? (
            <SettingsTable prose={prose} settings={group.settings} kind={group.table} level={props.level} busy={props.shown.busy} refusal={props.shown.refusal} choices={choices} books={props.books} client={props.client} modelContext={modelContext} openKey={props.openKey} unread={unread} onWrite={props.onWrite} onTakeAway={props.onTakeAway} {...(props.onCarry !== undefined ? { onCarry: props.onCarry } : {})} {...(group.table === "standing" && props.chat !== null ? { onCast: () => props.onGo("cast") } : {})} />
          ) : (
            <ul class="rpe-plain rpe-set-rows">
              {group.settings.map((s) => (
                <SettingRow prose={prose} key={s.key} setting={s} level={props.level} busy={props.shown.busy} refusal={refusalOf(s.key)} choices={choices(s)} books={props.books} client={props.client} modelContext={modelContext(s)} opened={props.openKey === s.key} {...(STREAM_HOLD_KEYS.has(s.key) ? { aside: STREAM_HOLD_NOTE } : {})} unread={unread.filter((u) => u.key === s.key)} onWrite={props.onWrite} onTakeAway={props.onTakeAway} {...(props.onCarry !== undefined ? { onCarry: props.onCarry } : {})} />
              ))}
            </ul>
          )}
        </div>
      ))}
      {section.title === SERVER_SECTION ? <ServerExtras {...props} /> : null}
    </section>
  );
}

/** What the command line sets and what waits for it: listed, never written here. */
function ServerExtras(props: SettingsViewProps) {
  const facts = props.shown.reply?.facts ?? [];
  return (
    <>
      <WaitingSection switches={props.switches} problem={props.switchesProblem} external={props.external} externalProblem={props.externalProblem} mcpSignIn={props.mcpSignIn} />
      {facts.length === 0 ? null : (
        <Disclosure summary={`The install (${facts.length})`}>
          <p class="rpe-meta">Set by the command line (rpe up, rpe lumiverse), never on this page.</p>
          <ul class="lre-stack rpe-plain">
            {facts.map((fact) => (
              <li key={fact.key} class="rpe-line" data-fact={fact.key}>
                <strong>{fact.name}</strong>: {fact.value === null ? "not set" : typeof fact.value === "string" ? fact.value : JSON.stringify(fact.value)}
                <span class="rpe-meta">{fact.from === "environment" ? " (given by the environment, over config.json)" : fact.from === "install" ? " (where the install put it)" : " (config.json)"}</span>
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </>
  );
}

/** What this browser keeps for itself and RPE's settings do not hold: Show ids, written here and nowhere else. */
export function DeviceChoices() {
  const [ids, setIds] = useState(showIdsChosen);
  const [refused, setRefused] = useState(false);
  return (
    <section class="rpe-set-section" data-section="device">
      <div class="rpe-set-sectionhead">
        <h3 class="lre-section-title">On this device</h3>
        <p class="rpe-meta">Kept by this browser alone: not in RPE's settings, and not on your other devices.</p>
      </div>
      <div class="rpe-set-group" data-device="show-ids">
        <label class="rpe-switch">
          <input
            type="checkbox"
            role="switch"
            aria-label="Show ids"
            checked={ids}
            onChange={() => {
              const kept = chooseShowIds(!ids);
              setRefused(!kept);
              if (kept) setIds(!ids);
            }}
          />
          <span class="rpe-switch-track" aria-hidden="true" />
          <span>Show ids</span>
        </label>
        <p class="rpe-meta">Shows each id beside its name in Build (people, places, things, kinds, tables and the rest), for when a rule, a formula or a line of lore names one by its id. Play shows names only, as your character knows them.</p>
        {refused ? <p class="rpe-meta">This browser does not let pages keep anything, so Show ids cannot be kept here.</p> : null}
      </div>
    </section>
  );
}

export function SettingsView(props: SettingsViewProps) {
  const { shown } = props;
  const reply = shown.reply;
  const searching = props.query.trim() !== "";
  const { all, found, current, count, start, size, filtering, changedCount } = props.display ??
    displayOf(reply, props.query, props.changedOnly, props.section, props.openKey, 0, Infinity);
  return (
    <div class="lre-stack rpe-page rpe-set-page" data-page="settings" data-chat={props.chat ?? undefined}>
      <PageHeader title="Settings" subtitle={props.chat === null ? "What RPE and its agents run under. A change here is for every chat; open a chat to make one for it alone." : "What RPE and its agents run under in this chat."} />
      {props.chat === null ? null : <LevelBar level={props.level} onLevel={props.onLevel} />}
      <div class="rpe-set-tools">
        <SearchField value={props.query} label="Find a setting" placeholder="Find a setting by what it does" status={searching ? `${count} found` : undefined} onInput={props.onQuery} />
        <button type="button" class="rpe-set-filter" aria-pressed={props.changedOnly} onClick={() => props.onChangedOnly(!props.changedOnly)}>
          Changed <Badge tone={changedCount > 0 ? "accent" : "neutral"}>{String(changedCount)}</Badge>
        </button>
      </div>
      {shown.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The settings could not be read">
          <span>{shown.problem}</span>
        </Banner>
      )}
      {reply === null ? (
        shown.loading ? <p class="lre-muted rpe-line">Reading the settings…</p> : null
      ) : (
        <>
          {reply.files.flatMap((f) =>
            f.problem === null
              ? []
              : [
                  <Banner key={f.file} tone="warn" icon="alert" title={`${f.file} could not be read`}>
                    <span>{f.problem}</span>
                  </Banner>,
                ],
          )}
          {reply.unread.length === 0 ? null : (
            <Banner
              tone="warn"
              icon="alert"
              title="Set here, where it is no longer read."
              {...(reply.unread.some((u) => u.carriable) && props.onCarry !== undefined
                ? {
                    actions: (
                      <Button size="sm" busy={shown.busy === "__carry__"} onClick={() => props.onCarry?.()}>
                        Carry all
                      </Button>
                    ),
                  }
                : {})}
            >
              <ul class="rpe-plain lre-stack" data-unread-settings>
                {reply.unread.map((u) => (
                  <li key={`${u.level}:${u.key}`} class="rpe-line" data-unread-key={u.key}>
                    <span>{u.message}</span>{" "}
                    {u.carriable && props.onCarry !== undefined ? (
                      <Button size="sm" variant="ghost" busy={shown.busy === u.key} onClick={() => props.onCarry?.(u.level, u.key)}>
                        Carry it
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Banner>
          )}
          {filtering ? (
            <div class="lre-stack rpe-set-body">
              <p class="rpe-meta">{count === 0 ? (props.changedOnly && !searching ? "Nothing differs from what was shipped." : "No setting matches that.") : `${count} ${count === 1 ? "setting" : "settings"}${props.changedOnly ? " changed" : ""}${searching ? " found" : ""}.`}</p>
              {count > size && (
                <div class="lre-inline">
                  <Button size="sm" disabled={!start} onClick={() => props.onPage?.(start - size)}>Previous</Button>
                  <span>{start + 1}–{Math.min(start + size, count)} of {count}</span>
                  <Button size="sm" disabled={start + size >= count} onClick={() => props.onPage?.(start + size)}>Next</Button>
                </div>
              )}
              {found.map((section) => (
                <SectionBody key={section.title} {...props} shownSection={section} />
              ))}
            </div>
          ) : (
            <div class="rpe-set-layout">
              <nav class="rpe-set-nav" aria-label="Sections">
                {all.map((section) => (
                  <button key={section.title} type="button" aria-current={section === current ? "true" : undefined} onClick={() => props.onSection(section.title)}>
                    <span>{section.title}</span>
                    {section.changed > 0 ? <Badge tone="accent">{String(section.changed)}</Badge> : null}
                  </button>
                ))}
              </nav>
              <div class="lre-stack rpe-set-body">{current === undefined ? null : <SectionBody {...props} shownSection={current} />}</div>
            </div>
          )}
          <p class="rpe-meta">Read from {reply.files.map((f) => `${f.file} (${LEVEL_WORDS[f.level]})`).join(", ")}.</p>
        </>
      )}
      <DeviceChoices />
    </div>
  );
}

export function SettingsPage(props: { chat: string | null; at?: readonly string[] }) {
  const app = useApp();
  const { chat } = props;
  const { shown, actions } = useSettings(chat);
  // A change is for every chat until he chooses this chat alone.
  const [level, setLevel] = useState<ChangeLevel>("global");
  const [query, setQuery] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const [section, setSection] = useState<string | null>(null);
  const openKey = props.at?.[0] ?? null;
  const size = useUiSetting("rowsAtOnce");
  const [offset, setOffset] = useState(0);
  const [opened, setOpened] = useState(() => new Map<string, boolean>());
  const display = useMemo(() => displayOf(shown.reply, query, changedOnly, section, openKey, offset, size),
    [shown.reply, query, changedOnly, section, openKey, offset, size]);
  const current = display.current;
  const groupKey = (title: string) => `${current?.title}\0${title}`;
  const initial = current?.groups.find(group => group.settings.some(row => row.key === openKey)) ?? current?.groups[0];
  const openGroup = (title: string) => opened.get(groupKey(title)) ?? (initial?.title === title);
  const visible = display.filtering ? display.found : current ? [current] : [];
  const fields = visible.flatMap(s => s.groups.flatMap(g => display.filtering || openGroup(g.title) ? g.settings : []));
  const server = visible.some(s => s.title === SERVER_SECTION);
  const needConnections = fields.some(s => NAMES[s.key] === "connections" || /\.<(definition|selector)>\.connection$/.test(s.pattern));
  const needAgents = fields.some(s => NAMES[s.key] === "definitions");
  const [reloadExternal, setReloadExternal] = useState(0);
  const switches = useRead(!server ? null : () => app.client.call("GET /api/v1/switches", {}).then((got) => got.switches), [reloadExternal]);
  const external = useRead(!server ? null : () => app.client.call("GET /api/v1/external", {}, { query: chat === null ? {} : { chat } }).then((got) => got.entries), [chat, reloadExternal]);
  const mcpSignIn = useMcpSignIn(external.value, () => setReloadExternal((n) => n + 1));
  const connections = useRead(!needConnections ? null : () => app.client.call("GET /api/v1/connections", {}).then((got) => got.connections.map((c) => c.name)), []);
  const definitions = useRead(!needAgents ? null : () => app.client.call("GET /api/v1/agents", {}, { query: chat === null ? {} : { chat } }).then((got) => got.agents.map((a) => a.name)), [chat]);
  // His books are the choice `lore.books` is made from; with no chat open there are none to choose among.
  const books = useRead(chat === null || !fields.some(s => s.key === "lore.books") ? null : () => app.client.call("GET /api/v1/chats/:chat/lore/books", { chat }), [chat]);
  useEffect(() => setLevel("global"), [chat]);
  useEffect(() => {
    if (!openKey) return;
    setSection(null);
    setOpened(new Map());
    setQuery("");
    setChangedOnly(false);
  }, [openKey]);
  // The setting the address names is brought into view once the settings are read.
  useEffect(() => {
    if (openKey === null || shown.reply === null) return;
    globalThis.document?.querySelector(`[data-setting="${CSS.escape(openKey)}"]`)?.scrollIntoView({ block: "center" });
  }, [openKey, shown.reply === null, current?.title, display.filtering, opened]);
  return (
    <SettingsView
      display={display}
      onPage={setOffset}
      openGroup={display.filtering ? undefined : openGroup}
      toggleGroup={title => setOpened(new Map(opened).set(groupKey(title), !openGroup(title)))}
      client={app.client}
      chat={chat}
      shown={shown}
      level={level}
      onLevel={setLevel}
      query={query}
      onQuery={value => { setQuery(value); setOffset(0); }}
      changedOnly={changedOnly}
      onChangedOnly={value => { setChangedOnly(value); setOffset(0); }}
      section={section}
      onSection={setSection}
      openKey={openKey}
      connections={connections.value}
      definitions={definitions.value}
      books={books.value}
      switches={switches.value}
      switchesProblem={switches.problem}
      external={external.value}
      externalProblem={external.problem}
      mcpSignIn={mcpSignIn}
      onGo={(page) => app.go({ page, chat })}
      {...actions}
    />
  );
}

export const entry: PageEntry = { id: "settings", title: "Settings", icon: "sliders", shells: ["web", "drawer"], needsChat: false, withChat: true, often: false, order: 110, render: (route) => <SettingsPage chat={route.chat ?? null} at={route.at} /> };
