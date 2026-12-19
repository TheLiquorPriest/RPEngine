// The Assistant's `docs` family: a talk of a chat and a talk of no chat are each offered docs_search and docs_read. They search and read
// RPE's own shipped documents, and, where the setting `docs.lumiverseFolder` names Lumiverse's folder, Lumiverse's user guides and
// developer docs from the files there (a folder this test makes, of invented documents); where it is not set the answers say so. Hits
// are best first by BM25, at most `docs.searchHits`; a read is a page of at most `docs.readLines`, which says where to read on; nothing
// is fetched from the network. Every name and text is invented.

import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { partsOf, sectionsOf } from "../../src/shared/docs-rank";
import { openTurnBed, type TurnBed, USER } from "../turn/bed";
import { CHAT } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
const folders: string[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
  for (const f of folders.splice(0)) await rm(f, { recursive: true, force: true });
});

/** Invented docs, laid below `folder` as a code folder lays its user guides and developer docs. */
const DOCS: Record<string, string> = {
  "user-docs/docs/index.md": "---\ntitle: Home\n---\n\n# Lantern guides\n\nWelcome to the guides of the lantern.\n\n## Where to start\n\nLight the lantern, then read the guide on wicks.\n",
  "user-docs/docs/lamps/wicks.md": "# Wicks\n\nA wick burns the oil.\n\n## Trimming a wick\n\nTrim the wick with brass shears before each night.\nA trimmed wick burns clean.\n\n## Replacing a wick\n\nA wick that will not light is replaced.\n",
  "developer-docs/docs/index.md": "# Lantern developer docs\n\nThe lamp interface is read here.\n\n## Oil levels\n\nThe oil endpoint reports the level of the oil in each lamp.\n",
  "developer-docs/docs/api/long.md": "# The long page\n\n## The long section\n\nLine one.\nLine two.\nLine three.\nLine four.\nLine five.\nLine six.\nLine seven.\n\n### Under it\n\nDeeper words.\n\n## After it\n\nOther words.\n",
};

async function lumiverseFolder(docs: Record<string, string> = DOCS): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "rpe-docs-"));
  folders.push(folder);
  for (const [path, text] of Object.entries(docs)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text);
  }
  return folder;
}

async function bed(global = ""): Promise<TurnBed> {
  const b = await openTurnBed({ global, answers: [] });
  beds.push(b);
  return b;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The first data part of an answer, which is an object. */
function held(answer: ToolResult | undefined): JsonObject {
  const first = dataOf(answer)[0];
  if (!isObject(first)) throw new Error("the answer carried no data");
  return first;
}

function hitsOf(answer: ToolResult | undefined): JsonObject[] {
  const hits = held(answer).hits;
  return Array.isArray(hits) ? hits.filter(isObject) : [];
}

const settingsOf = (folder: string, more = ""): string => `docs:\n  lumiverseFolder: ${JSON.stringify(folder)}\n  lumiverseRecheckMinutes: 0\n${more}`;

test("a section's lines are where its body is in the document, and a long one's parts keep theirs", () => {
  const text = "# A\n\nfirst\nsecond\n\n## B\nbody\n";
  expect(sectionsOf(text)).toEqual([
    { title: "A", depth: 1, body: "first\nsecond", from: 3, to: 4 },
    { title: "A › B", depth: 2, body: "body", from: 7, to: 7 },
  ]);
  const long = Array.from({ length: 60 }, (_, i) => `${"word ".repeat(20)}${i}`);
  const [section] = sectionsOf(`# Long\n\n${long.join("\n\n")}\n`);
  expect(section?.from).toBe(3);
  const parts = partsOf(section as never);
  expect(parts.length).toBeGreaterThan(1);
  const doc = `# Long\n\n${long.join("\n\n")}\n`.split("\n");
  for (const p of parts) expect(doc.slice((p.from ?? 0) - 1, p.to).join("\n").trim()).toBe(p.body);
});

test("a talk of a chat and a talk of no chat are each offered the two tools of the docs family, and a turn's run is offered none", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of ["docs_search", "docs_read"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "docs" });
  }
  expect((await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" })).names).not.toContain("docs_search");
});

test("with no Lumiverse folder set, docs_search searches RPE's shipped documents, best first and at most docs.searchHits, and says Lumiverse's were not searched", async () => {
  const b = await bed("docs:\n  searchHits: 3\n");
  const offer = await talkOffer(b, TALK_OF_NONE);
  const answer = await offer.call("docs_search", { query: "storage-prune tidy now" });
  expect(answer?.error).toBeUndefined();
  const hits = hitsOf(answer);
  // Kept apart from the matchers below, which Bun writes into what they are given.
  const first = structuredClone(hits[0]) as JsonObject;
  expect(hits).toHaveLength(3);
  expect(Number(held(answer).matched)).toBeGreaterThan(3);
  expect(held(answer).lumiverse).toEqual({ state: "not-set" });
  expect(held(answer).searched).toMatchObject({ lumiverseUser: 0, lumiverseDeveloper: 0 });
  expect(Number((held(answer).searched as JsonObject).rpe)).toBeGreaterThan(5);
  for (const h of hits) expect(h).toMatchObject({ source: "rpe", doc: expect.stringMatching(/^rpe\/.+\.md$/), heading: expect.any(String), score: expect.any(Number), opening: expect.any(String) });
  const scores = hits.map((h) => Number(h.score));
  expect(scores).toEqual([...scores].sort((a, c) => c - a));
  const lines = linesOf(answer);
  expect(lines[0]).toStartWith(`3 sections of the ${String(held(answer).matched)} that match, best first, ranked by BM25 over each section's heading (its words count three times) and text`);
  expect(lines[0]).toContain(`${Number(held(answer).matched) - 3} more matched than are given`);
  expect(lines[1]).toStartWith("Lumiverse's own docs were not searched: the setting `docs.lumiverseFolder` is not set.");

  // A call may ask for fewer, never for more than the setting gives.
  expect(hitsOf(await offer.call("docs_search", { query: "storage-prune", limit: 1 }))).toHaveLength(1);
  expect(hitsOf(await offer.call("docs_search", { query: "storage-prune", limit: 500 }))).toHaveLength(3);

  // Each hit reads by its document and heading, and the section it names holds what it was found by.
  const read = await offer.call("docs_read", { doc: first.doc as string, heading: first.heading as string });
  expect(read?.error).toBeUndefined();
  const section = held(read);
  expect(section).toMatchObject({ doc: first.doc, source: "rpe", heading: first.heading, from: 1, more: expect.any(Boolean) });
  expect(String(section.text).split("\n")[0]).toMatch(/^#{1,4} /);
  expect(String(section.text).toLowerCase()).toMatch(/prune|storage|tidy/);
});

test("the harness's own documents are searched and read beside RPE's, each hit says which set it is from, and a word only a harness document holds finds it", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  // `PrebuiltWorkerSupervisor` is written in the harness's architecture document, and in no document of RPE's.
  const found = await offer.call("docs_search", { query: "PrebuiltWorkerSupervisor" });
  expect(found?.error).toBeUndefined();
  const hits = hitsOf(found);
  expect(hits.length).toBeGreaterThan(0);
  const first = structuredClone(hits[0]) as JsonObject;
  expect(first).toMatchObject({ doc: "harness/architecture.md", source: "harness" });
  expect(hits.every((h) => h.source === "harness")).toBe(true);
  expect((held(found).searched as JsonObject).harness).toBeGreaterThanOrEqual(4);
  expect(linesOf(found)[0]).toContain("says which set it is from");

  // Narrowed to the harness's set, a question about session clients finds its UI kit.
  const files = await offer.call("docs_search", { query: "Framework-Agnostic Client", source: "harness" });
  expect(hitsOf(files).length).toBeGreaterThan(0);
  expect(hitsOf(files).every((h) => h.source === "harness" && String(h.doc).startsWith("harness/"))).toBe(true);
  expect(hitsOf(files).some((h) => h.doc === "harness/ui-kit.md")).toBe(true);

  // Read by the document and heading the hit names, the section holds the word.
  const read = await offer.call("docs_read", { doc: first.doc as string, heading: first.heading as string });
  expect(read?.error).toBeUndefined();
  expect(held(read)).toMatchObject({ doc: "harness/architecture.md", source: "harness" });
  expect(String(held(read).text)).toContain("PrebuiltWorkerSupervisor");
  // The end of a name does, where only one document ends so.
  expect(held(await offer.call("docs_read", { doc: "architecture.md" })).doc).toBe("harness/architecture.md");
});

test("with Lumiverse's folder set, docs_search ranks its user guides and developer docs with RPE's and names each hit by its document and heading", async () => {
  const folder = await lumiverseFolder();
  const b = await bed(settingsOf(folder));
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const wick = await offer.call("docs_search", { query: "trimming a wick with brass shears" });
  expect(wick?.error).toBeUndefined();
  expect(hitsOf(wick)[0]).toMatchObject({ doc: "lumiverse-user/lamps/wicks.md", source: "lumiverse-user", heading: "Wicks › Trimming a wick", part: null, depth: 2, from: 7, to: 8, opening: "Trim the wick with brass shears before each night." });
  expect(held(wick).lumiverse).toEqual({ state: "read", folder, user: 2, developer: 2 });
  expect(held(wick).searched).toMatchObject({ lumiverseUser: 2, lumiverseDeveloper: 2 });
  // Read: nothing is said of Lumiverse's docs not being searched.
  expect(linesOf(wick)).toHaveLength(1);

  const oil = await offer.call("docs_search", { query: "oil levels in each lamp", source: "lumiverse-developer" });
  expect(hitsOf(oil)[0]).toMatchObject({ doc: "lumiverse-developer/index.md", heading: "Lantern developer docs › Oil levels" });
  expect(hitsOf(oil).every((h) => h.source === "lumiverse-developer")).toBe(true);
  expect(held(oil).source).toBe("lumiverse-developer");

  // Words that count for nothing say so, and nothing was searched.
  const nothing = await offer.call("docs_search", { query: "the how" });
  expect(nothing?.error).toBe(true);
  expect(linesOf(nothing)).toEqual(['Give a few words to look for: two letters or more each, and not only words such as "the" or "how". Nothing was searched.']);
  const none = await offer.call("docs_search", { query: "zzxqvv" });
  expect(linesOf(none)).toEqual(['No section of the documents searched matches "zzxqvv". Try other words, or a name as the documents write it.']);
});

test("docs_read reads a document, or a section of it by its heading with the sections under it, a page at a time of at most docs.readLines, and says where to read on", async () => {
  const folder = await lumiverseFolder();
  const b = await bed(settingsOf(folder, "  readLines: 4\n"));
  const offer = await talkOffer(b, TALK_OF_NONE);

  const listed = await offer.call("docs_read");
  expect(linesOf(listed)[0]).toMatch(/^\d+ documents: \d+ of RPE's, \d+ of the harness's, 2 of Lumiverse's user guides and 2 of its developer docs\./);
  const docs = held(listed).docs as JsonObject[];
  expect(docs.map((d) => d.doc)).toEqual(expect.arrayContaining(["rpe/USER-GUIDE.md", "harness/ui-kit.md", "lumiverse-user/index.md", "lumiverse-user/lamps/wicks.md", "lumiverse-developer/api/long.md"]));
  expect(docs.find((d) => d.doc === "lumiverse-user/lamps/wicks.md")).toEqual({ doc: "lumiverse-user/lamps/wicks.md", source: "lumiverse-user", lines: 12, bytes: DOCS["user-docs/docs/lamps/wicks.md"]?.length });

  // A section by its leaf or its whole trail, in any case, with what is under it: the lines from its heading to the next heading as shallow.
  for (const heading of ["The long section", "the long page › the long section", "## The long section"]) {
    const page = await offer.call("docs_read", { doc: "lumiverse-developer/api/long.md", heading });
    expect(held(page)).toMatchObject({ doc: "lumiverse-developer/api/long.md", heading: "The long page › The long section", start: 3, from: 1, to: 4, of: 13, more: true, next: 5, text: "## The long section\n\nLine one.\nLine two." });
    expect(linesOf(page)).toEqual(["lumiverse-developer/api/long.md, the section The long page › The long section: lines 1 to 4 of 13; read on from line 5."]);
  }
  // Read on from where a page stops, a call asking for more than the setting gives is given the setting's four lines, to the end of the
  // section: what is under it is in, the next section of its depth is not.
  const second = held(await offer.call("docs_read", { doc: "api/long.md", heading: "The long section", line: 5, lines: 100 }));
  expect(second).toMatchObject({ from: 5, to: 8, of: 13, more: true, next: 9, text: "Line three.\nLine four.\nLine five.\nLine six." });
  const third = held(await offer.call("docs_read", { doc: "api/long.md", heading: "The long section", line: 9 }));
  expect(third).toMatchObject({ from: 9, to: 12, more: true, next: 13, text: "Line seven.\n\n### Under it\n" });
  const last = held(await offer.call("docs_read", { doc: "api/long.md", heading: "The long section", line: 13 }));
  expect(last).toMatchObject({ from: 13, to: 13, of: 13, more: false, next: null, text: "Deeper words." });
  // A section under it is read by its own heading, and goes no further than it.
  const under = held(await offer.call("docs_read", { doc: "api/long.md", heading: "Under it" }));
  expect(under).toMatchObject({ heading: "The long page › The long section › Under it", text: "### Under it\n\nDeeper words.", of: 3 });

  // The whole document, a page at a time.
  const whole = held(await offer.call("docs_read", { doc: "lumiverse-user/lamps/wicks.md" }));
  expect(whole).toMatchObject({ heading: null, start: 1, from: 1, to: 4, of: 12, more: true, text: "# Wicks\n\nA wick burns the oil.\n" });
});

test("docs_read answers a name that means no document, or more than one, and a heading the document has not, in words, with what comes nearest", async () => {
  const folder = await lumiverseFolder();
  const b = await bed(settingsOf(folder));
  const offer = await talkOffer(b, TALK_OF_NONE);

  const none = await offer.call("docs_read", { doc: "no-such.md" });
  expect(none?.error).toBe(true);
  expect(linesOf(none)).toEqual(["No document is named no-such.md. The data lists the documents there are, by the names docs_read takes."]);
  expect(held(none).docs).toEqual(expect.arrayContaining(["lumiverse-user/index.md"]));

  const both = await offer.call("docs_read", { doc: "index.md" });
  expect(both?.error).toBe(true);
  expect(linesOf(both)).toEqual(["More than one document ends with index.md: lumiverse-user/index.md, lumiverse-developer/index.md. Name one of them whole."]);

  const heading = await offer.call("docs_read", { doc: "lumiverse-user/lamps/wicks.md", heading: "Trimming wicks" });
  expect(heading?.error).toBe(true);
  expect(linesOf(heading)).toEqual(["lumiverse-user/lamps/wicks.md has no heading Trimming wicks. The data gives the headings of it that come nearest."]);
  expect(held(heading).near).toEqual(["Wicks › Trimming a wick", "Wicks › Replacing a wick", "Wicks"]);

  const past = await offer.call("docs_read", { doc: "lumiverse-user/lamps/wicks.md", line: 99 });
  expect(past?.error).toBe(true);
  expect(linesOf(past)).toEqual(["lumiverse-user/lamps/wicks.md has 12 lines to read, and line 99 is past them."]);
});

/** Runs `work` with the network refused to it: a fetch is counted and made to fail, so a tool that fetches fails its test. */
async function offline<T>(work: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (() => {
    fetched++;
    throw new Error("a docs tool fetched from the network");
  }) as unknown as typeof fetch;
  try {
    return await work();
  } finally {
    globalThis.fetch = real;
    expect(fetched).toBe(0);
  }
}

test("Lumiverse's docs are read again after docs.lumiverseRecheckMinutes, and each search at 0; a folder with none of them is said so; nothing is fetched from the network", async () => {
  const folder = await lumiverseFolder();
  const kept = await talkOffer(await bed(`docs:\n  lumiverseFolder: ${JSON.stringify(folder)}\n  lumiverseRecheckMinutes: 10\n`), TALK_OF_NONE);
  const fresh = await talkOffer(await bed(settingsOf(folder)), TALK_OF_NONE);
  const absent = join(folder, "nothing-here");
  const empty = await talkOffer(await bed(settingsOf(absent)), TALK_OF_NONE);

  await offline(async () => {
    expect(hitsOf(await kept.call("docs_search", { query: "wick shears", source: "lumiverse-user" }))).not.toHaveLength(0);
    await writeFile(join(folder, "user-docs/docs/kiln.md"), "# The kiln\n\nThe kiln fires the glaze at night.\n");
    // Kept: the folder is not read again yet.
    expect(hitsOf(await kept.call("docs_search", { query: "kiln glaze", source: "lumiverse-user" }))).toHaveLength(0);
    expect(((held(await kept.call("docs_read", {})).docs as JsonObject[]).map((d) => d.doc))).not.toContain("lumiverse-user/kiln.md");

    // Read at every search where it is kept for 0 minutes: the new document is found at once.
    const found = await fresh.call("docs_search", { query: "kiln glaze", source: "lumiverse-user" });
    expect(hitsOf(found)[0]).toMatchObject({ doc: "lumiverse-user/kiln.md", heading: "The kiln" });

    // A folder that holds none of Lumiverse's docs: said, and RPE's are searched all the same.
    const missing = await empty.call("docs_search", { query: "storage-prune" });
    expect(hitsOf(missing).length).toBeGreaterThan(0);
    expect(linesOf(missing)[1]).toBe(`Lumiverse's own docs were not searched: the setting \`docs.lumiverseFolder\` names ${absent}, which holds no user-docs/docs and no developer-docs/docs.`);
    expect(held(missing).lumiverse).toEqual({ state: "missing", folder: absent });
  });
});
