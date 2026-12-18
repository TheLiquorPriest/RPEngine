// The Assistant's `docs` family: RPE's own shipped documents (`docs/`, beside the app), the harness's (`docs-harness/`, beside them), and,
// where the setting `docs.lumiverseFolder` names Lumiverse's folder, Lumiverse's user guides and developer docs, read from the files
// there (`docs-sources.ts`). docs_search ranks the
// sections of all of them by BM25, as the command line's `lre_docs` does (`src/shared/docs-rank.ts`), and names each hit by its document
// and heading; docs_read reads a document, or one section of it by heading, a page at a time. Both are local: nothing is read from the
// network, and where Lumiverse's folder is not set the answer says so. Every tool here only reads.

import type { JsonObject } from "rp-harness/contracts";
import { oneOf, type Reply, TEXT, WHOLE } from "../../iface/kit";
import { rank, termsOf } from "../../shared/docs-rank";
import type { AssistantCall, AssistantFamily } from "../kit";
import { plain } from "../plain";
import { type Corpus, DOC_SOURCES, DOCS_CORPUS, type Doc, docLines, type Heading, headingsOf } from "./docs-sources";
import { textOf, wholeOf } from "./yourfiles-support";

/** The corpus as this call's settings read it. */
async function corpusOf(call: AssistantCall): Promise<Corpus> {
  return await DOCS_CORPUS.load(call.settings.lumiverseFolder, call.settings.lumiverseRecheckMinutes * 60_000, call.deps.app.now());
}

/** What was searched or listed, by whose it is. */
function countsOf(corpus: Corpus): JsonObject {
  const of = (source: string): number => corpus.docs.filter((d) => d.source === source).length;
  return { rpe: of("rpe"), harness: of("harness"), lumiverseUser: of("lumiverse-user"), lumiverseDeveloper: of("lumiverse-developer") };
}

/** Where Lumiverse's docs stand, as data. */
function lumiverseOf(corpus: Corpus): JsonObject {
  const { lumiverse } = corpus;
  return lumiverse.state === "not-set" ? { state: lumiverse.state } : { ...lumiverse };
}

/** Says, after the answer, that Lumiverse's docs were not read: no folder is set, or the folder holds none. Nothing where they were read. */
function noting(reply: Reply, corpus: Corpus): Reply {
  const { lumiverse } = corpus;
  if (lumiverse.state === "not-set") return reply.line("docs_lumiverse_not_set");
  if (lumiverse.state === "missing") return reply.line("docs_lumiverse_missing", { folder: lumiverse.folder });
  return reply;
}

/** The document a name means: the name whole, else one that ends with it (in any case) where only one does. */
function docNamed(corpus: Corpus, asked: string): { doc: Doc } | { candidates: string[] } {
  const wanted = asked.trim().toLowerCase();
  const whole = corpus.docs.find((d) => d.name.toLowerCase() === wanted);
  if (whole !== undefined) return { doc: whole };
  const ends = corpus.docs.filter((d) => d.name.toLowerCase().endsWith(`/${wanted}`));
  const only = ends[0];
  return ends.length === 1 && only !== undefined ? { doc: only } : { candidates: ends.map((d) => d.name) };
}

/** The heading a name means: the whole trail, else the heading's own words, in any case; the first where more than one has them. */
function headingNamed(headings: readonly Heading[], asked: string): { found: Heading; same: number } | null {
  const wanted = asked.trim().replace(/^#+\s*/, "").toLowerCase();
  for (const of of [(h: Heading) => h.trail.toLowerCase(), (h: Heading) => h.leaf.toLowerCase()]) {
    const found = headings.filter((h) => of(h) === wanted);
    const first = found[0];
    if (first !== undefined) return { found: first, same: found.length };
  }
  return null;
}

export const family: AssistantFamily = {
  name: "docs",
  tools: [
    {
      name: "docs_search",
      tier: "read",
      replay: "safe",
      properties: { query: TEXT, source: oneOf(DOC_SOURCES), limit: WHOLE },
      required: ["query"],
      example: { query: "tidy now storage" },
      async run(args, call) {
        const corpus = await corpusOf(call);
        const reply = call.reply();
        const query = textOf(args, "query") ?? "";
        if (termsOf(query).length === 0) return noting(reply.line("docs_words_needed").fail(), corpus);
        const source = DOC_SOURCES.find((s) => s === args.source);
        const ranked = rank(corpus.sections, query).filter((r) => source === undefined || r.section.doc.source === source);
        const shown = Math.min(Math.max(1, wholeOf(args, "limit") ?? call.settings.searchHits), call.settings.searchHits);
        const hits = ranked.slice(0, shown).map(({ section, score }) => ({
          doc: section.doc.name,
          source: section.doc.source,
          heading: section.heading,
          part: section.part,
          depth: section.depth,
          from: section.from ?? null,
          to: section.to ?? null,
          score,
          opening: section.body.split("\n")[0] ?? "",
        }));
        const data = plain({ query, source: source ?? null, hits, matched: ranked.length, searched: countsOf(corpus), lumiverse: lumiverseOf(corpus) });
        if (hits.length === 0) return noting(reply.line("docs_none", { query }).data(data), corpus);
        return noting(reply.line("docs_found", { n: hits.length, one: hits.length === 1, matched: ranked.length, more: ranked.length - hits.length }).data(data), corpus);
      },
    },
    {
      name: "docs_read",
      tier: "read",
      replay: "safe",
      properties: { doc: TEXT, heading: TEXT, line: WHOLE, lines: WHOLE },
      required: [],
      example: { doc: "rpe/USER-GUIDE.md", heading: "Storage" },
      async run(args, call) {
        const corpus = await corpusOf(call);
        const reply = call.reply();
        const asked = textOf(args, "doc")?.trim() ?? "";
        // No document named: the documents there are.
        if (asked === "") {
          const docs = corpus.docs.map((d) => ({ doc: d.name, source: d.source, lines: d.lines, bytes: Buffer.byteLength(d.text) }));
          return noting(reply.line("docs_listed", { n: docs.length, ...countsOf(corpus) }).data(plain({ docs, lumiverse: lumiverseOf(corpus) })), corpus);
        }
        const named = docNamed(corpus, asked);
        if (!("doc" in named)) return noting(reply.line(named.candidates.length === 0 ? "docs_no_doc" : "docs_ambiguous", { doc: asked, candidates: named.candidates.join(", ") }).data(plain({ docs: corpus.docs.map((d) => d.name), candidates: named.candidates })).fail(), corpus);
        const { doc } = named;
        const all = docLines(doc);
        // A section by its heading, to the line before the next heading of its depth or a shallower one; else the document whole.
        const wanted = textOf(args, "heading")?.trim() ?? "";
        let start = 1;
        let last = all.length;
        let heading: string | null = null;
        let same = 1;
        if (wanted !== "") {
          const headings = headingsOf(doc);
          const hit = headingNamed(headings, wanted);
          if (hit === null) {
            const near = rank(corpus.sections.filter((s) => s.doc === doc), wanted).slice(0, call.settings.searchHits).map((r) => r.section.heading);
            return reply.line("docs_no_heading", { doc: doc.name, heading: wanted }).data(plain({ doc: doc.name, near: [...new Set(near)] })).fail();
          }
          ({ line: start, last } = hit.found);
          heading = hit.found.trail;
          same = hit.same;
        }
        const of = last - start + 1;
        const from = Math.max(1, wholeOf(args, "line") ?? 1);
        const count = Math.min(Math.max(1, wholeOf(args, "lines") ?? call.settings.readLines), call.settings.readLines);
        if (from > of) return reply.line("docs_past_end", { doc: doc.name, of, from }).data(plain({ doc: doc.name, heading, of })).fail();
        const to = Math.min(of, from + count - 1);
        const text = all.slice(start - 1 + from - 1, start - 1 + to).join("\n");
        const more = to < of;
        return reply
          .line("docs_read", { doc: doc.name, section: heading !== null, heading: heading ?? "", from, to, of, more, next: to + 1, same: same > 1, sameCount: same })
          .data(plain({ doc: doc.name, source: doc.source, heading, start, from, to, of, more, next: more ? to + 1 : null, text }));
      },
    },
  ],
};
