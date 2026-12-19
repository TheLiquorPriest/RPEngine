// Storage (plan §14, §5.1, §5.5, item 10): what RPE keeps and how much, on disk and in the database: each kind
// with how many, how big, the oldest, how long it is kept (the setting that decides it opens on Settings), a word
// more where its setting does not say it all, and a press that prunes it by that setting; Tidy now, every kind
// by its setting in one plan; when he last pruned, and the tidy by itself's last run with what it took; every
// chat, a page at a time, with its folder by area and its rows of the database; the notes agents lean on, each
// opening on Files; what a chat keeps beyond its turns (its standing sessions, which live as long as it, and its
// scenes' and its own shared windows, each with a press of its own); the backups and copies of the database; and
// pruning, told first exactly what will go and what stays, then taken on his yes. What RPE refuses is shown in its words.

import { wallTime as when, Skeleton } from "../usage/presentation";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { BackupShown, ChatKeepingReply, ChatStorageRow, EarlierStoreKept, StandingKept, StorageKindRow, StoragePruneAsk, TidyRun, WindowKept } from "../../../shared/api";
import { DatabasePanel } from "./database";
import { useApp } from "../../app";
import { Badge, Banner, Button, Disclosure, PageHeader, Row, Section } from "../../../frontend/components";
import type { PageEntry } from "../../page-entry";
import { useUiSetting } from "../../ui-settings";
import { bytesWords, counted } from "../../words";
import { type CompactShown, type MakingBackup, NO_STORAGE, type PruneShown, type StorageControl, storageCalls, storageControl, type StorageShown } from "./model";
import { valueWords } from "../settings/model";
import { type SettingNameInfo, useSettingMap } from "../settings/names";
import { skippedWords } from "../../../shared/backup-words";

export { NO_STORAGE, storageCalls, storageControl } from "./model";
export type { StorageShown } from "./model";

function KeptWords(props: { row: StorageKindRow; setting: SettingNameInfo | undefined; onSetting(key: string): void }) {
  const { kept } = props.row;
  const { setting } = props;
  if (kept.by === "never") return <span>RPE never removes it</span>;
  if (kept.by === "chat") return <span>kept until its chat is deleted or you prune it</span>;
  if (kept.by === "chat-only") return <span>kept as long as its chat: it goes only with what is left of a deleted chat, at your press</span>;
  return (
    <span>
      kept as{" "}
      <Button size="sm" variant="ghost" title={kept.setting} onClick={() => props.onSetting(kept.setting)}>
        {setting === undefined ? "its setting" : setting.name}
      </Button>
      {setting === undefined ? "" : ` says: ${valueWords(setting, kept.value)}`}
    </span>
  );
}

/** What the tidy by itself took of each kind of place, in a page's words. */
const TOOK_WORDS: Readonly<Record<string, string>> = {
  "turn-folder": "turn folders' snapshots",
  session: "closed sessions",
  "standing-session": "standing sessions",
  window: "shared windows",
  "workspace-file": "workspace files",
  "job-session": "jobs' sessions",
  "empty-folder": "empty folders",
  suggestions: "decided suggestions",
  "note-versions": "note versions",
};

/** The tidy's last run by itself, and what it took; that it never ran, where it did not. */
function LastTidy(props: { run: TidyRun | null }) {
  const { run } = props;
  if (run === null) return <p class="rpe-meta" data-last-tidy>The tidy by itself has never run.</p>;
  const took = run.took.map((t) => `${t.places} ${TOOK_WORDS[t.kind] ?? t.kind}`).join(", ");
  return (
    <p class="rpe-meta" data-last-tidy>
      The tidy by itself last ran on {when(run.at)} and {run.took.length === 0 ? "took nothing: nothing was past what its settings keep." : `took ${counted(run.files, "file")}, ${bytesWords(run.bytes)}: ${took}.`}
    </p>
  );
}

function KindsSection(props: { shown: StorageShown; settings: ReadonlyMap<string, SettingNameInfo> | null; onSetting(key: string): void; onPrune(ask: StoragePruneAsk, title: string): void }) {
  const { kinds, kindsProblem } = props.shown;
  return (
    <Section title="What RPE keeps" id="kinds">
      {kindsProblem === null ? null : (
        <Banner tone="neg" icon="alert" title="The kinds could not be read">
          <span>{kindsProblem}</span>
        </Banner>
      )}
      {kinds === null ? (
        kindsProblem === null ? (
          <Skeleton label="Loading retention settings" />
        ) : null
      ) : (
        <div class="lre-stack" data-kinds>
          <div class="lre-inline rpe-wrap">
            <Button size="sm" onClick={() => props.onPrune({ what: "tidy" }, "Every kind, as its setting keeps it")} title="Prunes every kind below as its setting keeps it, in one plan you see first; never a chat with a turn going on.">
              Tidy now
            </Button>
          </div>
          {kinds.kinds.map((row) => (
            <div key={row.kind} class="rpe-entry" data-kind={row.kind}>
              <Row k={row.name} v={`${counted(row.count, "item")} · ${bytesWords(row.bytes)}`} sub={row.oldest === null ? undefined : `the oldest from ${when(row.oldest)}`} />
              <p class="rpe-meta">
                <KeptWords row={row} setting={row.kept.by === "setting" ? props.settings?.get(row.kept.setting) : undefined} onSetting={props.onSetting} />
              </p>
              {row.note === undefined ? null : <p class="rpe-meta">{row.note}</p>}
              {row.prune === undefined ? null : (
                <Button size="sm" variant="ghost" onClick={() => props.onPrune({ what: row.prune as StoragePruneAsk["what"] }, `${row.name} past what is kept`)}>
                  Prune by its setting
                </Button>
              )}
            </div>
          ))}
          <p class="rpe-meta">{kinds.lastPrune === null ? "You have never pruned." : `You last pruned on ${when(kinds.lastPrune)}.`}</p>
          <LastTidy run={kinds.lastTidy} />
        </div>
      )}
    </Section>
  );
}

/** One chat: its folder by area, its rows of the database, and what can be done with it. */
function ChatLine(props: { chat: ChatStorageRow; open: boolean; keeping: boolean; onNotes(chat: string | null): void; onKeeping(chat: string | null): void; onPrune(ask: StoragePruneAsk, title: string): void }) {
  const { chat } = props;
  const deleted = chat.deleted != null;
  return (
    <li class="lre-stack rpe-entry" data-chat={chat.chat}>
      <Row k={chat.folder} v={bytesWords(chat.bytes)} sub={chat.rows === undefined ? undefined : `${bytesWords(chat.rows)} of the database`} />
      <p class="rpe-meta">
        Notes {bytesWords(chat.areas.notes)} · workspace {bytesWords(chat.areas.workspace)} · turns {bytesWords(chat.areas.turns)} · sessions {bytesWords(chat.areas.sessions)} · standing sessions {bytesWords(chat.areas.standing)} · shared windows {bytesWords(chat.areas.windows)} · files {bytesWords(chat.areas.files)}
        {chat.measured == null ? " · not measured yet; its sizes come at the next read" : ""}
      </p>
      {deleted ? <Badge tone="warn">Lumiverse deleted this chat</Badge> : null}
      <div class="lre-inline rpe-wrap">
        <Button size="sm" variant="ghost" current={props.open} onClick={() => props.onNotes(props.open ? null : chat.chat)}>
          Its notes
        </Button>
        <Button size="sm" variant="ghost" current={props.keeping} onClick={() => props.onKeeping(props.keeping ? null : chat.chat)}>
          Its standing sessions and windows
        </Button>
        {deleted ? (
          <Button size="sm" variant="danger" onClick={() => props.onPrune({ what: "chat", chat: chat.chat }, `What is left of the deleted chat ${chat.folder}`)}>
            Prune what is left of it
          </Button>
        ) : (
          <>
            <Button size="sm" onClick={() => props.onPrune({ what: "turns", chat: chat.chat }, `Old turn folders of ${chat.folder}`)}>
              Prune old turn folders
            </Button>
            <Button size="sm" variant="ghost" onClick={() => props.onPrune({ what: "closed-sessions", chat: chat.chat }, `Closed sessions of ${chat.folder} past the number kept`)}>
              Prune closed sessions past what is kept
            </Button>
            <Button size="sm" variant="ghost" onClick={() => props.onPrune({ what: "versions", chat: chat.chat }, `Note versions of ${chat.folder} past how far back they are kept`)}>
              Prune note versions past what is kept
            </Button>
            <Button size="sm" variant="ghost" onClick={() => props.onPrune({ what: "suggestions", chat: chat.chat }, `Decided suggestions of ${chat.folder} past the number kept`)}>
              Prune decided suggestions past what is kept
            </Button>
          </>
        )}
      </div>
    </li>
  );
}

/** What a standing session's state is, in words. */
const STATE_WORDS: Readonly<Record<NonNullable<StandingKept["state"]>, string>> = { idle: "idle", working: "at work", waiting: "waiting on another", listening: "listening", paused: "held" };

/** A standing session: its key, its size, its newest stretch, and what waits for it. */
function StandingLine(props: { session: StandingKept }) {
  const s = props.session;
  const last = s.last === null ? "it has not worked a stretch on the chat's line yet" : `last worked ${when(s.last.ended ?? s.last.began)} (${s.last.status})`;
  const w = s.waiting;
  const waits = w === null ? [] : [...(w.words > 0 ? [`${counted(w.words, "message")} said to it ${w.words === 1 ? "waits" : "wait"} to wake it`] : []), ...(w.payloads > 0 ? [`${counted(w.payloads, "thing")} ${w.payloads === 1 ? "waits" : "wait"} for its next stretch`] : [])];
  const waiting = w === null ? null : waits.length === 0 ? "nothing waits for it" : waits.join("; ");
  return (
    <li class="rpe-entry" data-standing={s.session}>
      <Row k={s.key ?? s.session} v={bytesWords(s.bytes)} sub={`${s.database > 0 ? `${bytesWords(s.database)} of it its database` : "stored in the chat's database"} · ${counted(s.stretches ?? 0, "stretch", "stretches")}`} />
      <p class="rpe-meta">
        {last}
        {waiting === null ? "" : ` · ${waiting}`}
      </p>
      <div class="lre-inline rpe-wrap">
        {s.state === null ? <Badge tone="warn">RPH lists no session of this folder</Badge> : <Badge tone={s.state === "idle" ? undefined : "pos"}>{STATE_WORDS[s.state]}</Badge>}
      </div>
    </li>
  );
}

/** A scene's or the chat's own window: its name and life, its size, and its press. */
function WindowLine(props: { window: WindowKept; folder: string; onPrune(ask: StoragePruneAsk, title: string): void; chat: string }) {
  const w = props.window;
  const life = w.life === "chat" ? "the chat's own window" : `a scene's window, kept in session ${w.session ?? ""}${w.closed === true ? ", which is closed" : ""}`;
  return (
    <li class="rpe-entry" data-window={w.path}>
      <Row k={w.name} v={bytesWords(w.bytes)} sub={`${life} · ${counted(w.files, "file")}${w.written === null ? "" : ` · last written ${when(w.written)}`}`} />
      {w.inside.length === 0 ? null : <p class="rpe-meta">Inside it: {w.inside.join(", ")}. They go with it.</p>}
      <div class="lre-inline rpe-wrap">
        <Button size="sm" variant="danger" onClick={() => props.onPrune({ what: "window", chat: props.chat, name: w.path }, `The window ${w.name} of ${props.folder}`)}>
          Remove this window
        </Button>
      </div>
    </li>
  );
}

/** An earlier per-session database (`sessions/<id>/rph.sqlite`): what became of carrying it into the chat's database. */
function EarlierStoreLine(props: { store: EarlierStoreKept }) {
  const { store } = props;
  const { state } = store;
  const inside = [...(store.sessions.length > 0 ? [`sessions: ${store.sessions.join(", ")}`] : []), ...(store.keys.length > 0 ? [`standing: ${store.keys.join(", ")}`] : [])].join(" · ");
  let badge: ReturnType<typeof Badge>;
  let detail: string;
  if ("carried" in state) {
    badge = <Badge tone={state.inPart ? "warn" : "pos"}>{state.inPart ? "Carried in part" : "Carried"}</Badge>;
    const extras = [
      `carried ${when(state.carried)}`,
      ...(state.namedChat ? [`named chat ${state.namedChat}`] : []),
      ...(state.inPart ? [state.inPart.cause ? `${state.inPart.code}: ${state.inPart.cause}` : state.inPart.code] : []),
    ];
    detail = extras.join(" · ");
  } else if ("uncarried" in state) {
    badge = <Badge tone="warn">Uncarried</Badge>;
    detail = state.uncarried.cause ? `${state.uncarried.code}: ${state.uncarried.cause}` : state.uncarried.code;
  } else if ("forgotten" in state) {
    badge = <Badge>Forgotten</Badge>;
    detail = `forgotten ${when(state.forgotten)}`;
  } else {
    badge = <Badge>Duplicate</Badge>;
    detail = `duplicate of ${state.duplicate.of} · written ${when(state.duplicate.written)}`;
  }
  return (
    <li class="rpe-entry" data-earlier-store={store.session}>
      <Row k={store.session} v={bytesWords(store.bytes)} sub={inside === "" ? store.path : `${store.path} · ${inside}`} />
      <p class="rpe-meta">{detail}</p>
      <div class="lre-inline rpe-wrap">{badge}</div>
    </li>
  );
}

/** Compacting a chat's database (`VACUUM`) result or error banner. */
function CompactStatus(props: { compacting: CompactShown | null }) {
  const { compacting } = props;
  if (compacting === null) return null;
  if (compacting.problem !== null) return <p class="rpe-meta" data-compact-problem>{compacting.problem}</p>;
  const res = compacting.result;
  if (res === null) return compacting.busy ? <p class="rpe-meta">Compacting chat database…</p> : null;
  if ("bytes" in res) {
    const freed = Math.max(0, res.bytes.before - res.bytes.after);
    return (
      <p class="rpe-meta" data-compact-done>
        Compacted: {bytesWords(res.bytes.before)} to {bytesWords(res.bytes.after)} ({freed === 0 ? "already compact" : `freed ${bytesWords(freed)}`}).
      </p>
    );
  }
  if (res.refused === "working") {
    const who = [...res.sessions, ...res.jobs].join(", ");
    return <p class="rpe-meta" data-compact-refused>Could not compact while work is under way{who === "" ? "" : ` (${who})`}.</p>;
  }
  return <p class="rpe-meta" data-compact-refused>This chat has no database yet.</p>;
}

/** What a chat keeps beyond its turns: its database, earlier per-session stores, standing sessions, and windows. */
function KeepingSection(props: { chat: string; folder: string; keeping: ChatKeepingReply | null; problem: string | null; compacting: CompactShown | null; onPrune(ask: StoragePruneAsk, title: string): void; onCompact?(chat: string): void }) {
  const { keeping } = props;
  const carriedEarlier = keeping?.earlierStores.filter((e) => !("uncarried" in e.state)) ?? [];
  return (
    <Section title={`What ${props.folder} keeps beyond its turns`} id="keeping">
      {props.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="What it keeps could not be read">
          <span>{props.problem}</span>
        </Banner>
      )}
      {keeping === null ? (
        props.problem === null ? (
          <Skeleton label="Loading chat storage" />
        ) : null
      ) : (
        <div class="lre-stack" data-keeping={props.chat}>
          <h3 class="lre-section-title">Chat database</h3>
          {keeping.database === null ? (
            <p class="lre-muted rpe-line">This chat has no database file yet.</p>
          ) : (
            <div class="lre-stack" data-chat-db>
              <Row
                k={keeping.database.path}
                v={bytesWords(keeping.database.bytes)}
                sub={keeping.database.wal > 0 ? `includes ${bytesWords(keeping.database.wal)} write-ahead log` : undefined}
              />
              {props.onCompact === undefined ? null : (
                <div class="lre-inline">
                  <Button size="sm" variant="ghost" busy={props.compacting?.busy === true && props.compacting.chat === props.chat} onClick={() => props.onCompact?.(props.chat)}>
                    Compact database
                  </Button>
                </div>
              )}
              <CompactStatus compacting={props.compacting?.chat === props.chat ? props.compacting : null} />
            </div>
          )}
          <h3 class="lre-section-title">Earlier per-session databases</h3>
          {keeping.earlierStores.length === 0 ? (
            <p class="lre-muted rpe-line">This chat keeps no earlier per-session databases.</p>
          ) : (
            <>
              <ul class="rpe-plain lre-stack">
                {keeping.earlierStores.map((e) => (
                  <EarlierStoreLine key={e.session} store={e} />
                ))}
              </ul>
              {carriedEarlier.length === 0 ? null : (
                <div class="lre-inline">
                  <Button size="sm" variant="danger" onClick={() => props.onPrune({ what: "earlier-stores", chat: props.chat }, `Carried earlier databases of ${props.folder}`)}>
                    Prune carried earlier databases
                  </Button>
                </div>
              )}
            </>
          )}
          <h3 class="lre-section-title">Standing sessions</h3>
          <p class="rpe-meta" data-standing-note>
            A standing session lives as long as its chat. Its record, the words waiting for it and the windows it kept live in the chat's database. No prune and no setting takes it, and it cannot be removed on its own yet: it goes only when you prune what is left of the chat once Lumiverse has deleted it.
          </p>
          {keeping.standing.length === 0 ? <p class="lre-muted rpe-line">This chat has no standing session.</p> : null}
          <ul class="rpe-plain lre-stack">
            {keeping.standing.map((s) => (
              <StandingLine key={s.session} session={s} />
            ))}
          </ul>
          <h3 class="lre-section-title">Shared windows</h3>
          <p class="rpe-meta">
            A scene's window stays when its session's files are pruned, and the chat's own stays with the chat. Each goes only when you remove it here, and once removed it cannot come back.
          </p>
          {keeping.windows.length === 0 ? <p class="lre-muted rpe-line">This chat keeps no scene's window and no window of its own.</p> : null}
          <ul class="rpe-plain lre-stack">
            {keeping.windows.map((w) => (
              <WindowLine key={w.path} window={w} chat={props.chat} folder={props.folder} onPrune={props.onPrune} />
            ))}
          </ul>
          <p class="rpe-meta" data-turn-windows>
            {keeping.turnWindows.count === 0 ? "Its turns keep no window." : `Its turns keep ${counted(keeping.turnWindows.count, "window")}, ${bytesWords(keeping.turnWindows.bytes)}: each goes with its turn's folder, and an old turn folder keeps it when pruned.`}
          </p>
        </div>
      )}
    </Section>
  );
}

/** What each kind of place a prune takes from is counted in, and the words that name a place that is no file (the plan's own path of one reads as a chat's id). */
const ITEM_WORDS: Readonly<Record<string, { unit: string; label: string | null }>> = {
  suggestions: { unit: "decided suggestion", label: "Decided suggestions past the number kept" },
  "note-versions": { unit: "note version", label: "Note versions past how far back they are kept" },
  "earlier-store": { unit: "earlier database", label: null },
  "chat-rows": { unit: "database row", label: null },
  "derived-rows": { unit: "database row", label: null },
  "empty-folder": { unit: "empty folder", label: null },
};

/** What a prune says when it finds nothing to take, by what it was asked to prune. */
const EMPTY: Readonly<Record<StoragePruneAsk["what"], string>> = {
  turns: "Nothing would go: nothing is old enough, or every turn and open session is still in use.",
  sessions: "Nothing would go: every session of the chat is open or in use.",
  "earlier-stores": "Nothing would go: no carried earlier database stays on disk (uncarried stores are always kept untouched).",
  chat: "Nothing would go: nothing of the deleted chat is left.",
  window: "Nothing would go: the window holds no file.",
  backup: "Nothing would go.",
  suggestions: "Nothing would go: no decided suggestion is past the number kept.",
  versions: "Nothing would go: no note version is past how far back they are kept.",
  rows: "Nothing would go: the deleted chat holds no rows.",
  derived: "Nothing would go: the chat holds no snapshots, vectors or caches.",
  "closed-sessions": "Nothing would go: Closed sessions kept keeps them all, or no closed session is past the number kept.",
  workspace: "Nothing would go: the workspace is kept for good, or no file in it is that old.",
  "job-sessions": "Nothing would go: jobs' sessions are kept for good, or none ended that long ago.",
  "empty-folders": "Nothing would go: no folder RPE drew is empty, or tidying them is off.",
  tidy: "Nothing would go: every kind is within what its setting keeps.",
};

/** The unit a plan counts in: that of its places where they agree, else items. */
function unitOf(items: readonly { kind: string }[]): string {
  const units = new Set(items.map((item) => ITEM_WORDS[item.kind]?.unit ?? "file"));
  return units.size === 1 ? [...units][0] ?? "item" : "item";
}

/** How much a plan takes: its files, or, where it holds only empty folders, those folders. */
function amountOf(plan: { files: number; items: readonly { kind: string }[] }): string {
  return plan.files === 0 ? counted(plan.items.length, unitOf(plan.items)) : counted(plan.files, unitOf(plan.items.filter((i) => i.kind !== "empty-folder")));
}

/** How many closed sessions Closed sessions kept keeps, where the plan goes by it; those spared whatever it says are said to stay too. */
function SessionsKept(props: { kept: number | null }) {
  if (props.kept === null) return null;
  return (
    <span data-prune-kept>
      {props.kept === 0
        ? "Closed sessions kept keeps no closed session; any session open, at work, or holding the newest scene stays all the same."
        : `Closed sessions kept keeps ${counted(props.kept, "closed session")}, which ${props.kept === 1 ? "stays" : "stay"}, as does any session open, at work, or holding the newest scene.`}
    </span>
  );
}

/** What a place of a plan is, said before its path where its path does not say it. */
const ITEM_WHAT: Readonly<Record<string, string>> = { session: "A session's files", "earlier-store": "An earlier session's database", "standing-session": "A standing session, its record whole", window: "A shared window", chat: "The rest of the chat's folder" };

/** What the prune asked for leaves, or takes for good, said plainly beside what it would take. */
function PruneWords(props: { what: StoragePruneAsk["what"]; items: readonly { kind: string }[] }) {
  if (props.what === "window") return <strong data-prune-final>A window removed cannot come back: its parts with every version, and all that was said in it, go for good, on every swipe and branch of the chat.</strong>;
  if (props.what === "chat" && props.items.some((i) => i.kind === "standing-session" || i.kind === "window"))
    return <strong data-prune-final>Its standing sessions and windows go with it, each named below: a standing session's record, the words waiting for it and the windows it kept. None of it can come back.</strong>;
  if (props.what === "sessions" || props.what === "closed-sessions" || props.what === "tidy") return <span data-prune-stays>Standing sessions and the shared windows of scenes stay: no prune of sessions takes them.</span>;
  return null;
}

function PruneQuestion(props: { prune: PruneShown; onConfirm(): void; onDismiss(): void }) {
  const { prune } = props;
  const plan = prune.done ?? prune.plan;
  return (
    <Banner tone={prune.done === null ? "warn" : "info"} icon={prune.done === null ? "alert" : "check"} title={prune.done === null ? `Prune: ${prune.title}` : "Pruned"}>
      <div class="lre-stack" data-prune>
        {prune.problem === null ? null : <span data-prune-problem>{prune.problem}</span>}
        {plan === null ? null : <SessionsKept kept={plan.sessionsKept} />}
        {plan?.spared && plan.spared.length > 0 ? (
          <p class="rpe-meta" data-prune-spared>
            Spared: {plan.spared.map((s) => `${s.session} (${s.why === "working" ? `work under way${s.sessions.length > 0 ? `: ${s.sessions.join(", ")}` : ""}` : s.why})`).join("; ")}.
          </p>
        ) : null}
        {plan === null || prune.done !== null ? null : <PruneWords what={prune.ask.what} items={plan.items} />}
        {plan === null ? (
          prune.busy ? (
            <span>Asking RPE what it would take…</span>
          ) : null
        ) : plan.files === 0 && plan.items.length === 0 ? (
          <span>{prune.done === null ? EMPTY[prune.ask.what] : "It took nothing."}</span>
        ) : (
          <>
            <span>
              {prune.done === null ? "This would take" : "It took"} {amountOf(plan)}, {bytesWords(plan.bytes)}:
            </span>
            <ul class="rpe-reports">
              {plan.items.map((item) => (
                <li key={`${item.kind}-${item.path}`}>
                  {ITEM_WHAT[item.kind] === undefined ? "" : `${ITEM_WHAT[item.kind]}: `}
                  {ITEM_WORDS[item.kind]?.label ?? item.path} · {item.kind === "empty-folder" ? "empty" : counted(item.files, ITEM_WORDS[item.kind]?.unit ?? "file")} · {bytesWords(item.bytes)}
                </li>
              ))}
            </ul>
          </>
        )}
        <div class="lre-inline">
          {prune.done === null && plan !== null && (plan.files > 0 || plan.items.length > 0) ? (
            <Button variant="danger" busy={prune.busy} onClick={props.onConfirm}>
              Yes, prune exactly that
            </Button>
          ) : null}
          <Button variant="ghost" onClick={props.onDismiss}>
            {prune.done === null ? "No" : "Close"}
          </Button>
        </div>
      </div>
    </Banner>
  );
}

/** What a backup made now would hold, said before it is made, and what it made once it is; what it does not hold, first. */
function BackupQuestion(props: { making: MakingBackup; onMake(): void; onDismiss(): void }) {
  const { making } = props;
  const { plan, made } = making;
  const left = skippedWords((made ?? plan)?.skipped ?? []);
  const held = ((made ?? plan)?.skipped ?? []).some((s) => s.cause === "held");
  return (
    <Banner tone={held ? "warn" : "info"} icon={held ? "alert" : made === null ? "info" : "check"} title={made === null ? "Make a backup now" : "Backup made"}>
      <div class="lre-stack" data-making-backup>
        {making.problem === null ? null : <span data-backup-problem>{making.problem}</span>}
        {left.map((line) => (
          <strong key={line} data-backup-left-out>
            {line}
          </strong>
        ))}
        {made !== null ? (
          <span>
            Made {made.name} in the backups folder: {bytesWords(made.bytes)}, the database and {counted(made.files, "file")} of the tree.
          </span>
        ) : plan === null ? (
          making.busy ? (
            <span>Asking RPE what it would make…</span>
          ) : null
        ) : (
          <span>
            This would make one archive, {plan.name}, in the backups folder: the database and {counted(plan.files, "file")} of the tree, {bytesWords(plan.bytes)}.
          </span>
        )}
        <div class="lre-inline">
          {made === null && plan !== null ? (
            <Button busy={making.busy} onClick={props.onMake}>
              Yes, make it
            </Button>
          ) : null}
          <Button variant="ghost" onClick={props.onDismiss}>
            {made === null ? "No" : "Close"}
          </Button>
        </div>
      </div>
    </Banner>
  );
}

function BackupsSection(props: { backups: readonly BackupShown[]; onPrune(ask: StoragePruneAsk, title: string): void; onAskBackup(): void }) {
  return (
    <Section title="Backups and copies of the database" id="backups">
      <div class="lre-inline rpe-wrap">
        <Button onClick={props.onAskBackup}>Make a backup now</Button>
      </div>
      {props.backups.length === 0 ? <p class="lre-muted rpe-line">The backups folder holds none yet.</p> : null}
      <ul class="rpe-plain lre-stack">
        {props.backups.map((b) => (
          <li key={b.name} class="rpe-entry" data-backup={b.name}>
            <Row k={b.name} v={bytesWords(b.bytes)} sub={`${b.kind === "copy" ? "a copy taken before a migration" : b.kind === "archive" ? "an archive rpe backup made" : "the migration's backup"} · ${when(b.at)}`} />
            <Button size="sm" variant="ghost" onClick={() => props.onPrune({ what: "backup", name: b.name }, `The backup ${b.name}`)}>
              Prune it
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export interface StorageViewProps {
  database?: ComponentChildren;
  shown: StorageShown;
  /** The settings by key, as the Settings page declares them: the kinds that a setting decides name it and say its value as it reads now. Null until read. */
  settings?: ReadonlyMap<string, SettingNameInfo> | null;
  onSetting(key: string): void;
  onMore(): void;
  onNotes(chat: string | null): void;
  /** Shows what a chat keeps beyond its turns (null: none). */
  onKeeping(chat: string | null): void;
  onCompact?(chat: string): void;
  onOpenFile(chat: string, path: string): void;
  onPrune(ask: StoragePruneAsk, title: string): void;
  onConfirm(): void;
  onDismiss(): void;
  onAskBackup(): void;
  onMakeBackup(): void;
  onDismissBackup(): void;
}

export function StorageView(props: StorageViewProps) {
  const { shown } = props;
  const totals = shown.chats;
  return (
    <div class="lre-stack rpe-page" data-page="storage">
      <PageHeader title="Storage" subtitle="What RPE keeps, how much, and for how long." />
      {props.database}
      {shown.prune === null ? null : <PruneQuestion prune={shown.prune} onConfirm={props.onConfirm} onDismiss={props.onDismiss} />}
      {shown.making === null ? null : <BackupQuestion making={shown.making} onMake={props.onMakeBackup} onDismiss={props.onDismissBackup} />}
      <KindsSection shown={shown} settings={props.settings ?? null} onSetting={props.onSetting} onPrune={props.onPrune} />
      <Section title="Everything" id="totals">
        {totals === null ? (
          <Skeleton label="Loading storage totals" />
        ) : (
          <div>
            <Row k="Your own level" v={bytesWords(totals.global)} sub={`${bytesWords(totals.globalNotes)} of it notes every chat's agents read`} />
            <Row k="The shipped level" v={bytesWords(totals.shipped)} />
            <Row k="The database" v={bytesWords(totals.database)} sub={totals.rest === undefined ? undefined : `${bytesWords(totals.rest)} of it is no chat's`} />
          </div>
        )}
      </Section>
      <Section title="Chat by chat" id="chats">
        {shown.problem === null ? null : (
          <Banner tone="neg" icon="alert" title="The chats could not be read">
            <span>{shown.problem}</span>
          </Banner>
        )}
        {totals === null ? null : totals.chats.length === 0 ? (
          <p class="lre-muted rpe-line">RPE keeps no chat's files.</p>
        ) : (
          <ul class="rpe-plain lre-stack" data-chats>
            {totals.chats.map((chat) => (
              <ChatLine key={chat.chat} chat={chat} open={shown.chat === chat.chat} keeping={shown.kept === chat.chat} onNotes={props.onNotes} onKeeping={props.onKeeping} onPrune={props.onPrune} />
            ))}
          </ul>
        )}
        {shown.more ? (
          <Button busy={shown.loading} onClick={props.onMore}>
            More chats
          </Button>
        ) : null}
      </Section>
      {shown.kept === null ? null : <KeepingSection chat={shown.kept} folder={totals?.chats.find((c) => c.chat === shown.kept)?.folder ?? shown.kept} keeping={shown.keeping} problem={shown.keepingProblem} compacting={shown.compacting} onPrune={props.onPrune} onCompact={props.onCompact} />}
      {shown.chat === null ? null : (
        <Section title="The notes agents lean on" id="notes">
          {shown.notesProblem === null ? null : (
            <Banner tone="neg" icon="alert" title="The notes could not be read">
              <span>{shown.notesProblem}</span>
            </Banner>
          )}
          {shown.notes === null ? (
            shown.notesProblem === null ? (
              <Skeleton label="Loading notes" />
            ) : null
          ) : (
            <div class="lre-stack" data-notes>
              {([["The largest", shown.notes.largest], ["The most rewritten", shown.notes.rewritten]] as const).map(([title, list]) => (
                <Disclosure key={title} defaultOpen summary={title}>
                  <ul class="rpe-plain lre-stack">
                    {list.length === 0 ? <li class="lre-muted rpe-line">None.</li> : null}
                    {list.map((note) => (
                      <li key={note.path} data-note={note.path}>
                        <Button size="sm" variant="ghost" onClick={() => props.onOpenFile(shown.chat as string, note.path)}>
                          {note.path}
                        </Button>
                        <span class="rpe-meta">
                          {" "}
                          {bytesWords(note.bytes)} · written {counted(note.writes, "time")}
                        </span>
                      </li>
                    ))}
                  </ul>
                </Disclosure>
              ))}
            </div>
          )}
        </Section>
      )}
      <BackupsSection backups={shown.backups?.items ?? []} onPrune={props.onPrune} onAskBackup={props.onAskBackup} />
    </div>
  );
}

export function StoragePage(props: { backup?: boolean }) {
  const app = useApp();
  const [shown, setShown] = useState<StorageShown>(NO_STORAGE);
  const settings = useSettingMap(shown.kinds?.kinds.flatMap(({ kept }) => kept.by === "setting" ? [kept.setting] : []).join(",") ?? "");
  const [control, setControl] = useState<StorageControl | null>(null);
  const perPage = useUiSetting("chatsAtATime");
  const limit = useRef(perPage);
  limit.current = perPage;
  useEffect(() => {
    const made = storageControl(storageCalls(app.client), () => limit.current, setShown);
    setControl(made);
    return () => made.stop();
  }, []);
  useEffect(() => {
    if (props.backup) control?.askBackup();
  }, [control, props.backup]);
  return (
    <StorageView
      database={<DatabasePanel inventory={{ bytes: shown.chats?.database, failed: shown.problem !== null }} onBackup={() => control?.askBackup()} />}
      shown={shown}
      settings={settings}
      onSetting={(key) => app.go({ page: "settings", chat: app.route.get().chat ?? null, at: [key] })}
      onMore={() => control?.more()}
      onKeeping={(chat) => control?.keeping(chat)}
      onCompact={(chat) => control?.compact(chat)}
      onNotes={(chat) => control?.notes(chat)}
      onOpenFile={(chat, path) => app.go({ page: "files", chat, at: [path] })}
      onPrune={(ask, title) => control?.ask(ask, title)}
      onConfirm={() => control?.confirm()}
      onDismiss={() => control?.dismiss()}
      onAskBackup={() => control?.askBackup()}
      onMakeBackup={() => control?.makeBackup()}
      onDismissBackup={() => control?.dismissBackup()}
    />
  );
}

export const entry: PageEntry = { id: "storage", title: "Storage", icon: "box", shells: ["web", "drawer"], needsChat: false, withChat: true, often: false, order: 120, render: route => <StoragePage backup={route.at?.[0] === "backup"} /> };
