// What the Files page's tests are built from: rows and files as RPE would answer them (every name invented), the page's view drawn with every
// action recording its call, and the editor's mount stood in for by a small fake that records what the page gave it and lets a test type: the
// test bed's page cannot run CodeMirror's view. A prompt part's preview, which asks RPE for its reading, is stood in for too.

import { h } from "preact";
import type { TreeFileRow, TreeListed } from "../../../src/shared/api";
import type { KeptChunk } from "../../../src/ui/kept/chunk-api";
import type { CodeCompare, CodeEditor, CodeEditorProps, CodeLanguage, CodeProblem } from "../../../src/ui/kept/code-editor/types";
import { FilesView, type FilesViewProps, NO_FILES } from "../../../src/ui/pages/files";
import { EditorHost } from "../../../src/ui/pages/files/editor";
import { NewFile, UploadFile } from "../../../src/ui/pages/files/make";
import { PartPreview } from "../../../src/ui/pages/files/preview";
import type { FilesShown, OpenFile } from "../../../src/ui/pages/files/model";
import { expand, textOf } from "../vnodes";

export function row(path: string, over: Partial<TreeFileRow> = {}): TreeFileRow {
  return { path, level: "global", kind: "yours", bytes: 100, item: null, applies: true, replacedBy: null, off: false, offIn: [], editable: true, shipped: null, defaultChanged: null, ...over };
}

export const listed = (entry: TreeFileRow): TreeListed => ({ name: entry.path.split("/").at(-1) ?? entry.path, path: entry.path, folder: false, level: entry.level, entry });

let ids = 0;

/** A file open as a tab, read whole and not changed. */
export function openFile(path: string, over: Partial<OpenFile> & { text?: string; level?: OpenFile["draft"]["level"] } = {}): OpenFile {
  const { text = "abc", level = "global", ...rest } = over;
  ids += 1;
  return { id: ids, path, file: { path, level, kind: "yours", bytes: text.length, hash: "h1", editable: true, text }, piece: false, problem: null, mode: "read", draft: { text, level }, saved: text, hash: "h1", revision: 1, conflict: null, compare: null, versions: null, diff: null, settling: null, ...rest };
}

/** What a stand-in for the editor draws: its text, so a page's text can be read from what it was given. */
const STAND = new Map<unknown, (props: Record<string, unknown>) => unknown>([
  [NewFile, () => h("div", { "data-stand": "new" })],
  [UploadFile, () => h("div", { "data-stand": "upload" })],
  [PartPreview, (props) => h("div", { "data-stand": "preview", "data-path": props.path })],
  [EditorHost, (props) => h("div", { "data-editor": props.id, "data-readonly": String(props.readOnly), "data-language": String(props.language) }, String(props.text))],
]);

export function view(shown: Partial<FilesShown>, chat: string | null = "chat-calder") {
  const calls: string[] = [];
  const noop = (name: string) => () => void calls.push(name);
  const open = shown.open ?? null;
  const props: FilesViewProps = {
    chat,
    shown: { ...NO_FILES, ...(open === null ? {} : { tabs: [open], active: open.path }), ...shown },
    onFolder: (p) => void calls.push(`folder:${p}`),
    onSearch: (w) => void calls.push(`search:${w}`),
    onMore: noop("more"),
    onOpen: (p) => void calls.push(`open:${p}`),
    onSelect: (p) => void calls.push(`select:${p}`),
    onCloseTab: (p) => void calls.push(`close-tab:${p}`),
    onDiscard: noop("discard"),
    onKeepOpen: noop("keep-open"),
    onExpand: (p) => void calls.push(`expand:${p}`),
    onExpandMore: (p) => void calls.push(`expand-more:${p}`),
    onAct: (a) => void calls.push(`act:${a === null ? "none" : `${a.path}:${a.deleting}`}`),
    onRemoveFile: (p, v) => void calls.push(`remove-file:${p}:${v}`),
    onDownload: (p) => void calls.push(`download:${p}`),
    onUpload: (path, level) => void calls.push(`upload:${level}:${path}`),
    onSessions: (id) => void calls.push(`sessions:${id}`),
    onReadPins: noop("read-pins"),
    onReadVersioned: noop("read-versioned"),
    onOpenVersions: (p) => void calls.push(`open-versions:${p}`),
    onReadVersion: (at) => void calls.push(`read-version:${at}`),
    onRestoreVersion: (at) => void calls.push(`restore-version:${at}`),
    onClose: noop("close"),
    onPiece: noop("piece"),
    onMode: (m) => void calls.push(`mode:${m}`),
    onPin: (path, level, agent, pinned) => void calls.push(`pin:${path}:${level}:${agent}:${pinned}`),
    onPinning: noop("pinning"),
    onDraft: (d) => void calls.push(`draft:${d.level}:${d.text}`),
    onSave: noop("save"),
    onKeepMine: noop("keep-mine"),
    onTakeTheirs: noop("take-theirs"),
    onRemove: noop("remove"),
    onSwitch: noop("switch"),
    onDiff: noop("diff"),
    onCompareShipped: noop("compare-shipped"),
    onCompareUpdate: (at) => void calls.push(`compare-update:${at}`),
    onCompareVersion: (at) => void calls.push(`compare-version:${at}`),
    onCompareOff: noop("compare-off"),
    onVersions: noop("versions"),
    onRestore: (at) => void calls.push(`restore:${at}`),
    wrap: true,
    onWrap: (w) => void calls.push(`wrap:${w}`),
    onEdit: noop("edit"),
    onEditText: noop("edit-text"),
    onLevel: noop("level"),
    onAccept: noop("accept"),
    onDismiss: noop("dismiss"),
    onStack: noop("stack"),
    onApply: noop("apply"),
    onMake: (path, level) => void calls.push(`make:${level}:${path}`),
    onMakeFolder: (p) => void calls.push(`make-folder:${p}`),
    onMove: (from, to) => void calls.push(`move:${from}>${to}`),
    onCopy: noop("copy"),
    onRemoveFolder: (p, all) => void calls.push(`remove-folder:${p}:${all}`),
    onKeepFolder: noop("keep-folder"),
    onUpdatesView: (viewing) => void calls.push(`updates-view:${viewing}`),
    onUpdatesRead: noop("updates-read"),
    onUpdateLines: (key) => void calls.push(`update-lines:${key.replace("\n", "|")}`),
    onUpdate: (key, how) => void calls.push(`update:${how}:${key.replace("\n", "|")}`),
    onUpdatesClean: noop("updates-clean"),
    onUpdateBack: (key) => void calls.push(`update-back:${key.replace("\n", "|")}`),
    onLeaveSettling: noop("leave-settling"),
  };
  const tree = expand(h(FilesView, props), STAND as never);
  return { tree, text: textOf(tree), calls };
}

/** What the fake editor was given and has been told since. */
export interface FakeEditor {
  props: CodeEditorProps;
  text: string;
  language: CodeLanguage;
  problems: readonly CodeProblem[];
  readOnly: boolean;
  wrap: boolean;
  compare: CodeCompare | null;
  /** Each text it was shown afresh with `setText`, in order. */
  shown: string[];
  destroyed: boolean;
  /** What he types: changes the text and tells the page. */
  type(text: string): void;
  /** Mod-S. */
  save(): void;
}

/** A kept chunk whose editor mount is the fake; `editors` holds each editor it mounted, the newest last. */
export function fakeKept(): { kept: () => Promise<KeptChunk>; editors: FakeEditor[] } {
  const editors: FakeEditor[] = [];
  const mountEditor = (_root: HTMLElement, props: CodeEditorProps): CodeEditor => {
    const fake: FakeEditor = {
      props,
      text: props.text,
      language: props.language,
      problems: props.problems ?? [],
      readOnly: props.readOnly ?? false,
      wrap: props.wrap ?? false,
      compare: props.compare ?? null,
      shown: [],
      destroyed: false,
      type(text) {
        fake.text = text;
        props.onChange?.(text);
      },
      save() {
        if (!fake.readOnly) props.onSave?.(fake.text);
      },
    };
    editors.push(fake);
    return {
      text: () => fake.text,
      setText(text) {
        fake.text = text;
        fake.shown.push(text);
      },
      setProblems: (problems) => void (fake.problems = problems),
      setCompare: (compare) => void (fake.compare = compare),
      setWrap: (wrap) => void (fake.wrap = wrap),
      setReadOnly: (readOnly) => void (fake.readOnly = readOnly),
      setLanguage: (language) => void (fake.language = language),
      focus: () => undefined,
      destroy: () => void (fake.destroyed = true),
    };
  };
  const chunk = { mountEditor } as unknown as KeptChunk;
  return { kept: () => Promise.resolve(chunk), editors };
}
