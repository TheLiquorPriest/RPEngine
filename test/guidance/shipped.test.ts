// The shipped guidance is the product's behaviour, and a user edits it. RPH's own loader is run over the
// set as RPE lays it (RPH's `guidance/` first, RPE's over it, `chat-defaults/` at the root; `set.ts`),
// so what is found here is what an agent is given. Each check names a way the set can depart from
// Appendix E and D.2, and is shown to fail on a scratch copy of the set that breaks it. Words are the
// next test file's (`texts.test.ts`); this one is the form, the files present, the rules in force, and
// who reads what.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { basename } from "node:path";
import { changed, type LoaderGuidance, openSet, type OpenSet, shippedTexts, split } from "./set";
import { DREAM, REFLECT, RECALL, REMEMBER } from "../../src/cast/memories";
import { MIND_SET, RELATE } from "../../src/cast/own";
import { SELF_READ } from "../../src/cast/self-read";
import { LORE_INDEX_WRITE } from "../../src/lore/tools";
import { HOME_FILES, REMINDERS } from "./homes";

/** Appendix E, file by file, as the shipped level holds them (E.1 to E.6). */
const APPENDIX_E: readonly string[] = [
  // E.1 and E.2
  "ALL-AGENTS.md",
  ".rules/consent.md",
  ".agents/author.md",
  "TURN.md",
  "WRITING.md",
  "SIMULATION.md",
  "WORLD.md",
  "workflows/swipe.md",
  "workflows/delete.md",
  "PRESET.md",
  // Plan 3.2.2.4 §2.1.3: the turn's workflows, the five the Author chooses and those its briefing is handed for a situation.
  ...["line", "scene", "production", "skip", "ruling", "edited", "earlier", "unplayed", "continue", "impersonate", "group", "request", "prefill", "migrated", "no-premise", "base-older", "growth"].map((name) => `workflows/${name}.md`),
  ".rules/perceptions.md",
  // E.3: in force, then the examples
  ".rules/perceptions-owed.md",
  ".rules/perceptions-missing.md",
  ".rules/memory-owed.md",
  ".rules/memory-late.md",
  ".rules/memory-scene-end.md",
  ".rules/dream-due.md",
  ".rules/unsourced.md",
  ".rules/engine-silent.md",
  ".rules/intent-owed.md",
  ".rules/intent-owed-end.md",
  ".rules/press-owed.md",
  ".rules/growth-waiting.md",
  ".rules/reply-missing.md",
  ".rules/history-leaving.md",
  ".rules/save-before-compaction.md",
  ".rules/examples/no-player-voice.md",
  ".rules/examples/banned-phrases.md",
  ".rules/examples/memory-nudge.md",
  ".rules/examples/scene-too-long.md",
  // E.4
  ".agents/gm.md",
  ".agents/character.md",
  ".agents/narrator.md",
  ".agents/keeper.md",
  ".agents/historian.md",
  ".agents/indexer.md",
  ".agents/mapper.md",
  ".agents/assistant.md",
  // Plan 3.2.2.4 §2.1.1: the company's four
  ...["gm-assistant", "director", "editor", "ensemble"].map((name) => `.agents/${name}.md`),
  // E.5
  ...["outline", "campfire", "long-input", "scene-end", "chapter-pass", "bootstrap", "casting", "lore-proposals", "places-and-maps", "economy", "items-and-wardrobe", "vehicles", "ruleset-and-sheets", "combat", "quests", "time", "groups"].map((name) => `.skills/${name}/SKILL.md`),
  // The craft skills adapted from story-skills.
  ...["scene-craft", "player-agency", "continuity", "story-arcs", "theme", "genre", "prose-craft", "voice", "verse", "research", "worldbuilding", "premise"].map((name) => `.skills/${name}/SKILL.md`),
  // The Assistant's own skills.
  ...["rpe-bootstrap", "rpe-files", "rpe-rules-hooks", "rpe-characters", "rpe-build", "rpe-tuning", "rpe-lore-import"].map((name) => `.skills/${name}/SKILL.md`),
  // E.6
  ...["reply-contract", "prompt-frame", "briefing", "world-state", "lore-map", "delegate-brief", "question", "compaction", "continue-after-rule", "carried", "progress", "notices", "judge", "engine-answers"].map((name) => `.prompts/${name}.md`),
];

/** The rules in force at the shipped level (E.1, E.2, E.3): the two for the agents, the reminders, the three of build 3.2.1.3 that put a skill before an agent (combat before the GM in a fight, vehicles before it while someone is aboard, verse before the Author whose brief asks for it), the consent rule as the Assistant and a character have it, and the four of the window and the skills: the Author's window trimmed as its turn begins (`window-open`) and kept clear of answers (`window-heavy`), the window of the agents that work for it (`window-working`), and the skills read against a turn (`skills-due`) or against a task (`skills-at-start`); and the one that puts the teller's writing guidance before a character's or an ensemble's session, at hand (`style-at-hand`). */
const IN_FORCE = ["consent", "perceptions", "perceptions-owed", "perceptions-missing", "memory-owed", "memory-late", "memory-scene-end", "dream-due", "unsourced", "engine-silent", "intent-owed", "intent-owed-end", "press-owed", "growth-waiting", "reply-missing", "history-leaving", "window-heavy", "save-before-compaction", "fight-open", "aboard", "verse-in-brief", "assistant/consent", "character/consent", "window-open", "window-working", "skills-due", "skills-at-start", "style-at-hand", "base-lacking", "group-lacking", "history-owed"];

/** The examples the build added beyond E.3's four, for the owner's approval: two on the Author's record of a turn, one on what is left of its limits. */
const BUILD_EXAMPLES = [".rules/examples/intent-missing.md", ".rules/examples/turn-unrecorded.md", ".rules/examples/limits-left.md"];

const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** The definitions told what of `ALL-AGENTS.md` they need in their own body, in their own terms, and so not reading it: the Assistant (item 3), who serves the user outside the story, and a character (item 6), who is a person in it, as is each person of an ensemble's group. */
const OWN_TERMS = ["assistant", "character", "ensemble"];

/** What a definition holds of its own tools besides `skill_load`, which only brings a skill to mind, `window`, which acts on nothing but what its own agent carries, and `ask_author`, which only asks: the narrator holds those three alone, and reads the files of the agents that act no more than before it held them. */
const acting = (tools: readonly string[]): boolean => tools.some((tool) => tool !== "skill_load" && tool !== "window" && tool !== "ask_author");

/**
 * The header fields of a prompt part or a tool file that something reads besides a template of the file's
 * own: its description and format; a tool's `arguments`, `doing` (what a person is told it is doing, in RPH's progress line) and `leaves_out` (the arguments its readers are not handed); a lines part's `lines` and `keys` (RPE's words for a state line); and the fields code reads
 * of one part by name (RPH's judge reads `yes`, its briefing `record`, its prompt map `views`, its turn the
 * reply contract's `tags` and `intent_file`; RPE's briefing `on_stage_views`).
 */
const READ_BY_CODE: Record<string, true> = { description: true, format: true, arguments: true, doing: true, leaves_out: true, lines: true, keys: true, yes: true, record: true, views: true, tags: true, intent_file: true, on_stage_views: true };

/** The definitions' names, in the order E.4 lists them. */
const AGENTS = ["author", "gm", "character", "narrator", "keeper", "historian", "indexer", "mapper", "assistant"];
/** Series 3.2's two profiles (its plan's section 7.4): the Author's own kind for a part of its work, and the reader a question is answered by. */
const PROFILES = ["author-assistant", "reader"];
/** Build's five model jobs' definitions (R-171), beyond App. C's nine. */
const BUILD_JOBS = ["build-import-lore", "build-index-text", "build-refine", "build-describe-map", "build-propose-routines"];
/** The company's four of plan 3.2.2.4 §2.1.1: the GM's staff, the story's head and its staff, and a group's session. */
const COMPANY = ["gm-assistant", "director", "editor", "ensemble"];
/** Every shipped definition. */
const ALL = [...AGENTS, ...PROFILES, ...COMPANY, ...BUILD_JOBS];

/** Whether a template in a file's text puts in or tests a field by this name. */
function names(text: string, field: string): boolean {
  return new RegExp(`\\{\\{[#^]?${field}[.}]`).test(text);
}

/** Every way the set departs from what these checks hold it to, each as `kind: where: what`. */
async function departures(texts: ReadonlyMap<string, string>): Promise<string[]> {
  const out: string[] = [];
  for (const path of APPENDIX_E) if (!texts.has(path)) out.push(`missing: ${path}`);
  const set = await openSet(texts);
  try {
    const guidance = set.guidance();
    for (const problem of await guidance.problems()) out.push(`problem: ${problem.path}: ${problem.message}`);
    out.push(...(await inForce(guidance)));
    out.push(...(await reads(guidance, texts)));
  } finally {
    await set.close();
  }
  out.push(...fields(texts));
  out.push(...tags(texts));
  return out;
}

/** The rules in force are those of E.1 to E.3; a rule that needs a file names one in force. */
async function inForce(guidance: LoaderGuidance): Promise<string[]> {
  const out: string[] = [];
  const rules = await guidance.rules();
  const now = rules.filter((rule) => rule.inForce).map((rule) => rule.name).sort();
  if (JSON.stringify(now) !== JSON.stringify([...IN_FORCE].sort())) out.push(`rules: in force are ${now.join(", ")}`);
  for (const rule of rules) if (rule.why === "needs") out.push(`needs: ${rule.path} names a file that is not in force`);
  return out;
}

/** Every definition names its model and effort; who holds a tool reads the file for every agent and the rules, and who holds none reads neither. */
async function reads(guidance: LoaderGuidance, texts: ReadonlyMap<string, string>): Promise<string[]> {
  const out: string[] = [];
  for (const name of [...AGENTS, ...PROFILES, ...COMPANY]) {
    const path = `.agents/${name}.md`;
    const definition = await guidance.definition(name);
    if (definition === undefined) {
      out.push(`definition: ${path} is not in force`);
      continue;
    }
    if (typeof definition.model !== "string" || definition.model === "") out.push(`model: ${path} names no model`);
    if (definition.effort === undefined || !EFFORTS.includes(definition.effort)) out.push(`effort: ${path} names no effort`);
    const holds = acting(definition.tools);
    for (const file of ["ALL-AGENTS", "rules"]) if (!(file === "ALL-AGENTS" && OWN_TERMS.includes(name)) && definition.reads.includes(file) !== holds) out.push(`reads: ${path} ${holds ? "holds a tool and does not read" : "holds none and reads"} ${file}`);
    // Only a definition that names a reply tool reaches the reply family; the GM's and the keeper's searches find no sub-agent either.
    const replies = definition.tools.some((tool) => tool === "write_reply" || tool === "reply_release");
    if (holds && !replies && !definition.outOfReach.includes("reply")) out.push(`reach: ${path} does not keep the reply family out of its reach`);
    if (replies && definition.outOfReach.includes("reply")) out.push(`reach: ${path} names a reply tool and keeps the family out`);
    if (["gm", "gm-assistant", "director", "keeper", "author-assistant", "editor"].includes(name) && !definition.outOfReach.includes("agents")) out.push(`reach: ${path} does not keep the agents family out of its reach`);
  }
  return out;
}

/** A header field of a file that nothing reads, and the file does not describe. */
function fields(texts: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const [path, text] of texts) {
    if (!path.endsWith(".md")) continue;
    // A header that does not parse is the loader's problem, reported by `problems()`.
    const header = (() => {
      try {
        return split(text).header;
      } catch {
        return null;
      }
    })();
    if (header === null) continue;
    // The loader reports a field of a definition, a skill or a rule it does not read; a part's or a tool's it takes without a word.
    if (!path.startsWith(".prompts/") && !path.startsWith(".tools/")) continue;
    for (const field of Object.keys(header)) {
      const described = typeof header.description === "string" && header.description.includes(field);
      if (READ_BY_CODE[field] !== true && !names(text, field) && !described) out.push(`field: ${path}: ${field} is read by nothing`);
    }
  }
  return out;
}

/** The reply's tags are named in the reply contract and nowhere else (E.6). */
function tags(texts: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  const named = /<\/?(reply|intent)>/;
  for (const [path, text] of texts) if (path !== ".prompts/reply-contract.md" && named.test(text)) out.push(`tags: ${path} names a tag of the reply`);
  return out;
}

const SHIPPED = shippedTexts();

let set: OpenSet;
let guidance: LoaderGuidance;
beforeAll(async () => {
  set = await openSet(SHIPPED);
  guidance = set.guidance();
});
afterAll(() => set.close());

describe("the shipped set, as RPH's loader reads it, as RPE lays it", () => {
  test("holds every file of Appendix E and nothing departs from what the checks below hold it to", async () => {
    expect(await departures(SHIPPED)).toEqual([]);
  });

  test("every file loads with no problem reported", async () => {
    expect(await guidance.problems()).toEqual([]);
  });

  test("the rules in force at the shipped level are `consent`, `perceptions` and the seven of E.3, and no others; the three the build added are examples", async () => {
    const rules = await guidance.rules();
    expect(rules.filter((rule) => rule.inForce).map((rule) => rule.name).sort()).toEqual([...IN_FORCE].sort());
    for (const path of BUILD_EXAMPLES) expect(rules.find((rule) => rule.path.endsWith(path.slice(1)))).toMatchObject({ inForce: false, why: "example" });
  });

  test("every home D.2 names is a file of the shipped set, and every reminder's `needs:` names the home D.2 gives it", () => {
    for (const home of HOME_FILES) expect({ home, ships: SHIPPED.has(home) }).toEqual({ home, ships: true });
    for (const reminder of REMINDERS) {
      const header = split(SHIPPED.get(reminder.file) ?? "").header;
      expect({ file: reminder.file, needs: header?.needs ?? null }).toEqual({ file: reminder.file, needs: reminder.needs });
    }
    // The reminders are the rules in force but those that are no reminder: the two every agent reads, the one before a compaction, the three that put a skill before an agent, and the consent rule's own variants.
    const reminding = IN_FORCE.filter((name) => !["consent", "perceptions", "save-before-compaction", "fight-open", "aboard", "verse-in-brief", "assistant/consent", "character/consent"].includes(name)).map((name) => `.rules/${name}.md`);
    expect(reminding.sort()).toEqual(REMINDERS.map((reminder) => reminder.file).sort());
  });

  test("every definition names its model and effort, and nothing else sets them", async () => {
    for (const name of [...AGENTS, ...COMPANY]) {
      const definition = await guidance.definition(name);
      expect({ name, model: typeof definition?.model, effort: EFFORTS.includes(definition?.effort ?? "") }).toEqual({ name, model: "string", effort: true });
    }
  });

  test("every definition with a tool lists `ALL-AGENTS`, `rules` and `AGENTS` in `reads` (those told it in their own terms all but `ALL-AGENTS`); one with none lists none of them", async () => {
    for (const name of [...AGENTS, ...COMPANY]) {
      const definition = await guidance.definition(name);
      const holds = acting(definition?.tools ?? []);
      expect({ name, holds, all: definition?.reads.includes("ALL-AGENTS"), rules: definition?.reads.includes("rules"), agents: definition?.reads.includes("AGENTS") }).toEqual({ name, holds, all: holds && !OWN_TERMS.includes(name), rules: holds, agents: holds });
    }
    expect((await guidance.definition("narrator"))?.tools).toEqual(["skill_load", "window", "ask_author"]);
  });

  test("only the Author's definition reaches the reply family; the heads and the staff of the GM and the record find no `agent_message`, and only the GM holds `delegate`, since the family is out of its reach", async () => {
    expect((await departures(SHIPPED)).filter((d) => d.startsWith("reach:"))).toEqual([]);
    expect((await guidance.definition("author"))?.tools).toEqual(expect.arrayContaining(["write_reply", "reply_release"]));
    for (const name of ["gm", "gm-assistant", "director", "keeper", "editor"]) expect({ name, held: (await guidance.definition(name))?.tools.filter((tool) => tool === "delegate" || tool === "agent_message") }).toEqual({ name, held: name === "gm" ? ["delegate"] : [] });
  });

  test("the Author names its writer, and the writer is a definition in force", async () => {
    const writer = (await guidance.definition("author"))?.writer;
    expect(writer).toBe("narrator");
    expect(await guidance.definition(writer ?? "")).toBeDefined();
  });

  test("a header field that RPH's loader does not read and the file does not describe is found (the `family:` line of a tool file)", () => {
    expect(fields(SHIPPED)).toEqual([]);
    const withFamily = (SHIPPED.get(".tools/map_measure.md") ?? "").replace("---\n", "---\nfamily: map\n");
    expect(fields(changed(SHIPPED, { ".tools/map_measure.md": withFamily }))).toEqual([".tools/map_measure.md: family is read by nothing"].map((m) => `field: ${m}`));
  });

  test("the reply's tags are named in the reply contract and nowhere else", () => {
    expect(tags(SHIPPED)).toEqual([]);
    expect(tags(changed(SHIPPED, { "WRITING.md": `${SHIPPED.get("WRITING.md")}\nWrite it between <reply> and </reply>.\n` }))).toEqual(["tags: WRITING.md names a tag of the reply"]);
  });
});

describe("each check fails on a scratch copy of the set that breaks it", () => {
  const one = async (texts: ReadonlyMap<string, string>, kind: string): Promise<string[]> => (await departures(texts)).filter((d) => d.startsWith(`${kind}:`));

  test("a file of Appendix E taken away: `TURN.md`", async () => {
    expect(await one(changed(SHIPPED, { "TURN.md": null }), "missing")).toEqual(["missing: TURN.md"]);
  });

  test("a rule put back in force that the plan does not list", async () => {
    const back = changed(SHIPPED, { ".rules/turn-unrecorded.md": SHIPPED.get(".rules/examples/turn-unrecorded.md") ?? "" });
    expect((await one(back, "rules"))[0]).toContain("turn-unrecorded");
    const intent = changed(SHIPPED, { ".rules/intent-missing.md": SHIPPED.get(".rules/examples/intent-missing.md") ?? "" });
    expect((await one(intent, "rules"))[0]).toContain("intent-missing");
  });

  test("a rule that needs a file that is gone: `engine-silent` with `TURN.md` taken away", async () => {
    expect(await one(changed(SHIPPED, { "TURN.md": null }), "needs")).not.toEqual([]);
  });

  test("a definition with no effort, and a definition with a tool that does not read the rules", async () => {
    const author = SHIPPED.get(".agents/author.md") ?? "";
    expect(await one(changed(SHIPPED, { ".agents/author.md": author.replace("effort: max\n", "") }), "effort")).toEqual(["effort: .agents/author.md names no effort"]);
    const indexer = SHIPPED.get(".agents/indexer.md") ?? "";
    expect(await one(changed(SHIPPED, { ".agents/indexer.md": indexer.replace("reads: [ALL-AGENTS, rules, AGENTS]", "reads: []") }), "reads")).toEqual([
      "reads: .agents/indexer.md holds a tool and does not read ALL-AGENTS",
      "reads: .agents/indexer.md holds a tool and does not read rules",
    ]);
  });

  test("a definition that releases no reply and does not keep the reply family out, and a GM that reaches the agents family", async () => {
    const gm = SHIPPED.get(".agents/gm.md") ?? "";
    expect(await one(changed(SHIPPED, { ".agents/gm.md": gm.replace("out_of_reach: [reply, agents,", "out_of_reach: [agents,") }), "reach")).toEqual(["reach: .agents/gm.md does not keep the reply family out of its reach"]);
    expect(await one(changed(SHIPPED, { ".agents/gm.md": gm.replace("out_of_reach: [reply, agents,", "out_of_reach: [reply,") }), "reach")).toEqual(["reach: .agents/gm.md does not keep the agents family out of its reach"]);
    const author = SHIPPED.get(".agents/author.md") ?? "";
    expect(await one(changed(SHIPPED, { ".agents/author.md": author.replace("reads: [", "out_of_reach: [reply]\nreads: [") }), "reach")).toEqual(["reach: .agents/author.md names a reply tool and keeps the family out"]);
  });

  test("a header that does not parse is a problem reported", async () => {
    const broken = (SHIPPED.get(".prompts/progress.md") ?? "").replace("---\n", "---\ndescription: [unclosed\n");
    expect((await one(changed(SHIPPED, { ".prompts/progress.md": broken }), "problem")).length).toBeGreaterThan(0);
  });
});

test("the shipped definitions are App. C's nine, series 3.2's two profiles, the company's four and Build's five, and no other: RPH ships none", () => {
  expect([...SHIPPED.keys()].filter((path) => path.startsWith(".agents/")).map((path) => basename(path, ".md")).sort()).toEqual([...ALL].sort());
});

/** Each shipped definition's tier and lane (plan 3.2.2.2 §2.0): the company's tiers, `none` outside it; `none` for no lane, `build` for Build's five. */
const PLACES: Record<string, { tier: string; lane: string }> = {
  author: { tier: "top", lane: "none" },
  gm: { tier: "head", lane: "gm" },
  keeper: { tier: "head", lane: "record" },
  narrator: { tier: "head", lane: "reply" },
  character: { tier: "cast", lane: "cast" },
  "author-assistant": { tier: "staff", lane: "none" },
  "gm-assistant": { tier: "staff", lane: "gm" },
  director: { tier: "head", lane: "story" },
  editor: { tier: "staff", lane: "story" },
  ensemble: { tier: "cast", lane: "cast" },
  historian: { tier: "staff", lane: "record" },
  indexer: { tier: "staff", lane: "none" },
  mapper: { tier: "staff", lane: "none" },
  reader: { tier: "staff", lane: "none" },
  assistant: { tier: "none", lane: "none" },
  ...Object.fromEntries(BUILD_JOBS.map((name) => [name, { tier: "none", lane: "build" }])),
};

test("every shipped definition names its tier and its lane", async () => {
  for (const name of ALL) {
    const definition = await guidance.definition(name);
    expect({ name, tier: definition?.tier, lane: definition?.lane }).toEqual({ name, ...PLACES[name] });
  }
});

test("the heads, the narrator among them, and the cast stand, each a session of the chat; the Author, the staff and the Assistant do not", () => {
  const standing = ALL.filter((name) => split(SHIPPED.get(`.agents/${name}.md`) ?? "").header?.standing === true);
  expect(standing.sort()).toEqual(["character", "director", "ensemble", "gm", "keeper", "narrator"]);
});

test("the mapper and Build's five hold `task`, and start only themselves", async () => {
  for (const name of ["mapper", ...BUILD_JOBS]) {
    const definition = await guidance.definition(name);
    expect({ name, task: definition?.tools.includes("task"), starts: definition?.starts }).toEqual({ name, task: true, starts: [name] });
  }
});

/** The tools the Author reaches with `tool_search` and `tool_use` and does not hold (plan 3.2.2.4 §2.1.1, with `chat_read`, `lore_read` and `world_query` gone to search first so that the list stays within the mark): none of their families is out of its reach. */
const AUTHOR_SEARCHED = ["agent_message", "agent_drop", "job_start", "suggest", "chat_read", "lore_read", "world_query", "file_find", "chat_search", "lore_search", "archive_search", "web_search", "world_search", "roll", "revision_drop"];

test("the reader holds no tool and starts nobody, and the Author's assistant holds no tool that writes to the player or starts another kind of agent", async () => {
  const reader = await guidance.definition("reader");
  expect({ tools: reader?.tools, starts: reader?.starts }).toEqual({ tools: [], starts: [] });
  const assistant = await guidance.definition("author-assistant");
  expect(assistant?.starts).toEqual(["author-assistant"]);
  for (const tool of ["write_reply", "reply_release", "delegate", "agent_message", "job_start", "suggest"]) expect({ tool, held: assistant?.tools.includes(tool) }).toEqual({ tool, held: false });
  // What it reads and records with is the Author's own, held or reached by search.
  const author = await guidance.definition("author");
  for (const tool of assistant?.tools ?? []) if (tool !== "ask_author") expect({ tool, authors: author?.tools.includes(tool) === true || AUTHOR_SEARCHED.includes(tool) }).toEqual({ tool, authors: true });
});

test("the Author's fixed tools, as RPH's loader reads them, are the twenty-four its turns use most, the reply's three and the company's speaking among them, name for name", async () => {
  const fixed = [
    "window", "window_write", "workflow", "say", "listen", "skill_load", "todo", "tool_search", "tool_use", "delegate", "task",
    // The reply's three stay declared (the lead's ruling): a reply that cannot be released costs more than the tokens.
    "write_reply", "reply_edit", "reply_release",
    // The player's character's action carried out, and the Author's record of each turn written, in most turns (`TURN.md`, parts 6 and 9).
    "world_apply", "story_record",
    // Its own working files read and kept in every turn.
    "gap_check", "prompt", "file_read", "file_write", "story_query", "cast_query", "perceive",
    // The cast's family is out of its search, so the tool that writes a character's record is held, not reached by search.
    "cast_update",
  ];
  expect(fixed).toHaveLength(24);
  const author = await guidance.definition("author");
  expect([...(author?.tools ?? [])].sort()).toEqual([...fixed].sort());
  for (const tool of AUTHOR_SEARCHED) expect({ tool, held: author?.tools.includes(tool) }).toEqual({ tool, held: false });
});

test("every shipped definition but the Author's keeps the family `workflow` out of its reach", async () => {
  for (const name of ALL) {
    const definition = await guidance.definition(name);
    const holds = definition?.tools.includes("workflow") === true;
    expect({ name, holds, kept: definition?.outOfReach.includes("workflow") }).toEqual({ name, holds: name === "author", kept: name !== "author" });
  }
});

test("the editor holds `reply_edit` by name, though its family `reply` is kept out of what its search finds, and the author-assistant, whose draft reading is the editor's now, holds it no more", async () => {
  const editor = await guidance.definition("editor");
  expect({ held: editor?.tools.includes("reply_edit"), kept: editor?.outOfReach.includes("reply") }).toEqual({ held: true, kept: true });
  expect((await guidance.definition("author-assistant"))?.tools).not.toContain("reply_edit");
  expect(await guidance.problems()).toEqual([]);
});

test("the Author's search finds no character's own tool, nor the mapper's or the indexer's writer", async () => {
  const author = await guidance.definition("author");
  const kept = [RECALL, REMEMBER, REFLECT, DREAM, MIND_SET, RELATE, SELF_READ, LORE_INDEX_WRITE].map((tool) => ({ name: tool.name, family: tool.family }));
  // The mapper's writer is RPH's, of its family `prompt`.
  kept.push({ name: "prompt_map_write", family: "prompt" });
  for (const tool of kept) expect({ tool: tool.name, held: author?.tools.includes(tool.name), kept: author?.outOfReach.includes(tool.family) }).toEqual({ tool: tool.name, held: false, kept: true });
});

/** A character's own tools, and those it speaks and writes in a window with: all a character's session or a group's holds (plan 3.2.2.4 §2.1.1). */
const CAST_OWN = ["recall", "remember", "reflect", "dream", "mind_set", "relate", "self_read", "ask_author", "say", "listen", "skill_load", "window", "window_write", "task", "file_read", "file_write", "file_find"];

/** The fixed tools of the company's definitions, name for name (plan 3.2.2.4 §2.1.1, with what off-screen life asks of the GM and its assistant). */
const DECLARED: Record<string, string[]> = {
  gm: ["say", "listen", "window", "window_write", "delegate", "task", "job_start", "world_query", "world_search", "world_apply", "roll", "ruleset_read", "cast_query", "perceive", "gap_check", "skill_load", "todo", "tool_search", "tool_use"],
  "gm-assistant": ["say", "listen", "window", "window_write", "ask_author", "world_query", "world_apply", "roll", "ruleset_read", "perceive", "cast_query", "cast_update", "skill_load", "tool_search", "tool_use"],
  director: ["say", "listen", "window", "window_write", "story_query", "story_record", "cast_query", "chat_read", "skill_load", "tool_search", "tool_use"],
  editor: ["window", "reply_edit", "skill_load"],
  keeper: ["say", "listen", "window", "window_write", "task", "story_record", "story_query", "cast_update", "cast_query", "perceive", "chat_read", "world_query", "skill_load", "tool_search", "tool_use"],
  narrator: ["skill_load", "window", "ask_author"],
  character: CAST_OWN,
  ensemble: CAST_OWN,
};

test("the company's definitions hold their fixed tools name for name", async () => {
  for (const [name, tools] of Object.entries(DECLARED)) expect({ name, tools: [...((await guidance.definition(name))?.tools ?? [])].sort() }).toEqual({ name, tools: [...tools].sort() });
});

test("every definition but the Assistant's keeps the Assistant's revisions out of reach; the cast keeps a revision's own tool out too, and the Author reaches it", async () => {
  for (const name of ALL) {
    const out = (await guidance.definition(name))?.outOfReach ?? [];
    expect({ name, revisions: out.includes("revisions"), revise: out.includes("revise") }).toEqual({ name, revisions: name !== "assistant", revise: name === "character" || name === "ensemble" || name === "assistant" });
  }
});

/** What a head is handed of its own area, and the windows of the heads and of a turn's planning: none of them is a character's to know. */
const HEADS_ONLY = ["cast:stage", "offscreen:due", "world:since", "story:since", "turn:since", "chat:since", "turn:revised", "turn:lived", "world:due", "briefing", "window:"];

test("what a character may know holds in its definition and a group's: no head's view or window is handed to either, each holds a character's own tools and no search, and each speaks only to the Author, the GM, the keeper, the windows of a played scene and, for a group, the session of a member made a principal", () => {
  for (const name of ["character", "ensemble"]) {
    const header = split(SHIPPED.get(`.agents/${name}.md`) ?? "").header ?? {};
    const purposes = Object.values((header.purposes ?? {}) as Record<string, string[]>).flat();
    const handed = [...((header.given ?? []) as string[]), ...((header.opening ?? []) as string[]), ...purposes];
    expect({ name, heads: handed.filter((item) => HEADS_ONLY.some((view) => item.includes(view))) }).toEqual({ name, heads: [] });
    expect({ name, others: ((header.tools ?? []) as string[]).filter((tool) => !CAST_OWN.includes(tool)) }).toEqual({ name, others: [] });
    expect({ name, speaks: ((header.speaks ?? []) as string[]).filter((to) => !["@author", "@gm", "@keeper", "@character:*", "campfire", "campfire/*", "offscreen/*"].includes(to)) }).toEqual({ name, speaks: [] });
  }
});

test("every shipped definition says whom its agents speak to, and none speaks to the player", () => {
  for (const name of ALL) {
    const speaks = split(SHIPPED.get(`.agents/${name}.md`) ?? "").header?.speaks;
    expect({ name, listed: Array.isArray(speaks), player: Array.isArray(speaks) && (speaks as string[]).some((to) => to.startsWith("@player")) }).toEqual({ name, listed: true, player: false });
  }
});

test("the GM is handed who is due off stage and lists the skills of off-screen life and realities; its assistant started for an off-screen scene is handed the same, and one job of it runs at once as shipped", () => {
  const gm = split(SHIPPED.get(".agents/gm.md") ?? "").header ?? {};
  expect(gm.given).toEqual(expect.arrayContaining(["offscreen:due", "world:since", "chat:since", "cast:stage(role)"]));
  const skills = (gm.skills ?? {}) as Record<string, string>;
  expect({ offscreen: skills.offscreen ?? skills["*"], realities: skills.realities ?? skills["*"], campfire: skills.campfire ?? skills["*"] }).toEqual({ offscreen: "listed", realities: "listed", campfire: "listed" });
  const helper = split(SHIPPED.get(".agents/gm-assistant.md") ?? "").header ?? {};
  expect((helper.purposes as Record<string, string[]>).offscreen).toContain("offscreen:due");
  expect(SHIPPED.get("RPE-global.yml")).toContain("agents: { gm-assistant: { jobs: { atOnce: 1 } } }");
});

test("every rule that reminds of a D.2 behaviour, examples included, names that behaviour's home in `needs:`; one that reminds of none names none", () => {
  const needs: Record<string, string | null> = {
    ".rules/examples/memory-nudge.md": "perceptions",
    ".rules/examples/no-player-voice.md": "ALL-AGENTS",
    ".rules/examples/scene-too-long.md": "TURN",
    ".rules/examples/intent-missing.md": "TURN",
    ".rules/examples/turn-unrecorded.md": "TURN",
    ".rules/examples/banned-phrases.md": null,
    ".rules/examples/limits-left.md": null,
  };
  for (const [file, home] of Object.entries(needs)) expect({ file, needs: split(SHIPPED.get(file) ?? "").header?.needs ?? null }).toEqual({ file, needs: home });
});
