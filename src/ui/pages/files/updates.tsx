// What an update left waiting for the user's own files, on the Files page (D58): the list of his copies that stand behind the shipped
// files of their names, each with where it is, what the update changed (folded, opened on a press) and what can be done with it, in
// plain words: the update's changes brought into his copy, the shipped file taken in its place, or his kept as it is. A shipped file
// an update brought new under the name of a file he made before is offered too, to compare, take or keep. An update never changes a
// file of his by itself; every press here is his own. After a press the row says what was done and offers the way back; what he
// settled since the last update is listed from what RPE keeps, a file gone since left out, and the copies he chose to keep stay listed
// below, where the update can still be taken. The same choices stand beside a file of his that is open (`UpdateNote`). A copy of a
// shipped file that moved to a new name is offered carried there (the merge written at the new name at its own level, his config's
// names carried, the copy taken away and kept as an earlier version), kept where it is, or taken away; where a file of his stands at
// the new name already, carrying is not offered and the row says why. A copy of a file whose parts went to other files says where.

import { useState } from "preact/hooks";
import type { FileUpdate, MovedSettings, MoveProblem, SettledFile, WholeFileSplitPreview } from "../../../shared/api";
import { Badge, Banner, Button, Disclosure, Empty } from "../../../frontend/components";
import { inViewOf, updateKey } from "../../updates";
import { counted } from "../../words";
import { wallTime as when } from "../usage/presentation";
import { appliesCleanly, type UpdateDone, type UpdatePress, type UpdatesShown, type WriteLevel } from "./model";
import { DiffLines } from "./open";

/** What he can choose for an update that waits. */
export type UpdateChoice = UpdatePress;

export interface UpdateActions {
  /** Shows the list in place of the folder, or goes back to the folder. */
  onUpdatesView(viewing: boolean): void;
  onUpdatesRead(): void;
  /** Opens what the update changed under a file, or shuts it. */
  onUpdateLines(key: string): void;
  onUpdate(key: string, how: UpdateChoice): void;
  /** Applies the update to every file it merges into cleanly, and takes the shipped file for each copy he never changed. */
  onUpdatesClean(): void;
  /** Puts a file back as it was before what was done with its update. */
  onUpdateBack(key: string): void;
  /** Splits a whole-file definition from an earlier build into its own folder. */
  onSplitDefinition?(path: string, level: WriteLevel, chat: string | null, expect: string, carry?: readonly string[]): void;
  /** "Bring all up to date": applies every clean waiting update and every clean whole-file split. */
  onBringAllUpToDate?(): void;
}

/** Where a file is, as its row says it: by the chat the page is on where it is that chat's or its character's, else by the folders the tree names. */
export function whereWords(file: Pick<FileUpdate, "level" | "chat" | "chats" | "character" | "folder">, chat: string | null): string {
  if (file.level === "global") return "Yours, for every chat";
  if (chat !== null && file.chats.includes(chat)) return file.level === "character" ? "This character's" : "This chat's";
  return file.level === "character" ? `Every chat of ${file.character ?? "a character"}` : `The chat ${file.folder ?? file.chat ?? ""}`;
}

/** What the update did to the shipped file, in a sentence. */
export function changedWords(file: Pick<FileUpdate, "gone" | "arrived" | "at" | "since" | "updates" | "added" | "removed" | "moved">): string {
  if (file.moved !== undefined) return `An update moved the shipped file to ${file.moved.shipped} on ${when(file.at)}: from the shipped file your copy was made from to the shipped file there, ${counted(file.added, "line")} added, ${counted(file.removed, "line")} taken out.`;
  if (file.gone) return `An update took the shipped file away on ${when(file.at)}.`;
  if (file.arrived) return `An update brought a shipped file under your file's name on ${when(file.since)}: ${counted(file.added, "line")} of it are not in yours, and ${counted(file.removed, "line")} of yours are not in it.`;
  const count = `${counted(file.added, "line")} added, ${counted(file.removed, "line")} taken out`;
  return file.updates === 1 ? `An update changed the shipped file on ${when(file.at)}: ${count}.` : `${counted(file.updates, "update")} changed the shipped file, the latest on ${when(file.at)}: ${count}.`;
}

/** What his copy is against the shipped file it was made from, in a sentence. */
export function copyWords(file: Pick<FileUpdate, "untouched" | "base" | "since" | "arrived">): string {
  if (file.arrived) return "Your file was made before the shipped one came, so there is nothing to bring into it: compare the two, take the shipped file in its place, or keep yours.";
  if (file.untouched) return `You changed nothing in this copy: it is the shipped file as it was before the update of ${when(file.since)}.`;
  if (!file.base) return "This copy is not made from any shipped file RPE has a record of, so RPE cannot bring the update's changes into it for you: take from the shipped file what you want by hand, take the shipped file in its place, or keep yours.";
  return `Your copy is the shipped file as it was before the update of ${when(file.since)}, with changes of your own.`;
}

/** What applying the update to his copy comes to, said beside the press. */
export function mergeWords(merge: NonNullable<FileUpdate["merge"]>): string {
  if (!merge.clean) return `${counted(merge.conflicts, "place")} to settle`;
  return merge.same ? "merges cleanly, and comes out the shipped file itself, so your copy would be taken away" : "merges cleanly";
}

/** Where a moved file's copy would go, and what carrying it there takes with it, or why it cannot be carried; what keeping it where it is keeps it for. */
function MovedLines(props: { moved: NonNullable<FileUpdate["moved"]> }) {
  const { moved } = props;
  return (
    <>
      <p class="rpe-line" data-moved={moved.taken ? "taken" : !moved.placed ? "no-place" : moved.blocked !== null ? "blocked" : "carry"}>
        {!moved.placed
          ? `Your copy's level has no place for a file of the new name, so it cannot be carried there: keep it where it is, or take it away.`
          : moved.taken
            ? `You have a file of your own at ${moved.to} already, so this copy is not carried over it. Move that file or take it away, then read the list again and carry this one; or keep this one where it is, or take it away.`
            : moved.blocked !== null
              ? `Its new place at the same level is ${moved.to}, but it cannot be carried now: ${moved.blocked} Nothing is carried until you mend that; then read the list again and carry it.`
              : `Its new place at the same level is ${moved.to}.`}
      </p>
      {moved.configs.length === 0 || !moved.placed || moved.taken ? null : (
        <ul class="rpe-meta" data-moved-names>
          {moved.configs.map((c) => (
            <li key={`${c.key}\n${c.entry}`}>
              Carrying it writes <code class="lre-id">{c.to}</code> in place of <code class="lre-id">{c.entry}</code> in <code class="lre-id">{c.key}</code> of your config.
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The presses for a moved file's copy: carried to the new name (for a copy that holds nothing of his, taken away so the shipped file there is in force), kept where it is, or taken away. */
function MovedChoices(props: { file: FileUpdate; moved: NonNullable<FileUpdate["moved"]>; busy: boolean; onUpdate(how: UpdateChoice): void }) {
  const { file, moved, busy } = props;
  const carrying = moved.placed && !moved.taken && moved.blocked === null;
  const nothingOfYours = file.untouched || file.merge?.same === true;
  const reads = moved.readBy.length === 0 ? "nothing reads it there now" : `it is read there by ${moved.readBy.join(", ")}`;
  return (
    <>
      <div class="lre-inline rpe-wrap" data-update-choices>
        {carrying && nothingOfYours ? (
          <Button size="sm" variant="primary" busy={busy} onClick={() => props.onUpdate("carry")}>
            Take the shipped file at the new name
          </Button>
        ) : null}
        {carrying && !nothingOfYours && file.merge !== null ? (
          <>
            <Button size="sm" variant="primary" busy={busy} onClick={() => props.onUpdate("carry")}>
              Carry it to the new name
            </Button>
            <span class="rpe-meta" data-merge={file.merge.clean ? "clean" : "settle"}>
              {file.merge.clean ? "merges cleanly at the new name" : `${counted(file.merge.conflicts, "place")} to settle`}
            </span>
          </>
        ) : null}
        {file.settled === null ? (
          <Button size="sm" variant={carrying ? "ghost" : "secondary"} busy={busy} onClick={() => props.onUpdate("keep")}>
            Keep it where it is
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" busy={busy} onClick={() => props.onUpdate("shipped")}>
          Take it away
        </Button>
      </div>
      <p class="rpe-meta">
        {carrying
          ? nothingOfYours
            ? `Nothing in your copy is yours that the shipped file at ${moved.to} does not hold, so taking it takes your copy away and the shipped file there is in force.`
            : file.merge === null
              ? `RPE cannot tell which shipped file your copy was made from, so it cannot bring the update's changes into it at the new name: make your own copy at ${moved.to} by hand, keep this one, or take it away.`
              : `Carrying writes your copy at ${moved.to} with the update's changes and your own${file.merge.clean ? "" : ", once you have settled the places marked"}, and takes it away where it stands.`
          : ""}{" "}
        Your copy's text is kept as an earlier version, which brings it back at its old name. Kept where it is, {reads}.{file.settled === null ? " Keeping it settles this update for it." : ""}
      </p>
    </>
  );
}

/** The presses for one file, the first the one its standing calls for: a copy he never changed takes the shipped file, one a merge is offered for takes the update. */
export function UpdateChoices(props: { file: FileUpdate; busy: boolean; onUpdate(how: UpdateChoice): void }) {
  const { file, busy } = props;
  if (file.moved !== undefined) return <MovedChoices file={file} moved={file.moved} busy={busy} onUpdate={props.onUpdate} />;
  const merging = !file.untouched && file.merge !== null;
  const take = file.gone ? "Take mine away too" : "Take the shipped file";
  return (
    <>
      <div class="lre-inline rpe-wrap" data-update-choices>
        {merging && file.merge !== null ? (
          <>
            <Button size="sm" variant="primary" busy={busy} onClick={() => props.onUpdate("merge")}>
              Apply the update to my file
            </Button>
            <span class="rpe-meta" data-merge={file.merge.clean ? "clean" : "settle"}>
              {mergeWords(file.merge)}
            </span>
          </>
        ) : null}
        <Button size="sm" variant={merging ? "secondary" : "primary"} busy={busy} onClick={() => props.onUpdate("shipped")}>
          {take}
        </Button>
        {file.settled === null ? (
          <Button size="sm" variant="ghost" busy={busy} onClick={() => props.onUpdate("keep")}>
            Keep mine as it is
          </Button>
        ) : null}
      </div>
      <p class="rpe-meta">
        {file.gone ? "Taking yours away too leaves no file of this name in force." : "Taking the shipped file takes your copy away, so the shipped one is in force."} Your copy's text is kept as an earlier version, which brings it back.
        {file.settled === null ? " Keeping yours leaves it as it is: this update is not offered for it again, and the next one that changes the shipped file is." : ""}
      </p>
    </>
  );
}

const DONE_WORDS: Readonly<Record<UpdateDone["did"], string>> = {
  merged: "Applied: your file now holds the update's changes with your own. Its text as it was is kept as an earlier version.",
  shipped: "Your copy is taken away. What it held is kept as an earlier version.",
  kept: "Yours stands as it is. This update is not offered for it again; a later one that changes the shipped file will be. It is listed below, among those you settled, where the update can still be taken.",
  written: "Saved as you settled it. Its text as it was is kept as an earlier version.",
  carried: "Carried to its new name, with the update's changes and your own. Your copy at the old name is taken away; what it held is kept as an earlier version.",
  back: "Your file is back as it was. The update is settled for it, and can still be taken below, among those you settled.",
};

/** What a row says was done with a file's update. */
function doneWords(done: UpdateDone): string {
  const moved = done.file.moved;
  if (done.did === "carried" && moved !== undefined) return `Carried to ${moved.to}, with the update's changes and your own. Your copy at the old name is taken away; what it held is kept as an earlier version. Bringing it back does not take away the file at the new name, nor put your settings back to the old name.`;
  if (done.did === "shipped" && moved !== undefined) return `${DONE_WORDS.shipped} The shipped file at ${moved.shipped} is in force.`;
  if (done.did === "back" && moved !== undefined) return "Your copy is back at its old name; the file at the new name and the settings carried to it stay as they are.";
  return done.did === "shipped" && !done.file.gone ? `${DONE_WORDS.shipped} The shipped file is in force.` : DONE_WORDS[done.did];
}

/** What was done with a file's update since the page opened, and the way back where there is one. */
function DoneItem(props: { done: UpdateDone; chat: string | null; busy: boolean; refused: string | undefined; onBack(): void }) {
  const { done } = props;
  return (
    <li class="lre-stack rpe-suggestion" data-update-done={done.file.path} data-did={done.did}>
      <p class="rpe-line">
        <code class="lre-id rpe-strong">{done.file.path}</code> <Badge>{whereWords(done.file, props.chat)}</Badge>
      </p>
      <p class="rpe-line">{doneWords(done)}</p>
      {props.refused === undefined ? null : (
        <Banner tone="neg" icon="alert" title="RPE did not do that">
          <span>{props.refused}</span>
        </Banner>
      )}
      {done.version === null ? null : (
        <div class="lre-inline rpe-wrap">
          <Button size="sm" variant="ghost" busy={props.busy} onClick={props.onBack}>
            {done.did === "carried" ? "Bring my copy back at its old name" : done.did === "shipped" ? "Bring my copy back" : "Put my file back as it was"}
          </Button>
        </div>
      )}
    </li>
  );
}

/** One file an update waits for, or one he settled: where it is, what the update changed, what his copy is, and what can be done. */
function UpdateItem(props: UpdateActions & { file: FileUpdate; chat: string | null; updates: UpdatesShown; onOpen(path: string): void }) {
  const { file, updates } = props;
  const key = updateKey(file);
  const open = updates.open?.key === key ? updates.open : null;
  const refused = updates.refused[key];
  const partway = updates.partway[key];
  return (
    <li class="lre-stack rpe-suggestion" data-update={file.path} data-update-level={file.level}>
      <p class="rpe-line">
        <code class="lre-id rpe-strong">{file.path}</code> <Badge>{whereWords(file, props.chat)}</Badge>
      </p>
      <p class="rpe-line">{changedWords(file)}</p>
      <p class="rpe-line" data-copy={file.arrived ? "arrived" : file.untouched ? "untouched" : file.base ? "changed" : "unknown"}>
        {copyWords(file)}
      </p>
      {file.moved === undefined ? null : <MovedLines moved={file.moved} />}
      {file.splitInto === undefined ? null : <SplitLine parts={file.splitInto} />}
      {file.settled === null ? null : <p class="rpe-meta">You settled this on {when(file.settled)}: it stands as you left it, and waits again only when a later update changes the shipped file.</p>}
      {refused === undefined ? null : partway === undefined ? (
        <Banner tone="neg" icon="alert" title="RPE did not do that">
          <span>{refused}</span>
        </Banner>
      ) : (
        <Banner tone="warn" icon="alert" title="Carrying stopped partway">
          <span data-partway>{refused}</span>
          <ul class="rpe-plain">
            {partway.written.map((w) => (
              <li key={`w\n${w.path}`}>
                Written: <code class="lre-id">{w.path}</code> {w.what === "file" ? "(the file at the new name)" : "(its names carried)"}
              </li>
            ))}
            {partway.left.map((l) => (
              <li key={`l\n${l.path}`}>
                Not done: <code class="lre-id">{l.path}</code> {l.what === "copy" ? "(your copy, still where it was)" : "(its names, not carried)"}
              </li>
            ))}
          </ul>
        </Banner>
      )}
      <UpdateChoices file={file} busy={updates.busy.includes(key)} onUpdate={(how) => props.onUpdate(key, how)} />
      <div class="lre-inline rpe-wrap">
        <Button size="sm" variant="ghost" current={open !== null} onClick={() => props.onUpdateLines(key)}>
          {file.arrived ? "Compare with the shipped file" : "What the update changed"}
        </Button>
        {inViewOf(file, props.chat) ? (
          <Button size="sm" variant="ghost" onClick={() => props.onOpen(file.path)}>
            Open my file
          </Button>
        ) : null}
      </div>
      {open === null ? null : open.problem !== null ? (
        <p class="rpe-line" data-problem>
          {open.problem}
        </p>
      ) : open.lines === null ? (
        <p class="lre-muted rpe-line">Reading what it changed…</p>
      ) : (
        <div class="lre-stack" data-update-lines={file.path}>
          <p class="rpe-meta">{file.moved !== undefined ? `From the shipped file as your copy was made from it to the shipped file at its new name, ${file.moved.shipped}:` : file.gone ? "The shipped file as your copy was made from it, all of it taken away:" : file.arrived ? "From your file to the shipped file:" : "From the shipped file as your copy was made from it to the shipped file now:"}</p>
          <DiffLines lines={open.lines} />
        </div>
      )}
    </li>
  );
}

/** One of his configs whose settings name shipped files that moved: what each names and where its file went, that they no longer reach it until carried, and the press that carries them. */
function SettingsItem(props: { settings: MovedSettings; chat: string | null; busy: boolean; refused: string | undefined; onCarry(): void }) {
  const { settings } = props;
  return (
    <li class="lre-stack rpe-suggestion" data-update-settings={settings.path} data-update-level={settings.level}>
      <p class="rpe-line">
        <code class="lre-id rpe-strong">{settings.path}</code> <Badge>{whereWords(settings, props.chat)}</Badge>
      </p>
      <ul class="rpe-plain">
        {settings.names.map((n) => (
          <li key={`${n.key}\n${n.entry}`} class="rpe-line">
            Your settings here name <code class="lre-id">{n.entry}</code> (in <code class="lre-id">{n.key}</code>), which moved to <code class="lre-id">{n.moved}</code>.
          </li>
        ))}
      </ul>
      <p class="rpe-line">Until you carry {settings.names.length === 1 ? "it" : "them"}, {settings.names.length === 1 ? "this setting no longer reaches its file" : "these settings no longer reach their files"} under the new name.</p>
      {props.refused === undefined ? null : (
        <Banner tone="neg" icon="alert" title="RPE did not do that">
          <span>{props.refused}</span>
        </Banner>
      )}
      <div class="lre-inline rpe-wrap">
        <Button size="sm" variant="primary" busy={props.busy} onClick={props.onCarry}>
          Carry to the new names
        </Button>
      </div>
      <p class="rpe-meta">Carrying writes {settings.names.map((n) => n.to).join(", ")} in place of the old, in one write; your comments stay, and the config's text as it was is kept as an earlier version.</p>
    </li>
  );
}

/** Where the parts of a shipped file that was split went: said, never carried. */
function SplitLine(props: { parts: readonly string[] }) {
  return (
    <p class="rpe-line" data-split={props.parts.length}>
      Parts of this shipped file went to other shipped files: {props.parts.map((p, i) => (
        <span key={p}>
          {i === 0 ? "" : ", "}
          <code class="lre-id">{p}</code>
        </span>
      ))}
      . A split is not carried: what you changed in those parts stays in your copy until you take it out, and reaches those files only through copies of your own of them.
    </p>
  );
}

/** Why an entry of the shippers' moves lists is offered nothing, in a sentence. */
export function moveProblemWords(problem: MoveProblem): string {
  const entry = problem.from === null ? problem.list : `${problem.from} in ${problem.list}`;
  switch (problem.kind) {
    case "unread":
      return `${problem.list} does not read${problem.detail === null ? "" : ` (${problem.detail})`}, so none of its moves is offered.`;
    case "malformed":
      return problem.from === null ? `${problem.list} is not a moves list${problem.detail === null ? "" : `: its ${problem.detail} is not a list`}, so ${problem.detail === null ? "none of its entries" : `none of its ${problem.detail}`} is offered.` : `The entry for ${entry} is not a move or a split as a list writes one, so it is offered nothing.`;
    case "twice":
      return `${entry} is named by more than one entry of the moves lists, so which of them stands cannot be told, and it is offered nothing.`;
    case "loop":
      return `The moves of ${entry} come back on themselves, so it has no new name, and is offered nothing.`;
    case "missing":
      return `The move of ${entry} ends at ${problem.detail ?? "a file"}, which the shipped files do not hold, so it is offered nothing.`;
  }
}

/** A file whose update he settled since the last update, as RPE keeps it, that no press of this page's covers: where it is, and when. */
function SettledItem(props: { file: SettledFile; chat: string | null; onOpen(path: string): void }) {
  const { file } = props;
  return (
    <li class="lre-stack rpe-suggestion" data-update-settled={file.path}>
      <p class="rpe-line">
        <code class="lre-id rpe-strong">{file.path}</code> <Badge>{whereWords(file, props.chat)}</Badge>
      </p>
      <p class="rpe-line">You settled the update for this file on {when(file.at)}.</p>
      {inViewOf(file, props.chat) ? (
        <div class="lre-inline rpe-wrap">
          <Button size="sm" variant="ghost" onClick={() => props.onOpen(file.path)}>
            Open my file
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/** One whole-file definition from an earlier build waiting to be split (`4.01-definitions.md` §8.2 & §8.3, `4.01-tasks.md` §5.5). */
export function WholeFileSplitItem(props: {
  split: WholeFileSplitPreview;
  chat: string | null;
  busy: boolean;
  refused: string | undefined;
  onSplit(carry: readonly string[]): void;
  onOpen?(path: string): void;
}) {
  const { split } = props;
  const [chosen, setChosen] = useState<string[]>([]);
  const toggle = (key: string): void => setChosen((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  return (
    <li class="lre-stack rpe-suggestion" data-whole-file-split={split.path} data-split-level={split.level}>
      <p class="rpe-line">
        <code class="lre-id rpe-strong">{split.path}</code> <Badge tone="warn">A definition from an earlier build</Badge> <Badge>{whereWords(split, props.chat)}</Badge>
      </p>
      <p class="rpe-line" data-split-summary>
        {split.summary}
      </p>
      {split.bodyDiffers && split.known ? (
        <p class="rpe-meta">
          Its body differs from the shipped text and will be kept whole as <code class="lre-id">{`${split.targetName}/system-prompt.md`}</code> with <code class="lre-id">prompt.identity: off</code>
          {split.shippedParts.length > 0 ? ` beside the shipped parts (${split.shippedParts.join(", ")}).` : "."}
        </p>
      ) : null}
      {split.overridden.length === 0 ? null : (
        <div class="lre-stack" data-split-overridden>
          {split.overridden.map((ov) => (
            <label key={ov.key} class="lre-inline rpe-line">
              <input type="checkbox" checked={chosen.includes(ov.key)} onChange={() => toggle(ov.key)} />
              <span>{ov.warning}</span>
            </label>
          ))}
        </div>
      )}
      {props.refused === undefined ? null : (
        <Banner tone="neg" icon="alert" title="RPE did not do that">
          <span>{props.refused}</span>
        </Banner>
      )}
      <div class="lre-inline rpe-wrap">
        <Button size="sm" variant="primary" busy={props.busy} onClick={() => props.onSplit(chosen)}>
          Split into its own files
        </Button>
        {props.onOpen !== undefined && inViewOf(split, props.chat) ? (
          <Button size="sm" variant="ghost" onClick={() => props.onOpen?.(split.path)}>
            Open my file
          </Button>
        ) : null}
      </div>
      <p class="rpe-meta">Splitting writes only your changes into the agent's folder and removes the whole file, keeping it as an earlier version.</p>
    </li>
  );
}

/** The list: the files an update waits for, what was done since the last update, and the files he settled that still stand behind. */
export function UpdatesList(props: UpdateActions & { chat: string | null; updates: UpdatesShown; onOpen(path: string): void }) {
  const { updates } = props;
  const files = updates.files ?? [];
  const waiting = files.filter((f) => f.settled === null && updates.done[updateKey(f)] === undefined);
  const settled = files.filter((f) => f.settled !== null);
  const done = Object.entries(updates.done);
  // What RPE keeps of what he settled since the last update, but for a file a press here covers or one listed among those settled below.
  const shown = new Set([...done.map(([key]) => key), ...settled.map(updateKey)]);
  const kept = updates.settledSince.filter((f) => !shown.has(updateKey(f)));
  const clean = waiting.filter(appliesCleanly);
  const named = updates.settings.filter((c) => updates.settingsDone[updateKey(c)] === undefined);
  const carried = Object.entries(updates.settingsDone);
  const splits = (updates.splits ?? []).filter((s) => updates.splitsDone?.[updateKey(s)] === undefined);
  const splitsDone = Object.entries(updates.splitsDone ?? {});
  const presses = clean.length + named.length;
  const applyAll = updates.applyAll;
  const anyWaiting = waiting.length > 0 || named.length > 0 || splits.length > 0;
  return (
    <div class="lre-stack" data-updates={waiting.length + splits.length}>
      <div class="lre-spread">
        <span class="rpe-caption">Updates under your own files</span>
        <span class="lre-inline rpe-wrap">
          <Button size="sm" variant="ghost" busy={updates.loading} onClick={props.onUpdatesRead}>
            Read the list again
          </Button>
          <Button size="sm" variant="ghost" onClick={() => props.onUpdatesView(false)}>
            Back to the files
          </Button>
        </span>
      </div>
      <p class="rpe-line">
        An update lays the shipped files again and never changes a file of your own. Each file here is a copy of yours of a shipped file that updates have changed since you made it: your copy stands as you left it, so what the updates brought is not in it and does not reach your agents. For each, bring the update's changes into your copy, take the
        shipped file in its place, or keep yours.
      </p>
      {updates.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The list could not be read">
          <span>{updates.problem}</span>
        </Banner>
      )}
      {updates.moveProblems.length === 0 ? null : (
        <Banner tone="warn" icon="alert" title="Some of the update's moves cannot be offered">
          <ul class="rpe-plain" data-move-problems={updates.moveProblems.length}>
            {updates.moveProblems.map((p) => (
              <li key={`${p.list}\n${p.from ?? ""}\n${p.kind}`}>{moveProblemWords(p)}</li>
            ))}
          </ul>
          <span>A copy of yours of a file named so is listed below as its shipped file taken away: keep it, or take it away. It is offered carried once a later update mends the list.</span>
        </Banner>
      )}
      {updates.files === null && updates.problem === null ? <p class="lre-muted rpe-line">Reading your files against the shipped ones…</p> : null}
      {updates.files !== null && waiting.length === 0 && done.length === 0 && kept.length === 0 && settled.length === 0 && named.length === 0 && carried.length === 0 && splits.length === 0 && splitsDone.length === 0 ? (
        <Empty icon="check" title="Nothing waits">
          <span>No file of your own stands behind a shipped file an update changed.</span>
        </Empty>
      ) : null}
      {props.onBringAllUpToDate !== undefined && anyWaiting ? (
        <div class="lre-stack" data-bring-all-up-to-date>
          <div class="lre-inline rpe-wrap">
            <Button variant="primary" busy={applyAll?.busy === true} onClick={props.onBringAllUpToDate}>
              Bring all up to date
            </Button>
          </div>
          <p class="rpe-meta">Applies every update and every split that is clean, and lists the rest.</p>
          {applyAll?.problem !== null && applyAll?.problem !== undefined ? (
            <Banner tone="neg" icon="alert" title="Could not bring all up to date">
              <span>{applyAll.problem}</span>
            </Banner>
          ) : null}
          {applyAll?.result !== null && applyAll?.result !== undefined ? (
            <Banner tone="info" icon="check" title={`Applied ${applyAll.result.applied.length}; ${applyAll.result.remaining.length} left for your choice`}>
              {applyAll.result.remaining.length === 0 ? (
                <span>Every waiting update and whole-file split was applied cleanly.</span>
              ) : (
                <ul class="rpe-plain">
                  {applyAll.result.remaining.map((item) => (
                    <li key={`${item.kind}:${item.level}:${item.path}`}>
                      <code class="lre-id">{item.path}</code>
                      {item.reason !== undefined ? `: ${item.reason}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </Banner>
          ) : null}
        </div>
      ) : null}
      {presses === 0 ? null : (
        <div class="lre-stack" data-updates-clean={presses}>
          <div class="lre-inline rpe-wrap">
            <Button variant="primary" busy={[...clean, ...named].some((f) => updates.busy.includes(updateKey(f)))} onClick={props.onUpdatesClean}>
              {`Apply to all that merge cleanly (${presses})`}
            </Button>
          </div>
          <p class="rpe-meta">Each is written with the update's changes and your own, a copy of a file that moved written at its new name and taken away where it stood; a copy you changed nothing in is taken away for the shipped file, since nothing in it is yours; settings that name a file that moved are carried to its new name. The text each held is kept as an earlier version.</p>
        </div>
      )}
      {splits.length === 0 ? null : (
        <div class="lre-stack" data-whole-file-splits={splits.length}>
          <span class="rpe-caption">Definitions from an earlier build</span>
          <ul class="lre-stack rpe-plain">
            {splits.map((sp) => (
              <WholeFileSplitItem
                key={updateKey(sp)}
                split={sp}
                chat={props.chat}
                busy={updates.busy.includes(updateKey(sp))}
                refused={updates.refused[updateKey(sp)]}
                onSplit={(carry) => props.onSplitDefinition?.(sp.path, sp.level, sp.chat, sp.hash, carry)}
                onOpen={props.onOpen}
              />
            ))}
          </ul>
        </div>
      )}
      {waiting.length === 0 ? null : (
        <ul class="lre-stack rpe-plain" data-updates-waiting>
          {waiting.map((file) => (
            <UpdateItem key={updateKey(file)} {...props} file={file} />
          ))}
        </ul>
      )}
      {named.length === 0 ? null : (
        <ul class="lre-stack rpe-plain" data-updates-settings={named.length}>
          {named.map((c) => (
            <SettingsItem key={updateKey(c)} settings={c} chat={props.chat} busy={updates.busy.includes(updateKey(c))} refused={updates.refused[updateKey(c)]} onCarry={() => props.onUpdate(updateKey(c), "carry")} />
          ))}
        </ul>
      )}
      {done.length === 0 && kept.length === 0 && carried.length === 0 ? null : (
        <div class="lre-stack" data-updates-done>
          <span class="rpe-caption">Done since the last update</span>
          <ul class="lre-stack rpe-plain">
            {done.map(([key, d]) => (
              <DoneItem key={key} done={d} chat={props.chat} busy={updates.busy.includes(key)} refused={updates.files?.some((f) => updateKey(f) === key) === true ? undefined : updates.refused[key]} onBack={() => props.onUpdateBack(key)} />
            ))}
            {kept.map((file) => (
              <SettledItem key={updateKey(file)} file={file} chat={props.chat} onOpen={props.onOpen} />
            ))}
            {carried.map(([key, c]) => (
              <li key={key} class="lre-stack rpe-suggestion" data-update-settings-done={c.settings.path}>
                <p class="rpe-line">
                  <code class="lre-id rpe-strong">{c.settings.path}</code> <Badge>{whereWords(c.settings, props.chat)}</Badge>
                </p>
                <p class="rpe-line">Your settings here now name the files under their new names. The config's text as it was is kept as an earlier version.</p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {settled.length === 0 ? null : (
        <Disclosure summary={`Settled: ${counted(settled.length, "file")} of yours kept as you left ${settled.length === 1 ? "it" : "them"}`}>
          <ul class="lre-stack rpe-plain" data-updates-settled>
            {settled.map((file) => (
              <UpdateItem key={updateKey(file)} {...props} file={file} />
            ))}
          </ul>
        </Disclosure>
      )}
    </div>
  );
}

/** Beside an open whole-file definition from an earlier build: shows what splitting would carry and leave, and the split press. */
export function SplitNote(props: { split: WholeFileSplitPreview; chat: string | null; busy: boolean; refused: string | undefined; onSplit(carry: readonly string[]): void }) {
  return (
    <ul class="lre-stack rpe-plain" data-split-note={props.split.path}>
      <WholeFileSplitItem split={props.split} chat={props.chat} busy={props.busy} refused={props.refused} onSplit={props.onSplit} />
    </ul>
  );
}

/**
 * Beside a file of his that is open and stands behind the shipped file of its name: that an update changed the default and his file
 * is as he left it, and the same choices the list offers.
 */
export function UpdateNote(props: { file: FileUpdate; busy: boolean; refused: string | undefined; onUpdate(how: UpdateChoice): void; onList(): void }) {
  const { file } = props;
  return (
    <div class="lre-stack" data-update-note={file.path}>
      <p class="rpe-line" data-default-changed="true">
        {file.moved !== undefined ? `An update moved the default this file stands in place of to ${file.moved.shipped}, on ${when(file.at)}. Your file is as you left it, where it was.` : file.gone ? `An update took away the default this file stands in place of, on ${when(file.at)}.` : file.arrived ? `An update brought a shipped file under this file's name on ${when(file.since)}. Your file is as you made it.` : `An update changed the shipped default on ${when(file.at)}. Your file is as you left it, so what the update brought is not in it.`}
      </p>
      <p class="rpe-meta">{copyWords(file)}</p>
      {file.moved === undefined ? null : <MovedLines moved={file.moved} />}
      {file.splitInto === undefined ? null : <SplitLine parts={file.splitInto} />}
      {file.settled === null ? null : <p class="rpe-meta">You settled this on {when(file.settled)}; the update can still be taken.</p>}
      {props.refused === undefined ? null : (
        <Banner tone="neg" icon="alert" title="RPE did not do that">
          <span>{props.refused}</span>
        </Banner>
      )}
      <UpdateChoices file={file} busy={props.busy} onUpdate={props.onUpdate} />
      <div class="lre-inline rpe-wrap">
        <Button size="sm" variant="ghost" onClick={props.onList}>
          Every file an update waits for
        </Button>
      </div>
    </div>
  );
}
