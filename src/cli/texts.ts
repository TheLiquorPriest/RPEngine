// The texts an agent looks things up in, bundled into dist/lumirpengine.js as strings: the agent
// guide (docs/AGENT-GUIDE.md) and the engine's docs. A lookup ranks sections by BM25 (titles count
// three times their words, stopwords dropped, words lightly stemmed, ids such as `due_day` kept
// whole), with long sections cut into parts first, so a match deep in DESIGN.md comes back as the
// paragraphs around it, not as the section's start.

import guideText from "../../docs/AGENT-GUIDE.md" with { type: "text" };
import designText from "../../docs/DESIGN.md" with { type: "text" };
import expressionsText from "../../docs/EXPRESSIONS.md" with { type: "text" };
import mcpText from "../../docs/MCP.md" with { type: "text" };
import recipesText from "../../docs/RECIPES.md" with { type: "text" };
import referenceText from "../../docs/REFERENCE.md" with { type: "text" };
import userGuideText from "../../docs/USER-GUIDE.md" with { type: "text" };
import { partsOf, rank, type Section, sectionsOf, termsOf } from "../shared/docs-rank";
import { hasOwn } from "../shared/json";
import { ANSWER_LIMIT, BODY_LIMIT, count } from "./read";

export const GUIDE = guideText;

// What a lookup is made of lives in `src/shared/docs-rank.ts`, which the Assistant's docs tools rank with too.
export { type Section, stem, termsOf, sectionsOf } from "../shared/docs-rank";

/** The docs `lre_docs` searches, by the name it takes. */
export const DOCS: Readonly<Record<string, { file: string; text: string }>> = {
  reference: { file: "REFERENCE.md", text: referenceText },
  expressions: { file: "EXPRESSIONS.md", text: expressionsText },
  recipes: { file: "RECIPES.md", text: recipesText },
  design: { file: "DESIGN.md", text: designText },
  "user-guide": { file: "USER-GUIDE.md", text: userGuideText },
  "agent-guide": { file: "AGENT-GUIDE.md", text: guideText },
  mcp: { file: "MCP.md", text: mcpText },
};

/** The sections that best match the query by BM25, best first (ties in the corpus's order), each clipped, within `budget` characters in all. */
export function lookup(sections: readonly Section[], query: string, limit = 5, budget = BODY_LIMIT): string {
  const words = [...new Set(termsOf(query))];
  if (words.length === 0) return "Give a few words to look up (two letters or more each, not only words such as \"the\" or \"how\").";
  const scored = rank(sections, query)
    .slice(0, limit)
    .map((r) => r.section);
  if (scored.length === 0) return `Nothing matches "${query}". Try other words, or a kind, field, effect or function name.`;
  const each = Math.floor(budget / scored.length);
  return scored.map((s) => `## ${s.title}\n${s.body.length > each ? `${s.body.slice(0, each)}\n…` : s.body}`).join("\n\n");
}

const guideSections = sectionsOf(guideText);

/** A section with its subsections, as the markdown a topic answers with. */
function render(parts: readonly Section[]): string {
  return parts.map((s) => `${"#".repeat(s.depth)} ${s.title.split(" › ").at(-1) ?? s.title}\n\n${s.body}`).join("\n\n");
}

/** The guide's top-level sections (its title's, then each `##` with what is under it), in order. */
const guideBlocks: { title: string; text: string }[] = [];
{
  let open: Section[] = [];
  const close = (): void => {
    const head = open[0];
    if (head) guideBlocks.push({ title: head.title.split(" › ").at(-1) ?? head.title, text: render(open) });
    open = [];
  };
  for (const s of guideSections) {
    if (s.depth <= 2) close();
    open.push(s);
  }
  close();
}
const docSections: Record<string, Section[]> = Object.fromEntries(Object.entries(DOCS).map(([name, d]) => [name, sectionsOf(d.text).flatMap(partsOf).map((s) => ({ ...s, title: `${d.file} › ${s.title}` }))]));
/** Every doc's sections, one corpus, so its index is made once. */
const allSections: readonly Section[] = Object.values(docSections).flat();

/**
 * Sections the guide's first answer always holds, whatever their size: how a world is built and
 * worked on, the people and their minds (where secrets leak), and the checks before a commit.
 */
const GUIDE_KEPT: Readonly<Record<string, true>> = { "The world model": true, "How to work on a user's world": true, People: true, "Character minds": true, "Before you commit": true };

/**
 * The agent guide. Without a topic: the whole guide when it fits one answer; else all of it but its
 * largest sections that aren't kept, which are the most particular (Money), named so a second call
 * can read them. A topic that names a heading returns that section with its subsections; any other
 * is looked up.
 */
export function guide(topic?: string, answerLimit: number | null = ANSWER_LIMIT): string {
  const limit = answerLimit === null ? Number.POSITIVE_INFINITY : answerLimit;
  const wanted = (topic ?? "").trim().toLowerCase();
  if (wanted === "") {
    if (guideText.length <= limit) return guideText;
    const out = new Set<number>();
    // Room for the closing note that names what was left out.
    let size = guideBlocks.reduce((n, b) => n + b.text.length + 2, 400);
    const optional = guideBlocks.flatMap((b, i) => (hasOwn(GUIDE_KEPT, b.title) ? [] : [i]));
    for (const i of optional.sort((a, b) => (guideBlocks[b]?.text.length ?? 0) - (guideBlocks[a]?.text.length ?? 0))) {
      if (size <= limit) break;
      out.add(i);
      size -= (guideBlocks[i]?.text.length ?? 0) + 2;
    }
    const left = guideBlocks.filter((_, i) => out.has(i)).map((b) => `"${b.title}" (${count(b.text.length, "character")})`);
    return `${guideBlocks
      .filter((_, i) => !out.has(i))
      .map((b) => b.text)
      .join("\n\n")}\n\n(Left out so the rest fits one answer; read each with topic when the work needs it: ${left.join(", ")}.)`;
  }
  const at = guideSections.findIndex((s) => (s.title.split(" › ").at(-1) ?? "").toLowerCase() === wanted);
  const head = guideSections[at];
  if (head) {
    const parts = [head];
    for (const s of guideSections.slice(at + 1)) {
      if (s.depth <= head.depth) break;
      parts.push(s);
    }
    const text = render(parts);
    if (text.length <= limit) return text;
  }
  return lookup(guideSections, wanted, 4, answerLimit === null ? Number.POSITIVE_INFINITY : undefined);
}

/** A lookup in the bundled docs, all of them or the one named. */
export function docs(query: string, doc?: string, bodyLimit = BODY_LIMIT): string {
  if (doc !== undefined && !hasOwn(docSections, doc)) return `There is no doc "${doc}". The docs: ${Object.keys(DOCS).join(", ")}.`;
  const sections = doc === undefined ? allSections : (docSections[doc] ?? []);
  return lookup(sections, query, 5, bodyLimit);
}
