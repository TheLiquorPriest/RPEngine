// The editor's look (item 8): drawn from RPE's own tokens (`ui/styles/tokens.ts`), which follow Lumiverse's theme in the drawer and
// keep RPE's own dark values in the web shell, so the editor reads in both, light or dark: its text, gutters, selection, the search
// panel, problems and the compare's changes. Highlighting uses the token colours that are mixed toward the text colour for
// contrast, never CodeMirror's default palette, which is made for a white page.

import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

const theme = EditorView.theme({
  "&": { color: "var(--lre-fg)", backgroundColor: "var(--lre-well)", border: "1px solid var(--lre-border)", borderRadius: "var(--lre-r-sm)", fontSize: "var(--lre-fs-md)" },
  "&.cm-focused": { outline: "2px solid var(--lre-accent)", outlineOffset: "1px" },
  ".cm-scroller": { fontFamily: "var(--lre-mono)", lineHeight: "1.5", overflow: "auto" },
  ".cm-content": { caretColor: "var(--lre-fg)", padding: "var(--lre-s2) 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--lre-fg)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "color-mix(in srgb, var(--lre-accent) 30%, transparent)" },
  ".cm-activeLine": { backgroundColor: "var(--lre-subtle)" },
  ".cm-panel.rpe-code-problems": { margin: "0", padding: "var(--lre-s2) var(--lre-s3)", listStyle: "none", backgroundColor: "var(--lre-neg-soft)", fontFamily: "var(--lre-font)", fontSize: "var(--lre-fs-sm)" },
  ".cm-panel.rpe-code-problems li + li": { marginTop: "var(--lre-s1)" },
  ".cm-panel.rpe-code-label": { padding: "var(--lre-s1) var(--lre-s3)", color: "var(--lre-muted)", fontFamily: "var(--lre-font)", fontSize: "var(--lre-fs-sm)" },
  ".cm-gutters": { backgroundColor: "var(--lre-surface)", color: "var(--lre-dim)", borderRight: "1px solid var(--lre-hairline)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--lre-subtle)", color: "var(--lre-fg)" },
  ".cm-searchMatch": { backgroundColor: "var(--lre-warn-soft)", outline: "1px solid var(--lre-warn)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--lre-warning) 35%, transparent)" },
  ".cm-panels": { backgroundColor: "var(--lre-surface)", color: "var(--lre-fg)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--lre-border)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--lre-border)" },
  ".cm-panel.cm-search": { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--lre-s1)", padding: "var(--lre-s2)" },
  ".cm-panel.cm-search br": { flexBasis: "100%", height: 0 },
  ".cm-panel input, .cm-panel button, .cm-panel label": { fontSize: "var(--lre-fs-sm)" },
  ".cm-textfield": { color: "var(--lre-fg)", backgroundColor: "var(--lre-well)", border: "1px solid var(--lre-border)", borderRadius: "var(--lre-r-sm)", minWidth: "0", flex: "1 1 10em" },
  ".cm-button": { color: "var(--lre-fg)", backgroundImage: "none", backgroundColor: "var(--lre-card)", border: "1px solid var(--lre-border)", borderRadius: "var(--lre-r-sm)" },
  ".cm-panel.cm-search [name=close]": { color: "var(--lre-muted)" },
  ".cm-tooltip": { color: "var(--lre-fg)", backgroundColor: "var(--lre-card)", border: "1px solid var(--lre-border)", borderRadius: "var(--lre-r-sm)" },
  ".cm-diagnostic-error": { borderLeftColor: "var(--lre-danger)" },
  ".cm-diagnosticText": { whiteSpace: "pre-wrap" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--lre-danger)", textUnderlineOffset: "3px" },
  ".cm-panel.cm-panel-lint ul [aria-selected]": { backgroundColor: "var(--lre-accent-soft)" },
  // A comparison: the file's side (and the file in one column) green where it differs, the other text's side and the other text's
  // lines shown in one column red.
  ".cm-changedLine": { backgroundColor: "var(--lre-pos-soft)" },
  ".cm-changedText": { backgroundColor: "color-mix(in srgb, var(--lre-success) 28%, transparent)", backgroundImage: "none" },
  "&.cm-merge-a .cm-changedLine, .cm-deletedChunk": { backgroundColor: "var(--lre-neg-soft)" },
  "&.cm-merge-a .cm-changedText, .cm-deletedChunk .cm-deletedText, del.cm-deletedText": { backgroundColor: "color-mix(in srgb, var(--lre-danger) 28%, transparent)", backgroundImage: "none" },
  ".cm-collapsedLines": { color: "var(--lre-muted)", backgroundColor: "var(--lre-surface)", backgroundImage: "none" },
  ".cm-changeGutter": { width: "3px" },
  ".cm-changedLineGutter": { backgroundColor: "var(--lre-success)" },
  "&.cm-merge-a .cm-changedLineGutter, .cm-deletedLineGutter": { backgroundColor: "var(--lre-danger)" },
});

const highlight = HighlightStyle.define([
  { tag: [t.heading, t.strong], color: "var(--lre-fg)", fontWeight: "700" },
  { tag: t.heading1, fontSize: "1.15em" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.link, t.url], color: "var(--lre-accent-text)", textDecoration: "underline" },
  { tag: t.monospace, color: "var(--lre-warn)" },
  { tag: t.quote, color: "var(--lre-muted)", fontStyle: "italic" },
  { tag: [t.processingInstruction, t.contentSeparator, t.punctuation, t.meta], color: "var(--lre-dim)" },
  { tag: [t.propertyName, t.definition(t.variableName), t.variableName, t.attributeName], color: "var(--lre-accent-text)" },
  { tag: [t.keyword, t.atom, t.bool, t.null], color: "var(--lre-gm-text)" },
  { tag: [t.string, t.special(t.string)], color: "var(--lre-pos)" },
  { tag: t.number, color: "var(--lre-warn)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--lre-dim)", fontStyle: "italic" },
  { tag: t.invalid, color: "var(--lre-neg)" },
]);

/** The editor's look and its highlighting, both from RPE's tokens. */
export const editorTheme: Extension = [theme, syntaxHighlighting(highlight)];

/** A lone editor keeps to a height and scrolls inside it (a page may set `--rpe-code-height`); the two editors of a side-by-side comparison grow with their text and scroll with the page, so their lines stay level. */
export const heightLimit: Extension = EditorView.theme({ "&": { maxHeight: "var(--rpe-code-height, 70vh)" }, ".cm-scroller": { overflow: "auto" } });
