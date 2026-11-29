// The Files page's text editor (plan §14, Files; item 8 of series 3.2's build 3), in the kept chunk so the extension's first file
// carries none of CodeMirror: line numbers, Markdown (with its YAML header) and YAML highlighted, find and replace, undo, soft wrap as
// a choice, the file's problems on their lines (the lint gutter, the line marked, its words on hover and in the lint panel), those with
// no line above the text, Mod-S to save with the browser's own save prevented, a read-only mode, and a comparison with another text
// beside the file's (CodeMirror's merge view), read only on that side, over each other where the width is narrow. Its contract is
// `types.ts`, which the light part may know.

import { defaultKeymap, history, historyField, historyKeymap } from "@codemirror/commands";
import { type Diagnostic, lintGutter, lintKeymap, setDiagnostics } from "@codemirror/lint";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension, Prec, type Text } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, type Panel, showPanel } from "@codemirror/view";
import { languageExtension } from "./language";
import { editorTheme, heightLimit } from "./theme";
import type { CodeCompare, CodeEditor, CodeEditorProps, CodeLanguage, CodeProblem } from "./types";

/** Below this width a comparison shows the other text's changes marked in the file's one column, not the two side by side. */
const SIDE_BY_SIDE_LEAST = 640;

/** The problems as the lint gutter takes them, each on its whole line, and those with no line in the text, in the order given. */
export function placeProblems(doc: Text, problems: readonly CodeProblem[]): { placed: Diagnostic[]; above: CodeProblem[] } {
  const placed: Diagnostic[] = [];
  const above: CodeProblem[] = [];
  for (const problem of problems) {
    if (problem.line === undefined || !Number.isInteger(problem.line) || problem.line < 1 || problem.line > doc.lines) {
      above.push(problem);
      continue;
    }
    const line = doc.line(problem.line);
    placed.push({ from: line.from, to: line.to, severity: "error", message: problem.message });
  }
  return { placed, above };
}

/** Mod-S: `save`, with the browser's own save prevented, in every editor of the mount (the other side of a comparison too). */
export function saveKey(save: () => void): Extension {
  return Prec.highest(
    keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          save();
          return true;
        },
      },
    ]),
  );
}

/** A top panel of the editor: a new element of `tag` with `className`, filled by `fill`. */
function panel(className: string, tag: "div" | "ul", fill: (dom: HTMLElement) => void): Extension {
  return showPanel.of((): Panel => {
    const dom = document.createElement(tag);
    dom.className = className;
    fill(dom);
    return { dom, top: true };
  });
}

/** A line of words over an editor: what its side of a comparison is. */
const label = (words: string): Extension => panel("rpe-code-label", "div", (dom) => (dom.textContent = words));

/** What every editor of the mount has, the other side of a comparison included. */
function common(save: () => void): Extension[] {
  return [lineNumbers(), highlightActiveLineGutter(), drawSelection(), highlightActiveLine(), highlightSelectionMatches(), search({ top: true }), lintGutter(), saveKey(save), keymap.of([...defaultKeymap, ...searchKeymap, ...lintKeymap]), editorTheme];
}

/** One editor (nothing to compare), one with the other text's changes marked in it (a narrow comparison), or two side by side. */
type Layout = "single" | "over" | "side";

/**
 * Mounts the editor in `root` (emptied first) with `props`, and gives back the ways to change what it shows. Moving between one
 * editor and two side by side keeps the file's text, its undo history and its selection.
 */
export function mountEditor(root: HTMLElement, props: CodeEditorProps): CodeEditor {
  let language: CodeLanguage = props.language;
  let problems: readonly CodeProblem[] = props.problems ?? [];
  let readOnly = props.readOnly === true;
  let wrap = props.wrap === true;
  let compare: CodeCompare | null = props.compare ?? null;
  let layout: Layout = "single";
  const lang = new Compartment();
  const wrapping = new Compartment();
  const writing = new Compartment();
  const over = new Compartment();
  const marked = new Compartment();
  const otherLang = new Compartment();
  const otherWrapping = new Compartment();

  const body = document.createElement("div");
  body.className = "rpe-code";
  root.replaceChildren(body);

  /** The file's editor, and while two are side by side the comparison and the other text's editor in it. */
  let shown: { view: EditorView; merge: MergeView | null; other: EditorView | null } | null = null;
  const own = (): EditorView => {
    if (shown === null) throw new Error("The editor was taken away.");
    return shown.view;
  };

  const save = (): void => {
    if (!readOnly) props.onSave?.(own().state.doc.toString());
  };
  const readOnlyExt = (): Extension => (readOnly ? EditorState.readOnly.of(true) : []);
  const wrapExt = (): Extension => (wrap ? EditorView.lineWrapping : []);
  /** What stands over the file's text at `doc`: what its side is in a comparison, and the problems with no line in it. */
  const overExt = (doc: Text): Extension => {
    const panels: Extension[] = [];
    if (compare !== null && layout === "side") panels.push(label(compare.ownLabel ?? "Yours"));
    if (compare !== null && layout === "over") {
      const own = compare.ownLabel ?? "Yours";
      panels.push(label(`${own}, beside ${compare.label}. Green: only in ${own.toLowerCase()}. Red: only in the other.`));
    }
    const unplaced = placeProblems(doc, problems).above;
    if (unplaced.length > 0) {
      panels.push(
        panel("rpe-code-problems", "ul", (dom) => {
          dom.setAttribute("aria-label", "Problems of the file");
          for (const p of unplaced) {
            const li = document.createElement("li");
            li.textContent = p.line === undefined ? p.message : `Line ${p.line}: ${p.message}`;
            dom.append(li);
          }
        }),
      );
    }
    return panels;
  };
  const markedExt = (): Extension => (compare !== null && layout === "over" ? unifiedMergeView({ original: compare.text, mergeControls: false, gutter: true }) : []);
  /** The file's side, with its text at `doc`; carrying the undo history of `from` where given. */
  const ownExtensions = (doc: Text, from: EditorState | null): Extension[] => [
    ...(from === null ? [] : [historyField.init(() => from.field(historyField))]),
    history(),
    keymap.of(historyKeymap),
    ...common(save),
    lang.of(languageExtension(language)),
    wrapping.of(wrapExt()),
    writing.of(readOnlyExt()),
    over.of(overExt(doc)),
    marked.of(markedExt()),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) props.onChange?.(update.state.doc.toString());
    }),
    ...(layout === "side" ? [] : [heightLimit]),
  ];

  const showProblems = (): void => {
    const view = own();
    view.dispatch(setDiagnostics(view.state, placeProblems(view.state.doc, problems).placed));
  };

  const wanted = (): Layout => (compare === null ? "single" : root.clientWidth >= SIDE_BY_SIDE_LEAST ? "side" : "over");

  /** Builds the editors for `next` at `text`, with the selection and undo history of `from` (none: a fresh start). */
  const build = (next: Layout, text: string, from: EditorState | null): void => {
    if (shown?.merge) shown.merge.destroy();
    else shown?.view.destroy();
    layout = next;
    body.replaceChildren();
    const doc = EditorState.create({ doc: text }).doc;
    const selection = from === null ? {} : { selection: from.selection };
    if (next === "side" && compare !== null) {
      const other = compare;
      // The other text is the original (A, its differences red) and the file's the changed one (B, its differences green), the file's
      // drawn first, on the left.
      const merge = new MergeView({
        a: { doc: other.text, extensions: [...common(save), EditorState.readOnly.of(true), otherLang.of(languageExtension(language)), otherWrapping.of(wrapExt()), label(other.label)] },
        b: { doc, ...selection, extensions: ownExtensions(doc, from) },
        orientation: "b-a",
        parent: body,
        gutter: true,
        highlightChanges: true,
        collapseUnchanged: {},
      });
      shown = { view: merge.b, merge, other: merge.a };
    } else {
      shown = { view: new EditorView({ state: EditorState.create({ doc, ...selection, extensions: ownExtensions(doc, from) }), parent: body }), merge: null, other: null };
    }
    showProblems();
  };

  build(wanted(), props.text, null);

  // A comparison follows the width: side by side where it allows, marked in one column where it is narrow.
  const observer =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          if (shown === null || wanted() === layout) return;
          const state = own().state;
          build(wanted(), state.doc.toString(), state);
        });
  observer?.observe(root);

  /** Shows what `over` and `marked` make of the state as it is, in the editor as it is. */
  const reconfigure = (): void => {
    const view = own();
    view.dispatch({ effects: [over.reconfigure(overExt(view.state.doc)), marked.reconfigure(markedExt())] });
  };

  return {
    text: () => own().state.doc.toString(),
    setText(text) {
      build(layout, text, null);
    },
    setProblems(next) {
      problems = [...next];
      showProblems();
      reconfigure();
    },
    setCompare(next) {
      compare = next;
      const to = wanted();
      const state = own().state;
      if (to === "side" || layout === "side") build(to, state.doc.toString(), state);
      else {
        layout = to;
        reconfigure();
      }
    },
    setWrap(next) {
      wrap = next;
      own().dispatch({ effects: wrapping.reconfigure(wrapExt()) });
      shown?.other?.dispatch({ effects: otherWrapping.reconfigure(wrapExt()) });
    },
    setReadOnly(next) {
      readOnly = next;
      own().dispatch({ effects: writing.reconfigure(readOnlyExt()) });
    },
    setLanguage(next) {
      language = next;
      own().dispatch({ effects: lang.reconfigure(languageExtension(language)) });
      shown?.other?.dispatch({ effects: otherLang.reconfigure(languageExtension(language)) });
    },
    focus: () => own().focus(),
    destroy() {
      observer?.disconnect();
      if (shown?.merge) shown.merge.destroy();
      else shown?.view.destroy();
      shown = null;
      root.replaceChildren();
    },
  };
}
