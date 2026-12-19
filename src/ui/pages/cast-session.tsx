// A character's session on its sheet (build 4, "Their session"): the session that plays it (its own, `character:<id>`, or its group's
// ensemble, `ensemble:<slug>`), where it stands, its window against its model's, what waits for it, its last work with its last words, and
// its settings: the profile it runs on, whether it is trusted to answer as the reply (beside whether `cast.line` lets any), how it is
// played off-screen (beside the casting's dial it follows otherwise), its group, and a principal's parking. Each setting is written by his
// own press through the route that keeps it, and the panel reads again after each write and when the chat's live view says it changed.

import { useEffect, useRef, useState } from "preact/hooks";
import type { EntryCardProps, WriteShown } from "../records";
import { Fields } from "../records";
import { replyOf } from "../client";
import { useRead } from "../reading";
import type { CharacterReply, KnowledgeItems, CastingAsk, CastRole, JsonValue, OffscreenMode } from "../../shared/api";
import { Badge, Banner, Button, Disclosure, Meter, Pre } from "../../frontend/components";
import { useApp } from "../app";
import type { RpeClient } from "../client";
import { onChatChange } from "../live/chat-refresh";
import { counted, errorWords, num, when } from "../words";
import { SettingName } from "./settings/names";
import { type SessionReply, type SessionState, sheetCall, type StretchStatus } from "./cast-routes";

const OFFSCREEN_MODES: readonly OffscreenMode[] = ["played", "told", "engine", "off"];

/** The casting dials a character's off-screen play follows where its sheet sets none. */
function offscreenDials(casting: CastRole): string[] {
  return casting === "principal" ? ["offscreen.principals.together", "offscreen.principals.alone"] : casting === "supporting" ? ["offscreen.supporting"] : ["offscreen.extras"];
}

/** One write of the panel, by what it sets. */
export type SessionWrite =
  | { what: "profile"; profile: string | null }
  | { what: "line"; line: boolean }
  | { what: "offscreen"; offscreen: OffscreenMode | null }
  | { what: "group"; group: string | null }
  | { what: "parked"; parked: boolean };

/** What the panel shows: the session as last read, the settings it is shown beside, and how the last write went. */
export interface SessionShown {
  session: SessionReply | null;
  /** Why the session could not be read, in RPE's words. */
  problem: string | null;
  /** Whether `cast.line` lets a trusted character answer as the reply in this chat; null while it is not read. */
  lineOn: boolean | null;
  /** The off-screen settings in force for this chat, by key (`offscreen.on` and the casting dials). */
  offscreen: Readonly<Record<string, JsonValue>>;
  /** The write that is out now. */
  writing: SessionWrite["what"] | null;
  /** What the last write did, in words. */
  wrote: { what: SessionWrite["what"]; notes: string[] } | null;
  /** Why the last write was not done, in RPE's words. */
  writeProblem: string | null;
  /** The group as he is typing it; null: as the session's settings hold it. */
  group: string | null;
}

export const NO_SESSION: SessionShown = { session: null, problem: null, lineOn: null, offscreen: {}, writing: null, wrote: null, writeProblem: null, group: null };

export interface SessionReader {
  write(write: SessionWrite): void;
  /** Keeps the group as it is typed. */
  typeGroup(group: string): void;
  refresh(): void;
  stop(): void;
}

/**
 * Reads a character's session and the settings it is shown beside, and writes its settings: the profile through the session's route, trust
 * and off-screen play through the sheet's settings, group and parking through the casting. The casting route takes a pin away from a write
 * that names no casting, so a pinned one's group or parking is sent with its casting and pin as they stand, and an unpinned one's alone.
 * Each write is read again after; an answer that comes after a newer read, or after `stop()`, is let go.
 */
export function readSession(client: Pick<RpeClient, "call">, chat: string, character: string, casting: { as: CastRole; pinned: boolean }, onChange: (shown: SessionShown) => void): SessionReader {
  let shown = NO_SESSION;
  let alive = true;
  let nth = 0;
  const show = (next: Partial<SessionShown>): void => {
    if (!alive) return;
    shown = { ...shown, ...next };
    onChange(shown);
  };
  const params = { chat, character };
  const read = (): void => {
    const mine = ++nth;
    const current = (): boolean => mine === nth;
    sheetCall(client, "GET /api/v1/chats/:chat/cast/:character/session", params).then(
      (session) => {
        if (current()) show({ session, problem: null });
      },
      (error: unknown) => {
        if (current()) show({ problem: errorWords(error) });
      },
    );
    client.call("GET /api/v1/settings/values", {}, { query: { under: "cast.line", chat } }).then(
      (values) => {
        if (current()) show({ lineOn: typeof values.values["cast.line"] === "boolean" ? values.values["cast.line"] : null });
      },
      () => undefined,
    );
    client.call("GET /api/v1/settings/values", {}, { query: { under: "offscreen.", chat } }).then(
      (values) => {
        if (current()) show({ offscreen: values.values });
      },
      () => undefined,
    );
  };
  read();
  return {
    write(write) {
      if (shown.writing !== null) return;
      show({ writing: write.what, wrote: null, writeProblem: null });
      const done = (notes: string[]): void => {
        show({ writing: null, wrote: { what: write.what, notes }, ...(write.what === "group" ? { group: null } : {}) });
        read();
      };
      const failed = (error: unknown): void => show({ writing: null, writeProblem: errorWords(error) });
      const kept: Pick<CastingAsk, "as" | "pin"> = casting.pinned ? { as: casting.as, pin: true } : { as: null, pin: false };
      switch (write.what) {
        case "profile":
          sheetCall(client, "PUT /api/v1/chats/:chat/cast/:character/session/profile", params, { body: { profile: write.profile } }).then(() => done([]), failed);
          break;
        case "line":
          client.call("PUT /api/v1/chats/:chat/cast/:character/settings", params, { body: { line: write.line } }).then((answer) => done(answer.notes), failed);
          break;
        case "offscreen":
          client.call("PUT /api/v1/chats/:chat/cast/:character/settings", params, { body: { offscreen: write.offscreen } }).then((answer) => done(answer.notes), failed);
          break;
        case "group":
          client.call("POST /api/v1/chats/:chat/cast/:character/casting", params, { body: { ...kept, group: write.group } }).then((answer) => done(answer.notes), failed);
          break;
        case "parked":
          client.call("POST /api/v1/chats/:chat/cast/:character/casting", params, { body: { ...kept, parked: write.parked } }).then((answer) => done(answer.notes), failed);
          break;
      }
    },
    typeGroup(group) {
      show({ group });
    },
    refresh: read,
    stop() {
      alive = false;
    },
  };
}

const STATE_WORDS: Readonly<Record<SessionState, string>> = {
  idle: "idle: open, and nothing for it to do now",
  working: "at work now",
  waiting: "waiting on an answer it asked for",
  listening: "listening in a window it was given",
  paused: "paused by you",
  resting: "resting: the character is parked, so it is not woken",
  "not opened": "not opened yet: it opens at the first words said to it",
};

const STATE_TONES: Readonly<Record<SessionState, "accent" | "warn" | "pos" | undefined>> = { idle: undefined, working: "accent", waiting: "accent", listening: "accent", paused: "warn", resting: "warn", "not opened": undefined };

const STATUS_WORDS: Readonly<Record<StretchStatus, string>> = {
  working: "still at work",
  done: "done",
  asked: "it asked and waits",
  limit: "stopped at a limit you set",
  stopped: "stopped",
  failed: "failed",
  cut: "cut short",
};

export const OFFSCREEN_WORDS: Readonly<Record<OffscreenMode, string>> = {
  played: "played: its session plays the time that passed, in a scene",
  told: "told: it is given what passed, in a few lines",
  engine: "the engine's step alone",
  off: "not played",
};

/** A setting's value as a line says it. */
function valueWords(value: JsonValue | undefined): string {
  if (value === undefined) return "not read";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (value === null) return "none";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** Who plays the character, in a line: its own session, or its group's ensemble. */
export function playedWords(session: SessionReply): string {
  if (session.key.startsWith("ensemble:")) return `Shared Inner Voice · ${session.settings.group || "Ensemble"}`;
  return "Individual Inner Voice";
}

/** The window as a line: how much it holds against what its model takes. */
export function windowWords(window: SessionReply["window"]): string {
  if (window === null) return "No window yet: it has not run.";
  if (window.of === null) return `Its window holds ${counted(window.tokens, "token")}; its model's window is not known.`;
  return `Its window holds ${num(window.tokens)} of the ${counted(window.of, "token")} its model takes (${Math.round((window.tokens / window.of) * 100)}%).`;
}

/** What waits for it, as a line. */
export function inboxWords(inbox: SessionReply["inbox"]): string {
  if (inbox.words === 0 && inbox.payloads === 0) return "Nothing waits for it.";
  return `Waiting for it: ${[inbox.words === 0 ? null : counted(inbox.words, "thing said to it", "things said to it"), inbox.payloads === 0 ? null : counted(inbox.payloads, "payload")].filter((p) => p !== null).join(" and ")}.`;
}

/** Its last work, as a line. */
export function lastWords(last: NonNullable<SessionReply["last"]>): string {
  const of = last.job === null ? `turn ${last.turn}` : `turn ${last.turn}, in job ${last.job}`;
  const span = last.ended === null ? `began ${when(last.began)}` : `${when(last.began)} to ${when(last.ended)}`;
  return `Its last work: ${of}, ${span}, ${STATUS_WORDS[last.status]}; ${counted(last.calls, "call")}, ${counted(last.tokensIn, "token")} in and ${num(last.tokensOut)} out.`;
}

const typed = (e: Event): string => (e.currentTarget as HTMLInputElement | HTMLSelectElement).value;
const checked = (e: Event): boolean => (e.currentTarget as HTMLInputElement).checked;

export interface SessionViewProps {
  shown: SessionShown;
  casting: CastRole;
  onWrite(write: SessionWrite): void;
  onGroup(group: string): void;
}

/** The panel as drawn from what was read. */
export function SessionView(props: SessionViewProps) {
  const { shown, casting } = props;
  const s = shown.session;
  const busy = shown.writing !== null;
  if (s === null) {
    return shown.problem === null ? (
      <p class="lre-muted rpe-line">Reading its session…</p>
    ) : (
      <Banner tone="neg" icon="alert" title="Its session could not be read">
        <span>{shown.problem}</span>
      </Banner>
    );
  }
  const group = shown.group ?? s.settings.group ?? "";
  const dials = offscreenDials(casting);
  const personal = casting !== "extra" && s.key.startsWith("character:");
  const offscreenOff = shown.offscreen["offscreen.on"] === false;
  return (
    <div class="lre-stack rpe-cast-session" data-session={s.key} data-state={s.state}>
      {shown.problem === null ? null : (
        <Banner tone="warn" icon="alert" title="Shown as last read">
          <span>{shown.problem}</span>
        </Banner>
      )}
      <p class="rpe-line">{casting === "extra" ? "An extra has no session of its own: the gm's lane voices it where it is needed." : playedWords(s)}</p>
      <div class="lre-inline rpe-wrap">
        <Badge tone={STATE_TONES[s.state]}>{STATE_WORDS[s.state]}</Badge>
        <span class="rpe-meta">{[`definition ${s.definition}`, s.tier === null ? null : `tier ${s.tier}`, s.lane === null ? null : `lane ${s.lane}`].filter((p) => p !== null).join(" · ")}</span>
      </div>
      <p class="rpe-line" data-window>
        {windowWords(s.window)}
      </p>
      {s.window === null || s.window.of === null ? null : <Meter label="Its window" value={s.window.tokens} max={s.window.of} />}
      <p class="rpe-line" data-inbox>
        {inboxWords(s.inbox)}
      </p>
      {s.last === null ? (
        <p class="lre-muted rpe-line" data-last>
          It has done no work yet.
        </p>
      ) : (
        <div class="lre-stack" data-last>
          <p class="rpe-line">{lastWords(s.last)}</p>
          {s.last.error === null ? null : (
            <Banner tone="neg" icon="alert" title="That work failed. Its cause, as it was recorded:">
              <Pre text={s.last.error} />
            </Banner>
          )}
          <Disclosure summary="Its last words">
            <Pre text={s.last.text} mono={false} />
          </Disclosure>
        </div>
      )}
      {shown.wrote === null ? null : (
        <Banner tone="info" icon="check" title="Saved">
          {shown.wrote.notes.map((note, i) => (
            <span key={i}>{note}</span>
          ))}
        </Banner>
      )}
      {shown.writeProblem === null ? null : (
        <Banner tone="neg" icon="alert" title="Not done">
          <span data-problem>{shown.writeProblem}</span>
        </Banner>
      )}
      <div class="lre-stack" data-session-settings>
        {casting === "extra" ? null : (
          <>
            <label class="lre-field">
              <span class="label">The profile it runs on</span>
              <select class="lre-input" value={s.settings.profile ?? ""} disabled={busy} onChange={(e) => props.onWrite({ what: "profile", profile: typed(e) === "" ? null : typed(e) })}>
                <option value="">the chat's</option>
                {s.profiles.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
                {s.settings.profile === null || s.profiles.includes(s.settings.profile) ? null : <option value={s.settings.profile}>{`${s.settings.profile} (no longer a profile)`}</option>}
              </select>
            </label>
            <div class="lre-stack">
              <label class="lre-inline">
                <input type="checkbox" checked={s.settings.line} disabled={busy} onChange={(e) => props.onWrite({ what: "line", line: checked(e) })} /> <span>Trusted to answer as the reply: where the Author judges it serves, its own words go out as the reply</span>
              </label>
              <span class="rpe-meta" data-line-setting>
                <SettingName settingKey="cast.line" />
                {shown.lineOn === null ? " is not read yet." : shown.lineOn ? " is on in this chat, so its trust counts." : " is off in this chat: its trust counts once you switch it on."}
              </span>
            </div>
          </>
        )}
        <div class="lre-stack">
          <label class="lre-field">
            <span class="label">How it is played off-screen</span>
            <select class="lre-input" value={s.settings.offscreen ?? ""} disabled={busy} onChange={(e) => props.onWrite({ what: "offscreen", offscreen: typed(e) === "" ? null : (typed(e) as OffscreenMode) })}>
              <option value="">as its casting</option>
              {OFFSCREEN_MODES.map((m) => (
                <option key={m} value={m}>
                  {OFFSCREEN_WORDS[m]}
                </option>
              ))}
            </select>
          </label>
          <span class="rpe-meta" data-offscreen-dials>
            {"As its casting: "}
            {dials.map((key, i) => (
              <span key={key}>
                {i === 0 ? "" : ", "}
                <SettingName settingKey={key} /> {valueWords(shown.offscreen[key])}
              </span>
            ))}
            {offscreenOff ? ". Off-screen play is switched off for this chat." : "."}
          </span>
        </div>
        {casting === "extra" ? null : (
          <div class="lre-stack" data-group>
            <label class="lre-field">
              <span class="label">{casting === "supporting" ? "Its group: the ensemble that plays it, with the others who share it" : "Its group: those it would share an ensemble with, were it supporting"}</span>
              <input class="lre-input" value={group} spellcheck={false} disabled={busy} onInput={(e) => props.onGroup(typed(e))} />
            </label>
            <div class="lre-inline rpe-wrap">
              <Button size="sm" busy={shown.writing === "group"} disabled={busy || group.trim() === (s.settings.group ?? "")} onClick={() => props.onWrite({ what: "group", group: group.trim() === "" ? null : group.trim() })}>
                {group.trim() === "" && s.settings.group !== null ? "Clear its group" : "Set its group"}
              </Button>
            </div>
          </div>
        )}
        {/* Parking rests a session of the character's own: shown where one plays it (`sessionOf`), or where it is parked already. */}
        {!personal && !s.settings.parked ? null : (
          <label class="lre-inline" data-parked>
            <input type="checkbox" checked={s.settings.parked} disabled={busy} onChange={(e) => props.onWrite({ what: "parked", parked: checked(e) })} /> <span>{personal ? "Parked: its session rests and is not woken, and its sheet stays; unparked, it comes back with its window as it rested" : "Clear the old parking mark by unchecking this box"}</span>
          </label>
        )}
      </div>
    </div>
  );
}

/**
 * The session panel of a character's sheet, read when it opens, after each write and on the chat's live change. `pinned` is whether its
 * casting is pinned by him: the casting route takes a pin away from a write that names no casting, so a pinned one's group or parking goes with its pin.
 */
export function SessionPanel(props: { chat: string; character: string; casting: CastRole; pinned?: boolean }) {
  const app = useApp();
  const { chat, character, casting } = props;
  const pinned = props.pinned ?? false;
  const [shown, setShown] = useState<SessionShown>(NO_SESSION);
  const reader = useRef<SessionReader | null>(null);
  useEffect(() => {
    setShown(NO_SESSION);
    const reading = readSession(app.client, chat, character, { as: casting, pinned }, setShown);
    reader.current = reading;
    const off = onChatChange(app.client, chat, () => reading.refresh());
    return () => {
      off();
      reading.stop();
      reader.current = null;
    };
  }, [chat, character, casting, pinned]);
  const actor = shown.session;
  return <>
    {actor && casting !== "extra" && <Button onClick={() => app.go({ page: "sessions", chat, at: ["actor", actor.key, actor.definition] })}>Open Inner Voice</Button>}
    <SessionView shown={shown} casting={casting} onWrite={(write) => reader.current?.write(write)} onGroup={(group) => reader.current?.typeGroup(group)} />
  </>;
}

// UX §3.5. Keep actions bound to the original write, even where a record
// came from an earlier build or its turn has since left the current path.
export function WriteSource({ write, open }: {
  write: Omit<WriteShown, "wrote">; open?(turn: string): void;
}) {
  const { message, turn, imported, by } = write;
  const label = message !== null ? "Message " + message : turn ? "Source turn" : "Your edit";
  return <span class="rpe-meta">
    {turn && open ? <Button size="sm" variant="ghost" onClick={() => open(turn)}>{label}</Button> : label}
    {imported ? " · Imported" : by && by !== "player" ? " · " + by : ""}
  </span>;
}

function recordFields(fields: EntryCardProps["fields"]) {
  const clean = (value: JsonValue): JsonValue => typeof value === "string" ? value.replace(/\bmem-(\d+)\b/g, "Memory #$1")
    : Array.isArray(value) ? value.map(clean) : value && typeof value === "object" ? recordFields(value) : value;
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, clean(value)]));
}

export function CastEntry(props: EntryCardProps & { open?(turn: string): void }) {
  const { id, title, marks, struck, more, first, fields, writes, open } = props;
  return <li class="rpe-entry lre-stack" data-entry={id} data-struck={struck ? "true" : undefined}>
    <div class="lre-spread rpe-wrap">
      <span class="lre-inline rpe-wrap"><strong class={struck ? "rpe-struck" : ""}>{title}</strong>{marks}
        {struck && <Badge tone="neg">struck</Badge>}</span>
      <Button size="sm" variant="ghost" busy={props.busy} onClick={() => props.onStrike({ id, struck: !struck })}>
        {struck ? "Take back the strike" : "Strike"}
      </Button>
    </div>
    <div class={struck ? "rpe-struck" : undefined}><Fields fields={recordFields(fields)} /></div>
    {more}
    <WriteSource write={first} open={open} />
    {writes.length > 1 && <Disclosure summary={`Revision history (${writes.length})`}>
      {writes.map((w, i) => <div key={i}><WriteSource write={w} open={open} /><Fields fields={recordFields(w.wrote)} /></div>)}
    </Disclosure>}
  </li>;
}

// Only explicit holdings and withdrawals count. Missing pages and unmentioned
// secrets are never evidence that a character does not know something.
export function SecretLens({ knowledge }: { knowledge: KnowledgeItems }) {
  const known = new Map<string, string>();
  const withdrawn = new Map<string, string>();
  for (const row of [...knowledge.items, ...knowledge.carried]) {
    const { secret, text } = row.fields;
    if (typeof secret !== "string") continue;
    const list = "struck" in row && row.struck ? withdrawn : known;
    list.set(secret, typeof text === "string" && text.trim() ? text : secret);
  }
  for (const key of known.keys()) withdrawn.delete(key);
  const partial = knowledge.before + knowledge.after > 0;
  return <div class="lre-stack" data-secrets>
    <strong>Known vs. Unknown Secrets</strong>
    <span>Known · {known.size}</span>
    {[...known].map(([key, text]) => <p key={key}>{text}</p>)}
    <details><summary>Unknown · {partial ? "Incomplete record" : withdrawn.size + " withdrawn"}</summary>
      <p>Only withdrawn knowledge is listed here. Unrecorded secrets cannot be classified.</p>
      {partial ? <p>More knowledge entries are outside this page.</p> :
        [...withdrawn].map(([key, text]) => <p key={key}>{text}</p>)}
    </details>
  </div>;
}

export function MaterialReality({ record }: { record: CharacterReply }) {
  const { chat, turn, game, character } = record;
  const { client } = useApp();
  const at = typeof game?.ref === "string" ? game.ref : character.person ? "entity:" + character.person : undefined;
  const read = useRead(!at ? null : () => client.call("GET /api/v1/chats/:chat/state/systems", { chat },
    { query: { at, turn: turn ?? undefined } }).then(replyOf), [chat, at, turn, record]);
  const systems = read.value?.at === at ? read.value?.systems : undefined;
  return <div class="lre-stack" data-material>
    {read.problem && <p role="alert">{read.problem}</p>}
    {(["orgs", "economy", "gear"] as const).map(kind => {
      const system = systems?.find(s => s.system === kind);
      if (kind === "gear" && !system) return null;
      return <div key={kind} class="lre-stack"><strong>{kind === "orgs" ? "Org Roles" : kind === "economy" ? "Finances" : "Gear"}</strong>
        {!system?.sections.length && <span class="rpe-meta">{read.loading ? "Reading…" : !at ? "No linked person" : read.problem ? "Unavailable" : "None recorded"}</span>}
        {system?.sections.map(section => <div><span class="rpe-caption">{section.title}</span>
          {section.rows.map(row => <p>{row.label} · {row.value}{row.note && " · " + row.note}</p>)}</div>)}
      </div>;
    })}
  </div>;
}
