// One setting on the page (plan §14, §2.1 point 5): its name and what it does; the control that fits it, written at the level the
// page writes (every chat or this chat) or, where it is read from one level alone, at that one, which the row says; the advice its
// value passes; a mark when it differs from what was shipped, and where it is set; what was shipped and the way back to it; and,
// for one every level of which applies, each level's own part.

import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { Badge, Banner, Button } from "../../../frontend/components";
import type { LayerLevel, LoreBooks, SettingView, UnreadSetting } from "../../../shared/api";
import type { JsonValue } from "../../../shared/json";
import { Icon } from "../../icons";
import type { ModelPickerClient, ModelPurpose } from "../../model-picker";
import { SettingControl } from "./controls";
import { adviceFor, type ChangeLevel, isChanged, LEVEL_ORDER, levelFor, SET_AT_WORDS, shippedValue, startingValue, valueWords, wayBack } from "./model";

type RelatedPage = "connections" | "agents" | "files" | "storage";

export function linkedProse(text: string, chat: string | null, go: (page: RelatedPage) => void) {
  return text.split(/\b(Connections|Agents|Files|Storage)\b/g).map((part, index) => {
    if (index % 2 === 0) return part;
    const page = part.toLowerCase() as RelatedPage;
    const href = page === "connections" || chat === null ? `#/${page}` : `#/chats/${encodeURIComponent(chat)}/${page}`;
    return (
      <a key={index} href={href} style={{ color: "var(--lre-accent-text)", textDecoration: "underline" }} onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        go(page);
      }}>{part}</a>
    );
  });
}

export interface RowActions {
  prose?: (text: string) => ReturnType<typeof linkedProse>;
  /** Writes `key` at `level`: a value, or `~` with `none`. */
  onWrite(key: string, level: LayerLevel, value: JsonValue, none: boolean): void;
  /** Takes the key away at `level`, so what a farther level sets, or the default, holds. */
  onTakeAway(key: string, level: LayerLevel): void;
  /** Carries an unread per-agent config key (or all) into the agents' own files. */
  onCarry?(level?: LayerLevel, key?: string): void;
}

export interface SettingRowProps extends RowActions {
  setting: SettingView;
  /** Where the page writes a change. */
  level: ChangeLevel;
  /** The key a write is out for; null when none is. */
  busy: string | null;
  /** RPE's refusal of the last write of this setting, in its words. */
  refusal: string | null;
  /** The choices for a setting that names a connection or a definition. */
  choices: readonly string[] | null;
  books: LoreBooks | null;
  /** Optional RPE client for loading models in model-name settings. */
  client?: ModelPickerClient;
  /** Model-picker context (connection + purpose) when this setting names a model. */
  modelContext?: { connection: string | null; of: ModelPurpose } | null;
  /** What the row is called in place of the setting's name (a cell of a table names its row and column). */
  title?: string;
  /** The address names it: it is marked. */
  opened?: boolean;
  /** What holds where nothing of his sets it, said in place of the default where the page knows it better: a definition's own effort or limit. */
  shipped?: string;
  /** A line under the name, for what the page knows of the setting beside it (a limit's use so far). */
  aside?: ComponentChildren;
  /** Any unread config-file entries matching this setting's key (set where no longer read). */
  unread?: readonly UnreadSetting[];
}

export function SettingRow(props: SettingRowProps) {
  const { setting: s } = props;
  const [draft, setDraft] = useState<JsonValue | undefined>(undefined);
  const busy = props.busy === s.key;
  const level = levelFor(s, props.level);
  const start = startingValue(s, level);
  const back = wayBack(s, level);
  const changed = isChanged(s);
  const advice = adviceFor(s.advice, draft === undefined ? s.value : draft);
  const onlyHere = props.level !== "global" && level !== props.level;
  // A nearer level's own value stands over a change made at a farther one: the row says so beside the control.
  const nearer = !s.joined && s.from !== null && LEVEL_ORDER.indexOf(s.from) > LEVEL_ORDER.indexOf(level) ? s.from : null;
  return (
    <li class={props.opened === true ? "rpe-set-row rpe-opened" : "rpe-set-row"} data-setting={s.key} data-changed={changed ? "" : undefined}>
      <div class="rpe-set-head">
        <span class="rpe-set-name">{props.title ?? s.name}</span>
        {changed ? <Badge tone="accent">Changed</Badge> : null}
        {s.from !== null && s.from !== "shipped" ? <Badge>{`Set ${SET_AT_WORDS[s.from]}`}</Badge> : null}
      </div>
      {props.aside === undefined ? null : <p class="rpe-line" data-aside>{props.aside}</p>}
      <p class="rpe-set-about">{props.prose?.(s.about) ?? s.about}</p>
      {/* A cell of a table keeps its control's state per setting: a change of cell starts afresh. */}
      <div class="rpe-set-control" key={`${s.key}:${level}:${JSON.stringify(start)}`}>
        <SettingControl setting={s} start={start} busy={busy} onWrite={(value) => props.onWrite(s.key, level, value, false)} onNone={() => props.onWrite(s.key, level, null, true)} onDraft={setDraft} choices={props.choices} books={props.books} client={props.client} modelContext={props.modelContext} />
      </div>
      {nearer === null ? null : <p class="rpe-meta">{`It is set ${SET_AT_WORDS[nearer]}, which stands over a change ${SET_AT_WORDS[level]}.`}</p>}
      {advice.map((line) => (
        <p key={line} class="rpe-set-advice" role="note">
          <Icon name="alert" size={14} /> {line}
        </p>
      ))}
      {s.joined ? (
        <ul class="rpe-plain rpe-set-levels">
          {s.set.map((at) => (
            <li key={at.level} data-level={at.level}>
              <span class="rpe-meta">{`Set ${SET_AT_WORDS[at.level]}:`}</span> {valueWords(s, at.value)}
            </li>
          ))}
        </ul>
      ) : null}
      {s.passed === null ? null : (
        <p class="rpe-set-advice" role="note">
          <Icon name="alert" size={14} /> A file sets {JSON.stringify(s.passed.value)}, which is not taken, so {s.joined ? "it is passed over" : "the default holds"}: {s.passed.why}
        </p>
      )}
      {(props.unread ?? []).map((u) => (
        <p key={`${u.level}:${u.key}`} class="rpe-set-advice" role="note" data-unread-key={u.key}>
          <Icon name="alert" size={14} /> Set here, where it is no longer read. {u.message}{" "}
          {u.carriable && props.onCarry !== undefined ? (
            <Button size="sm" variant="ghost" busy={props.busy === u.key} onClick={() => props.onCarry?.(u.level, u.key)}>
              Carry it
            </Button>
          ) : null}
        </p>
      ))}
      <div class="rpe-set-foot">
        <span class="rpe-meta">{props.shipped ?? `${s.joined ? "Shipped" : "Default"}: ${valueWords(s, shippedValue(s), false)}`}</span>
        {back === null ? null : (
          <Button size="sm" variant="ghost" icon="undo" busy={busy} onClick={() => props.onTakeAway(s.key, back.level)}>
            {s.joined ? `Clear what is set ${SET_AT_WORDS[back.level]}` : back.to === "farther" ? "Use every chat's value" : s.setFor?.kind === "definition" ? "Back to its definition's" : "Back to the default"}
          </Button>
        )}
        <span class="rpe-meta rpe-set-meta">
          {onlyHere ? "Set for every chat only · " : ""}
          {s.effectWords.charAt(0).toUpperCase() + s.effectWords.slice(1)} · <code>{s.key}</code>
        </span>
      </div>
      {props.refusal === null ? null : (
        <Banner tone="neg" icon="alert" title="RPE did not make that change">
          <span>{props.refusal}</span>
        </Banner>
      )}
    </li>
  );
}
