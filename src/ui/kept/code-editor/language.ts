// The editor's languages (item 8): Markdown as `lang-markdown`'s `markdownLanguage` parses it (CommonMark with GFM's tables, task
// lists and strikethrough), with a YAML header where the file opens with one (a `---` line, its YAML, a closing `---` or `...` line)
// parsed as YAML inside it; YAML by `legacy-modes`' stream mode; and plain text. The lean set only: not `markdown()`, which brings
// HTML, CSS and JavaScript along for code blocks and tags.

import { Language, StreamLanguage } from "@codemirror/language";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { yaml } from "@codemirror/legacy-modes/mode/yaml";
import type { Extension } from "@codemirror/state";
import { parseMixed } from "@lezer/common";
import { tags } from "@lezer/highlight";
import type { BlockContext, Line, MarkdownConfig, MarkdownParser } from "@lezer/markdown";
import type { CodeLanguage } from "./types";

/** YAML by its stream mode, whole or as a Markdown file's header. */
export const yamlLanguage = StreamLanguage.define(yaml);

const OPEN = /^---[ \t]*$/;
const CLOSE = /^(?:---|\.\.\.)[ \t]*$/;

/**
 * A YAML header at the very start of a Markdown file (`FrontMatter`): the `---` line that opens it, its YAML (`FrontMatterContent`,
 * parsed as YAML), and the line that closes it; one never closed runs to the end of the file. Taken before a thematic break, so the
 * opening line is not a rule and the header's last line not a heading's underline. (Markdown's own `HeaderMark` is a heading's `#`.)
 */
const yamlHeader: MarkdownConfig = {
  defineNodes: [{ name: "FrontMatter", block: true }, { name: "FrontMatterMark", style: tags.processingInstruction }, { name: "FrontMatterContent" }],
  parseBlock: [
    {
      name: "FrontMatter",
      before: "HorizontalRule",
      parse(cx: BlockContext, line: Line): boolean {
        if (cx.lineStart !== 0 || !OPEN.test(line.text)) return false;
        const children = [cx.elt("FrontMatterMark", 0, line.text.length)];
        const from = line.text.length + 1;
        let to = from;
        let end = line.text.length;
        let closed = false;
        while (cx.nextLine()) {
          if (CLOSE.test(line.text)) {
            if (to > from) children.push(cx.elt("FrontMatterContent", from, to));
            end = cx.lineStart + line.text.length;
            children.push(cx.elt("FrontMatterMark", cx.lineStart, end));
            closed = true;
            cx.nextLine();
            break;
          }
          to = cx.lineStart + line.text.length;
          end = to;
        }
        if (!closed && to > from) children.push(cx.elt("FrontMatterContent", from, to));
        cx.addElement(cx.elt("FrontMatter", 0, end, children));
        return true;
      },
    },
  ],
  wrap: parseMixed((node) => (node.name === "FrontMatterContent" ? { parser: yamlLanguage.parser } : null)),
};

/** Markdown with its YAML header. */
export const markdownWithHeader = new Language(markdownLanguage.data, (markdownLanguage.parser as MarkdownParser).configure(yamlHeader), [], "markdown");

/** The extension that highlights `language`; none for plain text. */
export function languageExtension(language: CodeLanguage): Extension {
  if (language === "markdown") return markdownWithHeader;
  if (language === "yaml") return yamlLanguage;
  return [];
}
