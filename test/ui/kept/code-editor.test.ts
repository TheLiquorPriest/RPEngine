// The Files page's text editor, as far as it runs without a browser (the test page's DOM carries no selection, ranges or mutation
// observers, which CodeMirror's view needs): a file's language by its name; Markdown with its YAML header parsed as YAML inside it, and
// a thematic break later in the file still one; a header never closed running to the end; the problems placed on their lines or above
// the text; and the file's undo history carried into a new state, as the editor carries it into and out of a comparison.

import { describe, expect, test } from "bun:test";
import { history, historyField, undo } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, Text } from "@codemirror/state";
import { markdownWithHeader, yamlLanguage } from "../../../src/ui/kept/code-editor/language";
import { placeProblems } from "../../../src/ui/kept/code-editor/mount";
import { languageOf } from "../../../src/ui/kept/code-editor/types";

/** Every node of `doc` parsed by `language`, as `name@from-to`, nested parses included. */
function nodes(doc: string, language: typeof yamlLanguage | typeof markdownWithHeader): string[] {
  const tree = ensureSyntaxTree(EditorState.create({ doc, extensions: [language] }), doc.length, 5000);
  if (tree === null) throw new Error("The text was not parsed in time.");
  const out: string[] = [];
  tree.iterate({ enter: (n) => void out.push(`${n.name}@${n.from}-${n.to}`) });
  return out;
}

describe("the text editor", () => {
  test("names a file's language by its name", () => {
    expect([languageOf("ALL-AGENTS.md"), languageOf("notes.Markdown"), languageOf("RPE-global.yml"), languageOf("a.yaml"), languageOf("raw.txt"), languageOf("rph.sqlite")]).toEqual(["markdown", "markdown", "yaml", "yaml", "text", "text"]);
  });

  test("a Markdown file's YAML header is YAML, the rest Markdown, and a rule further down is still a rule", () => {
    const doc = "---\nname: Author\nruns: 3\n---\n# The Author\n\nWrites the *story*.\n\n---\n\nAfter the rule.\n";
    const parsed = nodes(doc, markdownWithHeader);
    expect(parsed.slice(0, 3)).toEqual(["Document@0-85", "FrontMatter@0-28", "FrontMatterMark@0-3"]);
    // The header's YAML, parsed by the YAML mode inside it.
    expect(parsed).toContain("atom@4-8");
    expect(parsed).toContain("number@23-24");
    expect(parsed).toContain("FrontMatterMark@25-28");
    expect(parsed).toContain("ATXHeading1@29-41");
    expect(parsed).toContain("Emphasis@54-61");
    expect(parsed).toContain("HorizontalRule@64-67");
    expect(parsed.some((n) => n.startsWith("SetextHeading"))).toBe(false);
  });

  test("a header never closed runs to the end of the file; a file opening with no header has none", () => {
    expect(nodes("---\nname: Author\n", markdownWithHeader).slice(0, 4)).toEqual(["Document@0-17", "FrontMatter@0-17", "FrontMatterMark@0-3", "Document@4-17"]);
    expect(nodes("Text first.\n---\n", markdownWithHeader).some((n) => n.startsWith("FrontMatter"))).toBe(false);
    expect(nodes("a: 1\n", yamlLanguage)).toEqual(["Document@0-5", "atom@0-1", "meta@1-3", "number@3-4"]);
  });

  test("places each problem on its line, and those with no line, or past the last, above the text", () => {
    const doc = Text.of(["first", "second", "third"]);
    const { placed, above } = placeProblems(doc, [{ line: 2, message: "Not known." }, { message: "The file as a whole." }, { line: 9, message: "Past the end." }, { line: 0, message: "Before the start." }]);
    expect(placed).toEqual([{ from: 6, to: 12, severity: "error", message: "Not known." }]);
    expect(above).toEqual([{ message: "The file as a whole." }, { line: 9, message: "Past the end." }, { line: 0, message: "Before the start." }]);
  });

  test("the file's undo history goes with its text into a new state", () => {
    const typed = EditorState.create({ doc: "abc", extensions: [history()] }).update({ changes: { from: 3, insert: "d" } }).state;
    const carried = EditorState.create({ doc: typed.doc, selection: typed.selection, extensions: [historyField.init(() => typed.field(historyField)), history()] });
    let undone = carried;
    expect(undo({ state: carried, dispatch: (tr) => void (undone = tr.state) })).toBe(true);
    expect(undone.doc.toString()).toBe("abc");
  });
});
