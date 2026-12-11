// Files (plan §14, §5): the tree of the agents' files as a real folder, level by level (shipped, yours, this
// character's, this chat's), a folder at a time and a page at a time, with a search across every level by name
// and by text; any file opens in pieces however large and says truly what RPH does with it (in force, off and
// which lists name it, replaced, held out and why, an example, a config, read by no agent). A file is saved as
// yours at a level, deleted (for one in place of a shipped default, reset), switched off and on again,
// compared with the default and with each change an update made to it; files and folders are made, renamed,
// moved and copied; the agents' suggestions are accepted, edited or dismissed; an agent's stack is read, and
// "Apply now" starts the open session's opening block afresh. At 1440 pixels the folder stands beside the open
// file; at 390, one at a time. The folder and the file open are in the page's address (`at`): a folder as
// its path ending in `/`, a file as its path.

import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { useApp } from "../../app";
import { Button, Disclosure, PageHeader } from "../../../frontend/components";
import type { PageEntry } from "../../page-entry";
import { siteStorage, useUiSetting } from "../../ui-settings";
import { inViewOf, updateKey, UPDATES_VIEW, updatesWatch } from "../../updates";
import { Browser } from "./browse";
import { type MakeActions, MovePanel, NewFile, UploadFile } from "./make";
import { type FilesCalls, type FilesControl, type FilesLimits, type FilesShown, entryOf, filesCalls, filesControl, folderOf, NO_FILES, unsaved } from "./model";
import { type OpenActions, OpenPanel } from "./open";
import { PinsSection } from "./pins";
import { OpenTabs } from "./tabs";
import { unreadIn } from "./standing";
import { StackSection } from "./stack";
import { type SuggestionActions, SuggestionsSection } from "./suggestions";
import { SplitNote, type UpdateActions, UpdateNote, UpdatesList } from "./updates";
import { VersionedSection } from "./versions";
import { Waiting } from "./waiting";
import { saveAs } from "./download";

export type { FilesCalls, FilesShown, OpenFile } from "./model";
export { filesCalls, filesControl, NO_FILES } from "./model";

export interface FilesViewProps extends OpenActions, SuggestionActions, MakeActions, UpdateActions {
  chat: string | null;
  shown: FilesShown;
  /** Shows the tab of a file open, closes one (asking where it holds unsaved text), and answers that question. */
  onSelect(path: string): void;
  onCloseTab(path: string): void;
  onDiscard(): void;
  onKeepOpen(): void;
  onFolder(path: string): void;
  onSearch(words: string): void;
  onMore(): void;
  onOpen(path: string): void;
  onStack(agent: string): void;
  onApply(): void;
  /** Opens or shuts a folder in place in the tree, and reads more of one; the panel of a row's actions; a row's own changes. */
  onExpand(path: string): void;
  onExpandMore(path: string): void;
  onAct(acting: FilesShown["acting"]): void;
  onRemoveFile(path: string, dropVersions: boolean): void;
  /** A session's own page, by its id. */
  onSessions(id: string): void;
  /** The pins of every level, and the files with earlier versions, read when their sections are opened; and what is done with a version of a deleted file. */
  onReadPins(): void;
  onReadVersioned(): void;
  onOpenVersions(path: string | null): void;
  onReadVersion(at: number): void;
  onRestoreVersion(at: number): void;
  /** What stands under the open file: what waits for the server, where it holds things that run (a hook file, a tool's manifest). */
  underOpen?: ComponentChildren;
}

export function FilesView(props: FilesViewProps) {
  const { shown } = props;
  const { updates } = shown;
  const open = shown.open;
  const entry = open === null ? undefined : entryOf(shown.browse, open.path);
  const unread = unreadIn(shown.browse.items);
  // The update that waits for the open file, where one does: the file of this view at the path open. While its merge is being settled the editor's own banner says the rest.
  const behind = open === null || open.settling !== null ? undefined : updates.files?.find((f) => f.path === open.path && inViewOf(f, props.chat));
  const wholeSplit = open === null ? undefined : (updates.splits ?? []).find((s) => s.path === open.path && inViewOf(s, props.chat));
  const waiting = (updates.files ?? []).filter((f) => f.settled === null && updates.done[updateKey(f)] === undefined).length + (updates.splits ?? []).length;
  const aside = open !== null || updates.viewing;
  return (
    <div class="lre-stack rpe-page" data-page="files" data-chat={props.chat ?? undefined}>
      <PageHeader title="Files" subtitle={props.chat === null ? "The agents' files: shipped, and yours." : "The agents' files by level: shipped, yours, and this chat's."} />
      {aside ? null : (
        <>
          <SuggestionsSection {...props} />
          <StackSection chat={props.chat} shown={shown} onStack={props.onStack} onApply={props.onApply} />
        </>
      )}
      <OpenTabs tabs={shown.tabs} active={shown.active} closing={shown.closing} onSelect={props.onSelect} onClose={props.onCloseTab} onDiscard={props.onDiscard} onKeep={props.onKeepOpen} />
      {updates.viewing ? (
        <UpdatesList {...props} updates={updates} />
      ) : (
        <div class="rpe-files-split" data-open={open === null ? "no" : "yes"}>
          <Browser
            chat={props.chat}
            browse={shown.browse}
            tree={shown.tree}
            openPath={open?.path ?? null}
            deleting={shown.deleting}
            acting={shown.acting}
            busy={shown.busy}
            onFolder={props.onFolder}
            onSearch={props.onSearch}
            onMore={props.onMore}
            onOpen={props.onOpen}
            onExpand={props.onExpand}
            onExpandMore={props.onExpandMore}
            onAct={props.onAct}
            onMove={props.onMove}
            onCopy={props.onCopy}
            onRemoveFile={props.onRemoveFile}
            onDownload={props.onDownload}
            onRemoveFolder={props.onRemoveFolder}
            onKeepFolder={props.onKeepFolder}
            onSessions={props.onSessions}
          />
          {open === null ? null : (
            <div class="lre-stack rpe-files-open">
              <OpenPanel
                {...props}
                open={open}
                entry={entry}
                unread={unread.has(open.path)}
                {...(wholeSplit !== undefined
                  ? {
                      updateNote: (
                        <SplitNote
                          split={wholeSplit}
                          chat={props.chat}
                          busy={updates.busy.includes(updateKey(wholeSplit))}
                          refused={updates.refused[updateKey(wholeSplit)]}
                          onSplit={(carry) => props.onSplitDefinition?.(wholeSplit.path, wholeSplit.level, wholeSplit.chat, wholeSplit.hash, carry)}
                        />
                      ),
                    }
                  : behind === undefined
                    ? {}
                    : { updateNote: <UpdateNote file={behind} busy={updates.busy.includes(updateKey(behind))} refused={updates.refused[updateKey(behind)]} onUpdate={(how) => props.onUpdate(updateKey(behind), how)} onList={() => props.onUpdatesView(true)} /> })}
              />
              {entry === undefined || open.mode !== "read" ? null : <MovePanel {...props} entry={entry} />}
              {props.underOpen}
            </div>
          )}
        </div>
      )}
      {aside ? null : (
        <>
          <div class="lre-inline rpe-wrap" data-updates-link={waiting}>
            <Button size="sm" variant="ghost" onClick={() => props.onUpdatesView(true)}>
              {waiting === 0 ? "Updates under your own files" : `Updates under your own files (${waiting} waiting)`}
            </Button>
          </div>
          <Disclosure summary="New file, folder or upload">
            <NewFile {...props} folder={shown.browse.folder} />
            <UploadFile {...props} folder={shown.browse.folder} known={shown.browse.items.map((item) => item.path)} />
          </Disclosure>
          <Disclosure summary="Pins of every level" onToggle={(opened) => opened && props.onReadPins()}>
            <PinsSection pins={shown.pins} busy={shown.busy} onReadPins={props.onReadPins} onOpen={props.onOpen} onPin={props.onPin} />
          </Disclosure>
          <Disclosure summary="Earlier versions, deleted files among them" onToggle={(opened) => opened && props.onReadVersioned()}>
            <VersionedSection versioned={shown.versioned} busy={shown.busy} onReadVersioned={props.onReadVersioned} onOpenVersions={props.onOpenVersions} onReadVersion={props.onReadVersion} onRestoreVersion={props.onRestoreVersion} onOpen={props.onOpen} />
          </Disclosure>
        </>
      )}
    </div>
  );
}

/** The folder and the file an address names: a folder ends in `/`, a file does not, `?` and words is a search across every level (a link from the Turns page), and `~updates` is the list of the updates that wait for his own files; none: the chat's top. */
export function startOf(at: readonly string[] | undefined): { folder: string; file: string | null; search?: string; updates?: boolean } {
  const first = at?.[0];
  if (first === undefined || first === "") return { folder: "", file: null };
  if (first === UPDATES_VIEW) return { folder: "", file: null, updates: true };
  if (first.startsWith("?")) return { folder: "", file: null, search: first.slice(1) };
  return first.endsWith("/") ? { folder: first.slice(0, -1), file: null } : { folder: folderOf(first), file: first };
}

/** The address of a folder, a file, a search or the list of updates, in the form `startOf` reads. */
export function addressOf(folder: string | null, file: string | null, search = "", updates = false): string[] {
  if (file !== null) return [file];
  if (updates) return [UPDATES_VIEW];
  if (search !== "") return [`?${search}`];
  return folder === null || folder === "" ? [] : [`${folder}/`];
}

/** Where the browser keeps whether the editor wraps long lines. */
const WRAP_KEY = "rpe:files-wrap";

/** The page's choice of wrapping long lines in the editor: kept in the browser where it lets a page keep one; on until it is turned off. */
function wrapKept(): { wrap: boolean; keep(wrap: boolean): void } {
  const storage = siteStorage(() => globalThis.localStorage);
  let wrap = true;
  try {
    wrap = storage?.getItem(WRAP_KEY) !== "no";
  } catch {
    wrap = true;
  }
  return {
    wrap,
    keep(next) {
      try {
        storage?.setItem(WRAP_KEY, next ? "yes" : "no");
      } catch {
        // Kept for this page only.
      }
    },
  };
}

export function FilesPage(props: { chat: string | null; at?: readonly string[] }) {
  const app = useApp();
  const { chat } = props;
  const [shown, setShown] = useState<FilesShown>(NO_FILES);
  const [control, setControl] = useState<FilesControl | null>(null);
  const kept = useRef(wrapKept());
  const [wrap, setWrap] = useState(kept.current.wrap);
  // What would be lost by leaving: the shells ask before they go to another page or chat, and the browser before it closes or reloads the tab.
  const lost = useRef<string | null>(null);
  const dirty = shown.tabs.filter(unsaved);
  lost.current = dirty.length === 0 ? null : `${dirty.map((tab) => tab.path.slice(tab.path.lastIndexOf("/") + 1)).join(", ")} ${dirty.length === 1 ? "has" : "have"} changes that are not saved.`;
  useEffect(() => {
    const off = app.guard?.hold(() => lost.current);
    const before = (event: BeforeUnloadEvent): void => {
      if (lost.current === null) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", before);
    return () => {
      off?.();
      window.removeEventListener("beforeunload", before);
    };
  }, []);
  const entries = useUiSetting("folderEntries");
  const bytes = useUiSetting("filePieceBytes");
  // What the page reads at a time is read when it is used, so a setting changed meanwhile holds at once.
  const limits = useRef<FilesLimits>({ entries, bytes });
  limits.current = { entries, bytes };
  const revoke = useRef(0);
  revoke.current = useUiSetting("downloadRevokeMs");
  /** The address this page itself last set, so an address that came from elsewhere (a link) is told apart. */
  const own = useRef<string | null>(null);
  const address = (props.at ?? []).join("/");
  useEffect(() => {
    setShown(NO_FILES);
    // The updates that wait for his own files are every page's (the frame's notice counts them): this page reads them through the one watch, so what it does with one shows at once above every page.
    const watch = updatesWatch(app.client);
    const calls: FilesCalls = { ...filesCalls(app.client, chat), updates: () => watch.read() };
    const made = filesControl(
      calls,
      () => limits.current,
      setShown,
      startOf(props.at),
      (name, text) => saveAs(name, text, revoke.current),
      // A merge to settle of a file another chat's view holds is settled on that chat's Files page.
      (file) => app.go({ page: "files", chat: file.chat, at: [UPDATES_VIEW] }),
    );
    setControl(made);
    return () => made.stop();
  }, [chat]);
  useEffect(() => {
    if (control === null || own.current === address) return;
    const to = startOf(props.at);
    if (to.file !== null) control.open(to.file);
    else if (to.updates === true) control.viewUpdates(true);
    else if (to.search !== undefined) control.search(to.search);
    else control.folder(to.folder);
  }, [address]);
  /** Keeps the address as the page stands: the folder shown, the file open, or the list of updates. */
  useEffect(() => {
    const next = addressOf(shown.browse.search === "" ? shown.browse.folder : null, shown.open?.path ?? null, shown.browse.search, shown.updates.viewing);
    const joined = next.join("/");
    if (joined === address || shown.browse.loading) return;
    own.current = joined;
    app.go({ page: "files", chat, at: next });
  }, [shown.browse.folder, shown.browse.search, shown.browse.loading, shown.open?.path, shown.updates.viewing]);
  const waiting = shown.open?.file == null ? null : <Waiting path={shown.open.path} text={shown.open.file.text} />;
  return (
    <FilesView
      chat={chat}
      shown={shown}
      underOpen={waiting}
      onFolder={(path) => control?.folder(path)}
      onMakeFolder={(path) => control?.makeFolder(path)}
      onSearch={(words) => control?.search(words)}
      onMore={() => control?.more()}
      onOpen={(path) => control?.open(path)}
      onSelect={(path) => control?.select(path)}
      onCloseTab={(path) => control?.closeTab(path)}
      onDiscard={() => control?.discard()}
      onKeepOpen={() => control?.keepOpen()}
      onExpand={(path) => control?.expand(path)}
      onExpandMore={(path) => control?.expandMore(path)}
      onAct={(acting) => control?.act(acting)}
      onRemoveFile={(path, dropVersions) => control?.removeFile(path, dropVersions)}
      onDownload={(path) => control?.download(path)}
      onUpload={(path, level, text) => control?.upload(path, level, text)}
      onSessions={(id) => app.go({ page: "sessions", chat, at: [id] })}
      onReadPins={() => control?.readPins()}
      onReadVersioned={() => control?.readVersioned()}
      onOpenVersions={(path) => control?.openVersions(path)}
      onReadVersion={(at) => control?.readVersion(at)}
      onRestoreVersion={(at) => control?.restoreVersion(at)}
      onClose={() => control?.close()}
      onKeepMine={() => control?.keepMine()}
      onTakeTheirs={() => control?.takeTheirs()}
      onCompareShipped={() => control?.compareShipped()}
      onCompareUpdate={(at) => control?.compareUpdate(at)}
      onCompareVersion={(at) => control?.compareVersion(at)}
      onCompareOff={() => control?.compareOff()}
      onVersions={() => control?.versions()}
      onRestore={(at) => control?.restore(at)}
      wrap={wrap}
      onWrap={(next) => {
        setWrap(next);
        kept.current.keep(next);
      }}
      onPiece={() => control?.piece()}
      onMode={(mode) => control?.mode(mode)}
      onDraft={(draft) => control?.draft(draft)}
      onSave={() => control?.save()}
      onRemove={() => control?.remove()}
      onSwitch={(path, level, off) => control?.switchName(path, level, off)}
      onPin={(path, level, agent, pinned) => control?.pin(path, level, agent, pinned)}
      onPinning={(next) => control?.pinning(next)}
      onDiff={() => control?.diff()}
      onEdit={(id) => control?.edit(id)}
      onEditText={(text) => control?.editText(text)}
      onLevel={(id, level) => control?.level(id, level)}
      onAccept={(id) => control?.accept(id)}
      onDismiss={(id) => control?.dismiss(id)}
      onStack={(agent) => control?.stack(agent)}
      onApply={() => control?.applyNow()}
      onMake={(path, level, shippedPath) => control?.make(path, level, shippedPath)}
      onMove={(from, to) => control?.move(from, to)}
      onCopy={(from, to) => control?.copy(from, to)}
      onRemoveFolder={(path, contents) => control?.removeFolder(path, contents)}
      onKeepFolder={() => control?.keepFolder()}
      onUpdatesView={(viewing) => control?.viewUpdates(viewing)}
      onUpdatesRead={() => control?.readUpdates()}
      onUpdateLines={(key) => control?.updateLines(key)}
      onUpdate={(key, how) => control?.applyUpdate(key, how)}
      onUpdatesClean={() => control?.applyClean()}
      onUpdateBack={(key) => control?.putBack(key)}
      onSplitDefinition={(path, level, splitChat, expect, carry) => control?.splitDefinition(path, level, splitChat, expect, carry)}
      onBringAllUpToDate={() => control?.bringAllUpToDate()}
      onLeaveSettling={() => control?.leaveSettling()}
    />
  );
}

export const entry: PageEntry = { id: "files", title: "Files", icon: "folder", shells: ["web", "drawer"], needsChat: false, withChat: true, often: false, order: 90, render: (route) => <FilesPage chat={route.chat ?? null} at={route.at} /> };
