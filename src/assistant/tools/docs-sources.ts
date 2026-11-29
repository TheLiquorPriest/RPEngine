// What the Assistant's docs tools (`docs.ts`) read: RPE's own documents, which the build puts beside the app inside the web app's folder
// (`ui/_docs/rpe/`, the documents of the build it runs; a server of an earlier build copies that folder whole at its Update, and the
// web app's route serves none of it); the harness's own, beside them (`ui/_docs/rph/`, which the build copies from the
// harness package's `docs/`), where definitions, rules, hooks, skills and the files' headers are explained; and, where the setting
// `docs.lumiverseFolder` names Lumiverse's folder, Lumiverse's own user guides and developer docs, read from that folder's files
// (`user-docs/docs` and `developer-docs/docs`). Nothing is read from the network, and nothing of Lumiverse's is copied or kept past the
// time the setting `docs.lumiverseRecheckMinutes` says. It is no family of its own (it exports no `family`).

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FENCE, HEADING, partsOf, type Section, sectionsOf } from "../../shared/docs-rank";

/** RPE's own documents: the folder the build stamps (`RPE_DOCS_DIR`, `ui/_docs/rpe/` beside the app), else the repository's `docs/`. */
export const RPE_DOCS = fileURLToPath(new URL(process.env.RPE_DOCS_DIR ?? "../../../docs/", import.meta.url));

/** The harness's own documents: the folder the build stamps (`RPH_DOCS_DIR`, `ui/_docs/rph/` beside the app), else the harness package's `docs/` in this checkout's `node_modules`. */
export const RPH_DOCS = fileURLToPath(new URL(process.env.RPH_DOCS_DIR ?? "../../../node_modules/rp-harness/docs/", import.meta.url));

/** Where each of Lumiverse's two sets of docs is below its folder. */
const LUMIVERSE_SETS = [
  { source: "lumiverse-user", folder: "user-docs/docs" },
  { source: "lumiverse-developer", folder: "developer-docs/docs" },
] as const;

/** Whose a document is: RPE's, the harness's, or one of Lumiverse's two sets. */
export type DocSource = "rpe" | "harness" | (typeof LUMIVERSE_SETS)[number]["source"];

export const DOC_SOURCES: readonly DocSource[] = ["rpe", "harness", ...LUMIVERSE_SETS.map((s) => s.source)];

/** A document: its name (its source, then its path below that source's folder), its text, and how many lines it has. */
export interface Doc {
  name: string;
  source: DocSource;
  text: string;
  lines: number;
}

/** A section or a part of one, with the document it is in. */
export interface Located extends Section {
  doc: Doc;
  /** The heading trail of the section it is, without the mark of a part. */
  heading: string;
  /** Which part of a long section it is; null where the section is whole. */
  part: number | null;
}

/** Where Lumiverse's docs stand in a read: no folder set, a folder with none of them, or what was read of it. */
export type LumiverseState = { state: "not-set" } | { state: "missing"; folder: string } | { state: "read"; folder: string; user: number; developer: number };

/** Every document that can be searched or read, and its sections, as one corpus. */
export interface Corpus {
  docs: readonly Doc[];
  /** Every section of every document, in the order of the documents, so that one array is ranked as one corpus. */
  sections: readonly Located[];
  lumiverse: LumiverseState;
}

/** The lines of a text: its last break ends a line, it does not begin another. */
function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** The `.md` files below a folder, by their paths from it with `/` between names; none where the folder is not there. */
async function markdownBelow(folder: string): Promise<string[] | null> {
  let names: string[];
  try {
    names = await readdir(folder, { recursive: true });
  } catch {
    return null;
  }
  return names.map((n) => n.split("\\").join("/")).filter((n) => n.endsWith(".md")).sort();
}

/** The documents of one source in `folder`; null where the folder is not there. A file that cannot be read is left out. */
async function readSource(source: DocSource, folder: string): Promise<Doc[] | null> {
  const names = await markdownBelow(folder);
  if (names === null) return null;
  const docs: Doc[] = [];
  for (const name of names) {
    try {
      const text = await readFile(join(folder, name), "utf8");
      docs.push({ name: `${source}/${name}`, source, text, lines: linesOf(text).length });
    } catch {
      // A file that went between the listing and the read, or cannot be read, is not a document.
    }
  }
  return docs;
}

/** The sections of documents, each long one cut into parts, in the documents' order. */
function sectionsOfDocs(docs: readonly Doc[]): Located[] {
  return docs.flatMap((doc) =>
    sectionsOf(doc.text).flatMap((section) => {
      const parts = partsOf(section);
      return parts.map((p, i): Located => ({ ...p, doc, heading: section.title, part: parts.length > 1 ? i + 1 : null }));
    }),
  );
}

/** Reads RPE's and the harness's docs once and Lumiverse's again when the time they are kept has passed. */
export class DocsCorpus {
  #rpe: Promise<{ docs: Doc[]; sections: Located[] }> | null = null;
  /** Each folder's read: when it was made, and the corpus it gave, whose sections array is the one ranked. */
  readonly #lumiverse = new Map<string, { at: number; corpus: Corpus }>();

  constructor(
    private readonly rpe: string,
    private readonly harness: string,
  ) {}

  /** RPE's own docs and the harness's, read on the first call and kept: they are those of the build that runs. */
  #own(): Promise<{ docs: Doc[]; sections: Located[] }> {
    this.#rpe ??= Promise.all([readSource("rpe", this.rpe), readSource("harness", this.harness)]).then(([rpe, harness]) => {
      const docs = [...(rpe ?? []), ...(harness ?? [])];
      return { docs, sections: sectionsOfDocs(docs) };
    });
    return this.#rpe;
  }

  /**
   * The corpus: RPE's docs and the harness's, and, where `folder` names Lumiverse's folder, Lumiverse's, as they were read `keptMs` milliseconds ago at
   * most (read at every call where `keptMs` is 0).
   */
  async load(folder: string, keptMs: number, now: number): Promise<Corpus> {
    const own = await this.#own();
    const named = folder.trim();
    if (named === "") return { docs: own.docs, sections: own.sections, lumiverse: { state: "not-set" } };
    const kept = this.#lumiverse.get(named);
    if (kept !== undefined && keptMs > 0 && now - kept.at < keptMs) return kept.corpus;
    const [user, developer] = [await readSource("lumiverse-user", join(named, LUMIVERSE_SETS[0].folder)), await readSource("lumiverse-developer", join(named, LUMIVERSE_SETS[1].folder))];
    const more = [...(user ?? []), ...(developer ?? [])];
    const corpus: Corpus =
      user === null && developer === null
        ? { docs: own.docs, sections: own.sections, lumiverse: { state: "missing", folder: named } }
        : { docs: [...own.docs, ...more], sections: [...own.sections, ...sectionsOfDocs(more)], lumiverse: { state: "read", folder: named, user: user?.length ?? 0, developer: developer?.length ?? 0 } };
    this.#lumiverse.set(named, { at: now, corpus });
    return corpus;
  }
}

/** The corpus the tools of this process read. */
export const DOCS_CORPUS = new DocsCorpus(RPE_DOCS, RPH_DOCS);

/** One heading of a document: its trail (as a section's title has it), its own words, its depth and the line it is on. */
export interface Heading {
  trail: string;
  leaf: string;
  depth: number;
  /** Its line in the document, counted from 1. */
  line: number;
  /** The last line of its section, subsections included, counted from 1. */
  last: number;
}

/** The headings of a document (`#` to `####`, outside code fences), in order, each with where its section ends. */
export function headingsOf(doc: Doc): Heading[] {
  const found: Heading[] = [];
  const trail: string[] = [];
  let fenced = false;
  const lines = linesOf(doc.text);
  lines.forEach((line, i) => {
    if (FENCE.test(line)) fenced = !fenced;
    const heading = fenced ? null : HEADING.exec(line);
    if (heading === null) return;
    const depth = (heading[1] ?? "#").length;
    trail.length = depth - 1;
    for (let k = 0; k < depth - 1; k++) trail[k] ??= "";
    const leaf = (heading[2] ?? "").trim();
    trail[depth - 1] = leaf;
    found.push({ trail: trail.filter((t) => t !== "").join(" › "), leaf, depth, line: i + 1, last: lines.length });
  });
  // A section runs to the line before the next heading of its depth or a shallower one.
  found.forEach((h, i) => {
    const next = found.slice(i + 1).find((n) => n.depth <= h.depth);
    if (next !== undefined) h.last = next.line - 1;
    // The blank lines that part it from the next are no part of it.
    while (h.last > h.line && (lines[h.last - 1] ?? "").trim() === "") h.last--;
  });
  return found;
}

/** The lines of a document, by number from 1. */
export function docLines(doc: Doc): string[] {
  return linesOf(doc.text);
}
