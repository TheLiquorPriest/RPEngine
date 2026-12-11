// How a lookup ranks the sections of markdown documents, for the command line's `lre_docs` (`src/cli/texts.ts`) and the Assistant's
// `docs_search` (`src/assistant/tools/docs.ts`): a document is split at its headings into sections (long ones into parts), and the
// sections are ranked by BM25 (a heading's words count three times their weight in the body, stopwords are dropped, words are lightly
// stemmed, and ids such as `due_day` are kept whole). Pure: it reads no file and calls nothing.
//
// Evaluated against Pi's tool-name ranker (`rankDocuments` / `SearchDocument` exported via `rp-harness/pi` from `@earendil-works/pi-durable/search`,
// task 4.102) and retained by design: `rankDocuments` (1) splits dotted and underscored identifiers like `due_day` into separate words,
// (2) stems only plurals rather than `-ing`/`-ed` verbs (`billing` vs `bills`), (3) retains question words (`when`, `does`, `how`) under
// coverage-first sorting so queries like `"when does a loan start billing"` rank a partial body match above `"When a loan bills"`, and
// (4) returns tool-name strings only, discarding WeakMap corpus indexing and real numeric BM25 scores required by `docs_search`.

/** One section of a document: its heading trail, the heading's depth, its body, and where its body is in the document. */
export interface Section {
  /** The heading trail: "Economy pack (`economy`) › Kinds › `account`: Account". */
  title: string;
  /** The heading's own depth (1 for `#`). */
  depth: number;
  body: string;
  /** The first and the last line of the body in the document, counted from 1; absent for a section made by hand. */
  from?: number;
  to?: number;
}

/** A section longer than this is looked up in parts of about this size, cut at paragraph breaks. */
const PART = 4000;

/** A heading of the depths a document is split at: `#` to `####`. */
export const HEADING = /^(#{1,4})\s+(.*)$/;

/** Whether a line opens or closes a code fence. */
export const FENCE = /^\s*```/;

/** Splits markdown at its headings (outside code fences) into sections with their heading trail. */
export function sectionsOf(markdown: string): Section[] {
  const out: Section[] = [];
  const trail: string[] = [];
  let depth = 0;
  let body: string[] = [];
  /** The line the body's first line is. */
  let first = 1;
  let fenced = false;
  const flush = (): void => {
    const text = body.join("\n").trim();
    if (trail.length > 0 && text !== "") {
      const from = first + body.findIndex((l) => l.trim() !== "");
      out.push({ title: trail.filter((t) => t !== "").join(" › "), depth, body: text, from, to: from + text.split("\n").length - 1 });
    }
    body = [];
  };
  let at = 0;
  for (const line of markdown.split("\n")) {
    at++;
    if (FENCE.test(line)) fenced = !fenced;
    const heading = fenced ? null : HEADING.exec(line);
    if (heading) {
      flush();
      depth = (heading[1] ?? "#").length;
      trail.length = depth - 1;
      for (let i = 0; i < depth - 1; i++) trail[i] ??= "";
      trail[depth - 1] = (heading[2] ?? "").trim();
      first = at + 1;
    } else body.push(line);
  }
  flush();
  return out;
}

/** A long section as parts of about PART characters, each cut where a paragraph ends outside a code fence. */
export function partsOf(section: Section): Section[] {
  if (section.body.length <= PART) return [section];
  const parts: Section[] = [];
  let lines: string[] = [];
  /** The place in the section's body the part's first line is. */
  let first = 0;
  let size = 0;
  let fenced = false;
  let at = 0;
  const flush = (): void => {
    const text = lines.join("\n").trim();
    if (text !== "") {
      const lead = lines.findIndex((l) => l.trim() !== "");
      const placed = section.from === undefined ? {} : { from: section.from + first + lead, to: section.from + first + lead + text.split("\n").length - 1 };
      parts.push({ title: `${section.title} (part ${parts.length + 1})`, depth: section.depth, body: text, ...placed });
    }
    lines = [];
    size = 0;
    first = at;
  };
  for (const line of section.body.split("\n")) {
    if (FENCE.test(line)) fenced = !fenced;
    if (!fenced && line.trim() === "" && size >= PART) flush();
    lines.push(line);
    size += line.length + 1;
    at++;
  }
  flush();
  return parts;
}

/** Words that say nothing of what a section is about: a lookup leaves them out. */
const STOPWORDS: Readonly<Record<string, true>> = Object.fromEntries(
  "a about after all an and any are as at be been before being but by can could did do does doing each for from had has have how i if in into is it its me my no nor not of on once only or other our out over own so some such than that the their them then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your".split(" ").map((w) => [w, true]),
);

/** A term: a word, or an id (`due_day`, `economy.people_money`, `lre_gm`) whole. */
const TERM = /[a-z0-9]+(?:[._][a-z0-9]+)*/g;

/** A word's light stem: plurals, -ing and -ed taken off, so "bills", "billing" and "billed" are "bill". */
export function stem(word: string): string {
  if (word.length <= 3 || /[^a-z]/.test(word)) return word;
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(?:ss|x|ch|sh|z)es$/.test(word)) return word.slice(0, -2);
  for (const suffix of ["ing", "ed"]) {
    const base = word.slice(0, -suffix.length);
    // A base with a vowel, so "string" and "speed" stay whole; a doubled last consonant goes ("stopped" is "stop"), but not ll, ss or ff ("billed" is "bill"), nor in a short base ("added" is "add").
    if (word.endsWith(suffix) && !word.endsWith("eed") && base.length >= 3 && /[aeiouy]/.test(base)) return base.length > 3 && /([bdgmnprt])\1$/.test(base) ? base.slice(0, -1) : base;
  }
  return word.endsWith("s") && !/(?:ss|us|is)$/.test(word) ? word.slice(0, -1) : word;
}

/** A text's terms, in order: lowercased, stopwords and one-letter words left out, words stemmed and ids whole. */
export function termsOf(text: string): string[] {
  const out: string[] = [];
  for (const [term] of text.toLowerCase().matchAll(TERM)) {
    if (term.length < 2 || Object.hasOwn(STOPWORDS, term)) continue;
    out.push(/[._]/.test(term) ? term : stem(term));
  }
  return out;
}

/** How much a word of a section's heading trail counts, against one of its body. */
const TITLE_WEIGHT = 3;
/** BM25's saturation and length normalization, at their usual values. */
const K1 = 1.2;
const B = 0.75;

interface Index {
  /** Per section, each term's weighted count and the section's weighted length. */
  docs: { tf: Map<string, number>; length: number }[];
  /** How many sections hold each term. */
  df: Map<string, number>;
  average: number;
}

/** Each corpus's index, made on its first lookup. */
const indexes = new WeakMap<readonly Section[], Index>();

function indexOf(sections: readonly Section[]): Index {
  const known = indexes.get(sections);
  if (known) return known;
  const df = new Map<string, number>();
  let total = 0;
  const docs = sections.map((s) => {
    const tf = new Map<string, number>();
    const title = termsOf(s.title);
    const body = termsOf(s.body);
    for (const t of title) tf.set(t, (tf.get(t) ?? 0) + TITLE_WEIGHT);
    for (const t of body) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    const length = TITLE_WEIGHT * title.length + body.length;
    total += length;
    return { tf, length };
  });
  const index: Index = { docs, df, average: docs.length > 0 ? total / docs.length : 0 };
  indexes.set(sections, index);
  return index;
}

/** A section a query matched, with its BM25 score. */
export interface Ranked<T extends Section> {
  section: T;
  score: number;
}

/**
 * The sections that match the query by BM25, best first (ties in the corpus's order); none where the query holds no word that counts
 * (two letters or more, and not only words such as "the" or "how"). The corpus's index is made on its first lookup and kept for the
 * array given, so pass the same array to ask of the same corpus again.
 */
export function rank<T extends Section>(sections: readonly T[], query: string): Ranked<T>[] {
  const words = [...new Set(termsOf(query))];
  if (words.length === 0) return [];
  const { docs, df, average } = indexOf(sections);
  const idf = words.map((w) => {
    const n = df.get(w) ?? 0;
    return Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
  });
  const ranked: { section: T; score: number; i: number }[] = [];
  docs.forEach((d, i) => {
    let score = 0;
    words.forEach((w, k) => {
      const tf = d.tf.get(w) ?? 0;
      if (tf > 0) score += ((idf[k] ?? 0) * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * d.length) / (average || 1)));
    });
    const section = sections[i];
    if (score > 0 && section !== undefined) ranked.push({ section, score, i });
  });
  return ranked.sort((a, b) => b.score - a.score || a.i - b.i).map(({ section, score }) => ({ section, score }));
}
