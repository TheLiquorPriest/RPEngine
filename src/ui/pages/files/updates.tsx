// What an update left waiting for the user's own files, on the Files page (D58): the list of his copies that stand behind the shipped
// files of their names, each with where it is, what the update changed (folded, opened on a press) and what can be done with it, in
// plain words: the update's changes brought into his copy, the shipped file taken in its place, or his kept as it is. A shipped file
// an update brought new under the name of a file he made before is offered too, to compare, take or keep. An update never changes a
// file of his by itself; every press here is his own. After a press the row says what was done and offers the way back; what he
// settled since the last update is listed from what RPE keeps, a file gone since left out, and the copies he chose to keep stay listed
// below, where the update can still be taken. The same choices stand beside a file of his that is open (`UpdateNote`).

import type { FileUpdate, SettledFile } from "../../../shared/api";
import { Badge, Banner, Button, Disclosure, Empty } from "../../../frontend/components";
import { inViewOf, updateKey } from "../../updates";
import { counted, when } from "../../words";
import { appliesCleanly, type UpdateDone, type UpdatesShown } from "./model";
import { DiffLines } from "./open";

/** What he can choose for an update that waits. */
export type UpdateChoice = "merge" | "shipped" | "keep";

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
}

/** Where a file is, as its row says it: by the chat the page is on where it is that chat's or its character's, else by the folders the tree names. */
export function whereWords(file: Pick<FileUpdate, "level" | "chat" | "chats" | "character" | "folder">, chat: string | null): string {
  if (file.level === "global") return "Yours, for every chat";
  if (chat !== null && file.chats.includes(chat)) return file.level === "character" ? "This character's" : "This chat's";
  return file.level === "character" ? `Every chat of ${file.character ?? "a character"}` : `The chat ${file.folder ?? file.chat ?? ""}`;
}

/** What the update did to the shipped file, in a sentence. */
export function changedWords(file: Pick<FileUpdate, "gone" | "arrived" | "at" | "since" | "updates" | "added" | "removed">): string {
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

/** The presses for one file, the first the one its standing calls for: a copy he never changed takes the shipped file, one a merge is offered for takes the update. */
export function UpdateChoices(props: { file: FileUpdate; busy: boolean; onUpdate(how: UpdateChoice): void }) {
  const { file, busy } = props;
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
  back: "Your file is back as it was. The update is settled for it, and can still be taken below, among those you settled.",
};

/** What was done with a file's update since the page opened, and the way back where there is one. */
function DoneItem(props: { done: UpdateDone; chat: string | null; busy: boolean; refused: string | undefined; onBack(): void }) {
  const { done } = props;
  return (
    <li class="lre-stack rpe-suggestion" data-update-done={done.file.path} data-did={done.did}>
      <p class="rpe-line">
        <code class="lre-id rpe-strong">{done.file.path}</code> <Badge>{whereWords(done.file, props.chat)}</Badge>
      </p>
      <p class="rpe-line">{done.did === "shipped" && !done.file.gone ? `${DONE_WORDS.shipped} The shipped file is in force.` : DONE_WORDS[done.did]}</p>
      {props.refused === undefined ? null : (
        <Banner tone="neg" icon="alert" title="RPE did not do that">
          <span>{props.refused}</span>
        </Banner>
      )}
      {done.version === null ? null : (
        <div class="lre-inline rpe-wrap">
          <Button size="sm" variant="ghost" busy={props.busy} onClick={props.onBack}>
            {done.did === "shipped" ? "Bring my copy back" : "Put my file back as it was"}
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
  return (
    <li class="lre-stack rpe-suggestion" data-update={file.path} data-update-level={file.level}>
      <p class="rpe-line">
        <code class="lre-id rpe-strong">{file.path}</code> <Badge>{whereWords(file, props.chat)}</Badge>
      </p>
      <p class="rpe-line">{changedWords(file)}</p>
      <p class="rpe-line" data-copy={file.arrived ? "arrived" : file.untouched ? "untouched" : file.base ? "changed" : "unknown"}>
        {copyWords(file)}
      </p>
      {file.settled === null ? null : <p class="rpe-meta">You settled this on {when(file.settled)}: it stands as you left it, and waits again only when a later update changes the shipped file.</p>}
      {refused === undefined ? null : (
        <Banner tone="neg" icon="alert" title="RPE did not do that">
          <span>{refused}</span>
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
          <p class="rpe-meta">{file.gone ? "The shipped file as your copy was made from it, all of it taken away:" : file.arrived ? "From your file to the shipped file:" : "From the shipped file as your copy was made from it to the shipped file now:"}</p>
          <DiffLines lines={open.lines} />
        </div>
      )}
    </li>
  );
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
  return (
    <div class="lre-stack" data-updates={waiting.length}>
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
      {updates.files === null && updates.problem === null ? <p class="lre-muted rpe-line">Reading your files against the shipped ones…</p> : null}
      {updates.files !== null && waiting.length === 0 && done.length === 0 && kept.length === 0 && settled.length === 0 ? (
        <Empty icon="check" title="Nothing waits">
          <span>No file of your own stands behind a shipped file an update changed.</span>
        </Empty>
      ) : null}
      {clean.length === 0 ? null : (
        <div class="lre-stack" data-updates-clean={clean.length}>
          <div class="lre-inline rpe-wrap">
            <Button variant="primary" busy={clean.some((f) => updates.busy.includes(updateKey(f)))} onClick={props.onUpdatesClean}>
              {`Apply to all that merge cleanly (${clean.length})`}
            </Button>
          </div>
          <p class="rpe-meta">Each is written with the update's changes and your own; a copy you changed nothing in is taken away for the shipped file, since nothing in it is yours. The text each held is kept as an earlier version.</p>
        </div>
      )}
      {waiting.length === 0 ? null : (
        <ul class="lre-stack rpe-plain" data-updates-waiting>
          {waiting.map((file) => (
            <UpdateItem key={updateKey(file)} {...props} file={file} />
          ))}
        </ul>
      )}
      {done.length === 0 && kept.length === 0 ? null : (
        <div class="lre-stack" data-updates-done>
          <span class="rpe-caption">Done since the last update</span>
          <ul class="lre-stack rpe-plain">
            {done.map(([key, d]) => (
              <DoneItem key={key} done={d} chat={props.chat} busy={updates.busy.includes(key)} refused={updates.files?.some((f) => updateKey(f) === key) === true ? undefined : updates.refused[key]} onBack={() => props.onUpdateBack(key)} />
            ))}
            {kept.map((file) => (
              <SettledItem key={updateKey(file)} file={file} chat={props.chat} onOpen={props.onOpen} />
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

/**
 * Beside a file of his that is open and stands behind the shipped file of its name: that an update changed the default and his file
 * is as he left it, and the same choices the list offers.
 */
export function UpdateNote(props: { file: FileUpdate; busy: boolean; refused: string | undefined; onUpdate(how: UpdateChoice): void; onList(): void }) {
  const { file } = props;
  return (
    <div class="lre-stack" data-update-note={file.path}>
      <p class="rpe-line" data-default-changed="true">
        {file.gone ? `An update took away the default this file stands in place of, on ${when(file.at)}.` : file.arrived ? `An update brought a shipped file under this file's name on ${when(file.since)}. Your file is as you made it.` : `An update changed the shipped default on ${when(file.at)}. Your file is as you left it, so what the update brought is not in it.`}
      </p>
      <p class="rpe-meta">{copyWords(file)}</p>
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
