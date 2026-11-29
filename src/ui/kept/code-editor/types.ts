// What the Files page's text editor is mounted with and gives back (plan §14, Files; item 8 of series 3.2's build 3): the light
// part's half of `mount.ts`, types and one plain function only, so the page can name a file's language and hold the editor without
// any of CodeMirror in its own file. The editor itself is in the kept chunk (`chunk.ts`, `mountEditor`).

/** How a file's text is highlighted: Markdown (with a YAML header where it opens with one), YAML, or plain text. */
export type CodeLanguage = "markdown" | "yaml" | "text";

/** A problem of the file, on its line (1 for the first) where it names one; one with no line, or past the last, shows above the text. */
export interface CodeProblem {
  line?: number;
  message: string;
}

/** Another text to compare the file's with, side by side (or one above the other where the width is narrow), read only. */
export interface CodeCompare {
  text: string;
  /** What the other text is, over its side ("The shipped file", "Saved on 2 Dec"). */
  label: string;
  /** What the file's own text is, over its side; "Yours" where not given. */
  ownLabel?: string;
}

export interface CodeEditorProps {
  text: string;
  language: CodeLanguage;
  problems?: readonly CodeProblem[];
  /** A file the user cannot change: the text can be read, searched, selected and copied, never changed or saved. */
  readOnly?: boolean;
  /** Long lines wrap at the editor's width, not past it. */
  wrap?: boolean;
  /** Each change of the text, with the text as it now is. */
  onChange?(text: string): void;
  /** Mod-S (Ctrl-S, ⌘-S) in the editor, with its text; the browser's own save is prevented. Never in a read-only editor. */
  onSave?(text: string): void;
  compare?: CodeCompare | null;
}

/** What the editor gives back: its text, the ways to change what it shows, and the way to take it away. */
export interface CodeEditor {
  /** The text as it is now, with every change made in it. */
  text(): string;
  /** Shows another text (the file read again, another file), as a fresh start: undo history and the selection begin again, and `onChange` is not told. */
  setText(text: string): void;
  setProblems(problems: readonly CodeProblem[]): void;
  /** Shows the comparison, or takes it away (null); the text, its undo history and the selection stay as they are. */
  setCompare(compare: CodeCompare | null): void;
  setWrap(wrap: boolean): void;
  setReadOnly(readOnly: boolean): void;
  setLanguage(language: CodeLanguage): void;
  /** Moves the keyboard into the file's text. */
  focus(): void;
  /** Takes the editor away, with everything it started; the root is left empty. */
  destroy(): void;
}

/** The language a file is highlighted in, by its name: `.md` and `.markdown` Markdown, `.yml` and `.yaml` YAML, anything else plain text. */
export function languageOf(path: string): CodeLanguage {
  const name = path.toLowerCase();
  if (name.endsWith(".md") || name.endsWith(".markdown")) return "markdown";
  if (name.endsWith(".yml") || name.endsWith(".yaml")) return "yaml";
  return "text";
}
