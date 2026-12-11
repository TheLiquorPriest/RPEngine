// The shipped guidance is the product's behaviour, and a user edits it (`4.01-tasks.md` §4.76 (d)).
// RPH's own loader is run over the set as RPE lays it (RPH's `guidance/` first, RPE's over it,
// `chat-defaults/` at the root; `set.ts`), and over the real composed application (`openTurnBed`) so
// every tool and family name validates against RPE's real tool registry with zero problems. Each check
// names a way the set can depart from the shipped specification and is shown to fail on a scratch copy
// of the set that breaks it. Words are the next test file's (`texts.test.ts`); this one is the form,
// the files present, the rules in force, who reads what, and each definition's tools and rights.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { changed, type LoaderGuidance, openSet, type OpenSet, shippedTexts, split } from "./set";
import { DREAM, REFLECT, RECALL, REMEMBER } from "../../src/cast/memories";
import { MIND_SET, RELATE } from "../../src/cast/own";
import { SELF_READ } from "../../src/cast/self-read";
import { LORE_INDEX_WRITE } from "../../src/lore/tools";
import { NO_SESSION } from "../../src/turn";
import { CHAT, openTurnBed, USER } from "../turn/bed";
import { HOME_FILES, REMINDERS } from "./homes";

/** The twenty-one shipped agent definition folders (`4.01-tasks.md` §1.4 & §4.76). */
const COMPANY_HEADS = ["author", "co-writer", "gm", "director", "narrator", "keeper", "clerk"] as const;
const COMPANY_STAFF = ["co-gm", "editor", "historian", "indexer", "mapper", "reader"] as const;
const CAST = ["character", "ensemble"] as const;
const BUILD_JOBS = ["build-import-lore", "build-index-text", "build-refine", "build-describe-map", "build-propose-routines"] as const;
const ALL = [...COMPANY_HEADS, ...COMPANY_STAFF, ...CAST, "assistant", ...BUILD_JOBS] as const;

/** The five shared base folders under `.agents/` (`4.01-definitions.md`). */
const BASE_FOLDERS = ["_all", "_tier.head", "_tier.cast", "_lane.gm", "_lane.build"] as const;

/** Required files of the shipped set as RPE lays it (`chat-defaults/` at the root). */
const SHIPPED_REQUIRED: readonly string[] = [
  "ALL-AGENTS.md",
  "RPE-global.yml",
  "TURN.md",
  "WRITING.md",
  "SIMULATION.md",
  "WORLD.md",
  "PRESET.md",
  // Workflows: the five the Author chooses plus the situational workflows.
  ...["line", "scene", "production", "skip", "ruling", "swipe", "delete", "edited", "earlier", "unplayed", "continue", "impersonate", "group", "request", "prefill", "migrated", "no-premise", "base-older", "growth", "revise"].map((name) => `workflows/${name}.md`),
  // Rules in force.
  ".rules/improvising.md",
  ".rules/improvising-bounds.md",
  ".rules/assistant/improvising.md",
  ".rules/character/improvising.md",
  ".rules/ensemble/improvising.md",
  ".rules/perceptions.md",
  ".rules/perceptions-owed.md",
  ".rules/perceptions-missing.md",
  ".rules/memory-owed.md",
  ".rules/memory-late.md",
  ".rules/memory-scene-end.md",
  ".rules/dream-due.md",
  ".rules/engine-silent.md",
  ".rules/intent-owed.md",
  ".rules/intent-owed-end.md",
  ".rules/press-owed.md",
  ".rules/growth-waiting.md",
  ".rules/reply-missing.md",
  ".rules/history-leaving.md",
  ".rules/save-before-compaction.md",
  ".rules/carried.md",
  ".rules/owed.md",
  ".rules/raised.md",
  ".rules/window-size.md",
  // Example rules (kept out of force).
  ".rules/examples/no-player-voice.md",
  ".rules/examples/banned-phrases.md",
  ".rules/examples/memory-nudge.md",
  ".rules/examples/scene-too-long.md",
  // All 21 folder definitions (`agent.yml`, `identity.md`, `system-prompt.md`, `config.yml`, `context.yml`, `tools.yml`, `permissions.yml`, `skills.yml`).
  ...ALL.flatMap((name) => [`.agents/${name}/agent.yml`, `.agents/${name}/identity.md`, `.agents/${name}/system-prompt.md`, `.agents/${name}/config.yml`, `.agents/${name}/context.yml`, `.agents/${name}/tools.yml`, `.agents/${name}/permissions.yml`, `.agents/${name}/skills.yml`]),
  // Base folders.
  ".agents/_all/config.yml",
  ".agents/_all/context.yml",
  ".agents/_all/permissions.yml",
  ".agents/_all/skills.yml",
  ".agents/_all/tools.yml",
  // Skills (including `table` replacing `campfire`, and `weather`).
  ...["outline", "table", "weather", "offscreen", "realities", "long-input", "scene-end", "chapter-pass", "bootstrap", "casting", "lore-proposals", "places-and-maps", "economy", "items-and-wardrobe", "vehicles", "ruleset-and-sheets", "combat", "quests", "time", "groups"].map((name) => `.skills/${name}/SKILL.md`),
  ...["scene-craft", "player-agency", "continuity", "story-arcs", "theme", "genre", "prose-craft", "voice", "verse", "research", "worldbuilding", "premise"].map((name) => `.skills/${name}/SKILL.md`),
  ...["rpe-bootstrap", "rpe-files", "rpe-rules-hooks", "rpe-characters", "rpe-build", "rpe-tuning", "rpe-lore-import", "rpe-revise"].map((name) => `.skills/${name}/SKILL.md`),
  // Prompt layouts.
  ...["reply-contract", "prompt-frame", "briefing", "start", "world-state", "lore-map", "delegate-brief", "question", "compaction", "continue-after-rule", "carried", "progress", "notices", "judge", "engine-answers", "turn-owed", "turn-staged", "company-jobs"].map((name) => `.prompts/${name}.md`),
];

/** The 32 rules in force at the shipped level. */
const IN_FORCE = [
  "aboard",
  "assistant/improvising",
  "base-lacking",
  "carried",
  "character/improvising",
  "dream-due",
  "engine-silent",
  "ensemble/improvising",
  "fight-open",
  "growth-waiting",
  "history-leaving",
  "history-owed",
  "improvising",
  "improvising-bounds",
  "intent-owed",
  "intent-owed-end",
  "memory-late",
  "memory-owed",
  "memory-scene-end",
  "owed",
  "perceptions",
  "perceptions-missing",
  "perceptions-owed",
  "press-owed",
  "raised",
  "reply-missing",
  "save-before-compaction",
  "skills-at-start",
  "skills-due",
  "style-at-hand",
  "verse-in-brief",
  "window-size",
];

/** The examples kept out of force. */
const BUILD_EXAMPLES = [".rules/examples/intent-missing.md", ".rules/examples/turn-unrecorded.md", ".rules/examples/limits-left.md"];

const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Definitions that read `ALL-AGENTS`, `rules`, and `AGENTS` (company heads and staff except the reader). */
const COMPANY_WITH_ALL_AGENTS = ["author", "co-writer", "gm", "director", "narrator", "keeper", "clerk", "co-gm", "editor", "historian", "indexer", "mapper"];

/** Header fields of a prompt part or tool file read by code besides template substitutions. */
const READ_BY_CODE: Record<string, true> = { description: true, format: true, arguments: true, doing: true, leaves_out: true, lines: true, keys: true, yes: true, record: true, views: true, tags: true, intent_file: true, on_stage_views: true };

/** Whether a template in a file's text puts in or tests a field by this name. */
function names(text: string, field: string): boolean {
  return new RegExp(`\\{\\{[#^]?${field}[.}]`).test(text);
}

/** Every way the set departs from what these checks hold it to, each as `kind: where: what`. */
async function departures(texts: ReadonlyMap<string, string>): Promise<string[]> {
  const out: string[] = [];
  for (const path of SHIPPED_REQUIRED) if (!texts.has(path)) out.push(`missing: ${path}`);
  const set = await openSet(texts);
  try {
    const guidance = set.guidance();
    for (const problem of await guidance.problems()) out.push(`problem: ${problem.path}: ${problem.message}`);
    out.push(...(await inForce(guidance)));
    out.push(...(await reads(guidance)));
  } finally {
    await set.close();
  }
  out.push(...fields(texts));
  out.push(...tags(texts));
  return out;
}

/** The rules in force are the shipped 32; a rule that needs a file names one in force. */
async function inForce(guidance: LoaderGuidance): Promise<string[]> {
  const out: string[] = [];
  const rules = await guidance.rules();
  const now = rules.filter((rule) => rule.inForce).map((rule) => rule.name).sort();
  if (JSON.stringify(now) !== JSON.stringify([...IN_FORCE].sort())) out.push(`rules: in force are ${now.join(", ")}`);
  for (const rule of rules) if (rule.why === "needs") out.push(`needs: ${rule.path} names a file that is not in force`);
  return out;
}

/** Every definition names its model and effort; company agents read `ALL-AGENTS`, `rules`, and `AGENTS`; reply family stays out of reach except for the Author. */
async function reads(guidance: LoaderGuidance): Promise<string[]> {
  const out: string[] = [];
  for (const name of ALL) {
    const path = `.agents/${name}/`;
    const definition = await guidance.definition(name);
    if (definition === undefined) {
      out.push(`definition: ${path} is not in force`);
      continue;
    }
    if (typeof definition.model !== "string" || definition.model === "") out.push(`model: ${path} names no model`);
    if (definition.effort === undefined || !EFFORTS.includes(definition.effort)) out.push(`effort: ${path} names no effort`);
    if (COMPANY_WITH_ALL_AGENTS.includes(name)) {
      for (const file of ["ALL-AGENTS", "rules", "AGENTS"]) {
        if (!definition.reads.includes(file)) out.push(`reads: ${path} does not read ${file}`);
      }
    }
    const releases = definition.tools.includes("reply_release");
    if (!releases && name !== "assistant" && name !== "reader" && name !== "character" && name !== "ensemble" && !definition.outOfReach.includes("reply")) {
      out.push(`reach: ${path} does not keep the reply family out of its reach`);
    }
    if (releases && definition.outOfReach.includes("reply")) out.push(`reach: ${path} releases replies and keeps the family out`);
  }
  return out;
}

/** A header field of a file that nothing reads, and the file does not describe. */
function fields(texts: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const [path, text] of texts) {
    if (!path.endsWith(".md")) continue;
    const header = (() => {
      try {
        return split(text).header;
      } catch {
        return null;
      }
    })();
    if (header === null) continue;
    if (!path.startsWith(".prompts/") && !path.startsWith(".tools/")) continue;
    for (const field of Object.keys(header)) {
      const described = typeof header.description === "string" && header.description.includes(field);
      if (READ_BY_CODE[field] !== true && !names(text, field) && !described) out.push(`field: ${path}: ${field} is read by nothing`);
    }
  }
  return out;
}

/** The reply's tags are named in the reply contract and nowhere else. */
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
  test("holds every shipped file and nothing departs from what the checks hold it to", async () => {
    expect(await departures(SHIPPED)).toEqual([]);
  });

  test("the real composed application's loader reports zero problems across the entire shipped set (including every tool and family name)", async () => {
    const b = await openTurnBed({ answers: [] });
    try {
      expect(await b.turns.harness.problems({ user: USER, chat: CHAT, session: NO_SESSION })).toEqual([]);
      expect(await b.turns.harness.problems({ user: USER, chat: "", session: NO_SESSION })).toEqual([]);
    } finally {
      await b.close();
    }
  });

  test("the rules in force at the shipped level are the 32 shipped rules, and the example rules stay out of force", async () => {
    const rules = await guidance.rules();
    expect(rules.filter((rule) => rule.inForce).map((rule) => rule.name).sort()).toEqual([...IN_FORCE].sort());
    for (const path of BUILD_EXAMPLES) expect(rules.find((rule) => rule.path.endsWith(path.slice(1)))).toMatchObject({ inForce: false, why: "example" });
  });

  test("every home D.2 names is a file of the shipped set, every reminder's `needs:` matches, and all 5 patch 4.01 reminder facts are bound to their rules", () => {
    for (const home of HOME_FILES) expect({ home, ships: SHIPPED.has(home) }).toEqual({ home, ships: true });
    for (const reminder of REMINDERS) {
      const header = split(SHIPPED.get(reminder.file) ?? "").header;
      expect({ file: reminder.file, needs: header?.needs ?? null }).toEqual({ file: reminder.file, needs: reminder.needs });
    }
    const reminding = IN_FORCE.filter((name) => !["improvising", "assistant/improvising", "character/improvising", "ensemble/improvising", "perceptions", "save-before-compaction", "fight-open", "aboard", "verse-in-brief"].includes(name)).map((name) => `.rules/${name}.md`);
    expect(reminding.sort()).toEqual(REMINDERS.map((reminder) => reminder.file).sort());
    // Patch 4.01's 5 reminder facts (`4.76 (b)`):
    expect(SHIPPED.get(".rules/window-size.md")).toContain("fact: window.over > 0");
    expect(SHIPPED.get(".rules/improvising-bounds.md")).toContain("fact: improvise.set > 0");
    expect(SHIPPED.get(".rules/carried.md")).toContain("fact: scene.opened.carried > 0");
    expect(SHIPPED.get(".rules/raised.md")).toContain("fact: raised.waiting > 0");
    expect(SHIPPED.get(".rules/owed.md")).toContain("fact: turn.owed.untold > 0");
  });

  test("every shipped definition is a folder (zero legacy whole-file `.agents/*.md` shipped) and names its model and effort", async () => {
    const legacyWhole = [...SHIPPED.keys()].filter((path) => /^\.agents\/[^/]+\.md$/.test(path));
    expect(legacyWhole).toEqual([]);
    const folderNames = [...new Set([...SHIPPED.keys()].filter((path) => path.startsWith(".agents/")).map((path) => path.split("/")[1]!))].sort();
    expect(folderNames).toEqual([...ALL, ...BASE_FOLDERS].sort());
    for (const name of ALL) {
      const definition = await guidance.definition(name);
      expect({ name, model: typeof definition?.model, effort: EFFORTS.includes(definition?.effort ?? "") }).toEqual({ name, model: "string", effort: true });
    }
  });

  test("the Author names its writer, and the writer is a definition in force", async () => {
    const writer = (await guidance.definition("author"))?.writer;
    expect(writer).toBe("narrator");
    expect(await guidance.definition(writer ?? "")).toBeDefined();
  });

  test("a header field that RPH's loader does not read and the file does not describe is found", () => {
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

  test("a required file taken away: `TURN.md`", async () => {
    expect(await one(changed(SHIPPED, { "TURN.md": null }), "missing")).toEqual(["missing: TURN.md"]);
  });

  test("a rule put back in force that the shipped set keeps as an example", async () => {
    const back = changed(SHIPPED, { ".rules/turn-unrecorded.md": SHIPPED.get(".rules/examples/turn-unrecorded.md") ?? "" });
    expect((await one(back, "rules"))[0]).toContain("turn-unrecorded");
    const intent = changed(SHIPPED, { ".rules/intent-missing.md": SHIPPED.get(".rules/examples/intent-missing.md") ?? "" });
    expect((await one(intent, "rules"))[0]).toContain("intent-missing");
  });

  test("a rule that needs a file that is gone: `owed` with `TURN.md` taken away", async () => {
    expect(await one(changed(SHIPPED, { "TURN.md": null }), "needs")).not.toEqual([]);
  });

  test("a definition with no effort, and a company definition that stops reading ALL-AGENTS and rules", async () => {
    const authorCfg = SHIPPED.get(".agents/author/config.yml") ?? "";
    expect(await one(changed(SHIPPED, { ".agents/author/config.yml": authorCfg.replace('effort: "max"', "") }), "effort")).toEqual(["effort: .agents/author/ names no effort"]);
    const indexerCtx = SHIPPED.get(".agents/indexer/context.yml") ?? "";
    expect(
      await one(
        changed(SHIPPED, { ".agents/indexer/context.yml": indexerCtx.replace('ALL-AGENTS: "on"', 'ALL-AGENTS: "off"').replace('rules: "on"', 'rules: "off"') }),
        "reads",
      ),
    ).toEqual(["reads: .agents/indexer/ does not read ALL-AGENTS", "reads: .agents/indexer/ does not read rules"]);
  });

  test("a lane that releases no reply and stops keeping the reply family out of reach", async () => {
    const gmLane = SHIPPED.get(".agents/_lane.gm/tools.yml") ?? "";
    expect(await one(changed(SHIPPED, { ".agents/_lane.gm/tools.yml": gmLane.replace('reply: "out"', 'reply: "reach"') }), "reach")).toEqual(
      expect.arrayContaining(["reach: .agents/gm/ does not keep the reply family out of its reach", "reach: .agents/co-gm/ does not keep the reply family out of its reach", "reach: .agents/clerk/ does not keep the reply family out of its reach"]),
    );
  });

  test("a header that does not parse is a problem reported", async () => {
    const broken = (SHIPPED.get(".prompts/progress.md") ?? "").replace("---\n", "---\ndescription: [unclosed\n");
    expect((await one(changed(SHIPPED, { ".prompts/progress.md": broken }), "problem")).length).toBeGreaterThan(0);
  });
});

/** Each shipped definition's tier and lane (`4.01.md` §3). */
const PLACES: Record<string, { tier: string; lane: string }> = {
  author: { tier: "top", lane: "none" },
  "co-writer": { tier: "head", lane: "story" },
  gm: { tier: "head", lane: "gm" },
  "co-gm": { tier: "staff", lane: "gm" },
  director: { tier: "head", lane: "roleplay" },
  narrator: { tier: "head", lane: "reply" },
  editor: { tier: "staff", lane: "reply" },
  keeper: { tier: "head", lane: "record" },
  clerk: { tier: "head", lane: "gm" },
  character: { tier: "cast", lane: "cast" },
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

test("the Author, all six lane heads, and the cast stand as chat sessions; staff, Assistant, and Build jobs do not", async () => {
  const standing: string[] = [];
  for (const name of ALL) {
    const definition = await guidance.definition(name);
    if (definition?.standing === true) standing.push(name);
  }
  expect(standing.sort()).toEqual(["author", "character", "clerk", "co-writer", "director", "ensemble", "gm", "keeper", "narrator"]);
});

/** Shared session machinery every company agent and cast session holds (`4.01.md` §2.5). */
const MACHINERY = ["window", "window_write", "say", "listen", "task", "delegate", "tool_search", "tool_use", "skill_load", "todo", "file_read", "file_write", "file_find"];

/** Each company and cast definition's held tools (`4.01.md` §2.5). */
const DECLARED: Record<string, string[]> = {
  author: [...MACHINERY, "workflow", "write_reply", "reply_edit", "reply_release", "session", "gap_check", "story_query", "story_record", "cast_query"],
  "co-writer": [...MACHINERY, "lore_search", "lore_read", "gap_check", "story_query", "story_record", "cast_query", "chat_read", "chat_search", "weather_read", "ask_author"],
  gm: [...MACHINERY, "world_query", "world_search", "world_apply", "trial", "promises", "cast_query", "gap_check", "roll", "ruleset_read", "weather_read", "ask_author"],
  "co-gm": [...MACHINERY, "world_query", "world_search", "world_apply", "trial", "promises", "cast_query", "gap_check", "roll", "ruleset_read", "weather_read", "ask_author"],
  director: [...MACHINERY, "world_query", "world_search", "world_apply", "roll", "trial", "promises", "weather_read", "perceive", "cast_query", "gap_check", "session", "job_start", "ask_author"],
  narrator: [...MACHINERY, "gap_check", "ask_author"],
  editor: [...MACHINERY, "ask_author", "gap_check", "cast_query", "lore_read", "reply_edit"],
  keeper: [...MACHINERY, "story_record", "story_query", "cast_update", "cast_query", "perceive", "chat_read", "world_query", "job_start", "ask_author"],
  clerk: [...MACHINERY, "world_query", "world_search", "world_apply", "trial", "promises", "cast_query", "gap_check", "job_start", "ask_author"],
  character: [...MACHINERY, "recall", "remember", "reflect", "dream", "mind_set", "relate", "self_read", "look", "ask_author"],
  ensemble: [...MACHINERY, "recall", "remember", "reflect", "dream", "mind_set", "relate", "self_read", "look", "ask_author"],
};

test("every company and cast definition holds its exact fixed tools name for name", async () => {
  for (const [name, tools] of Object.entries(DECLARED)) {
    const def = await guidance.definition(name);
    expect({ name, tools: [...(def?.tools ?? [])].sort() }).toEqual({ name, tools: [...tools].sort() });
  }
});

test("only the Author holds `workflow` (while `_all/tools.yml` keeps the `workflow` family out of search), and `editor` holds `reply_edit` while keeping `reply` out of reach", async () => {
  for (const name of ALL) {
    const definition = await guidance.definition(name);
    const holds = definition?.tools.includes("workflow") === true;
    expect({ name, holds, kept: definition?.outOfReach.includes("workflow") }).toEqual({ name, holds: name === "author", kept: true });
  }
  const editor = await guidance.definition("editor");
  expect({ held: editor?.tools.includes("reply_edit"), kept: editor?.outOfReach.includes("reply") }).toEqual({ held: true, kept: true });
  const coWriter = await guidance.definition("co-writer");
  expect(coWriter?.tools).not.toContain("reply_release");
  expect(coWriter?.tools).not.toContain("write_reply");
});

test("the Author's search finds no character's own tool, nor the indexer's writer", async () => {
  const author = await guidance.definition("author");
  const kept = [RECALL, REMEMBER, REFLECT, DREAM, MIND_SET, RELATE, SELF_READ, LORE_INDEX_WRITE].map((tool) => ({ name: tool.name, family: tool.family }));
  for (const tool of kept) expect({ tool: tool.name, held: author?.tools.includes(tool.name), kept: author?.outOfReach.includes(tool.family) }).toEqual({ tool: tool.name, held: false, kept: true });
});

test("every company definition keeps all 27 Assistant desk families out of reach, while the Assistant opens them", async () => {
  for (const name of [...COMPANY_HEADS, ...COMPANY_STAFF, ...CAST, ...BUILD_JOBS]) {
    const out = (await guidance.definition(name))?.outOfReach ?? [];
    expect({ name, settings: out.includes("settings"), revisions: out.includes("revisions"), yourfiles: out.includes("yourfiles") }).toEqual({ name, settings: true, revisions: true, yourfiles: true });
  }
  const assistant = await guidance.definition("assistant");
  expect(assistant?.outOfReach).not.toContain("settings");
  expect(assistant?.outOfReach).not.toContain("revisions");
  expect(assistant?.outOfReach).not.toContain("yourfiles");
  expect(assistant?.tools).toEqual(expect.arrayContaining(["docs_search", "docs_read"]));
});

/** What a head is handed of its own area, and the windows of the heads and of a turn's planning: none of them is a character's to know. */
const HEADS_ONLY = ["cast:stage", "offscreen:due", "world:since", "story:since", "turn:since", "chat:since", "turn:revised", "turn:lived", "world:due", "briefing", "turn:start", "turn:owed", "turn:staged", "window:"];

test("what a character may know holds in `character` and `ensemble`: no head's view or window is handed to either in any scenario", async () => {
  for (const name of ["character", "ensemble"] as const) {
    const contextText = (SHIPPED.get(`.agents/_tier.cast/context.yml`) ?? "") + "\n" + (SHIPPED.get(`.agents/${name}/context.yml`) ?? "");
    for (const forbidden of HEADS_ONLY) {
      expect({ name, forbidden, found: contextText.includes(forbidden) }).toEqual({ name, forbidden, found: false });
    }
    // Cast sessions hold only their own cast tools plus session machinery (no search of world/story/lore/chat).
    const def = await guidance.definition(name);
    expect(def?.tools).not.toContain("gap_check");
    expect(def?.tools).not.toContain("world_query");
    expect(def?.tools).not.toContain("story_query");
    expect(def?.tools).not.toContain("lore_search");
  }
});

test("life off stage belongs to the Director (`offscreen:due`, `table` skill whole for `referee` and `offscreen`, and `offscreen.atOnce: 1` in `RPE-global.yml`)", async () => {
  const director = await guidance.definition("director");
  expect(director?.given).toEqual(expect.arrayContaining(["offscreen:due", "chat:since", "cast:stage(role)", "window:director/tables"]));
  const offscreen = await guidance.definition("director", { ways: ["job"], purpose: "offscreen" });
  expect(offscreen?.given).toEqual(expect.arrayContaining(["offscreen:due", "world:spot"]));
  expect(SHIPPED.get(".agents/director/skills.yml")).toContain('table: "always"');
  expect(SHIPPED.get("RPE-global.yml")).toContain("offscreen:\n  atOnce: 1");
});

test("every example rule names its home in `needs:`, or none where it reminds of none", () => {
  const needs: Record<string, string | null> = {
    ".rules/examples/memory-nudge.md": "perceptions",
    ".rules/examples/no-player-voice.md": "skills/player-agency",
    ".rules/examples/scene-too-long.md": "TURN",
    ".rules/examples/intent-missing.md": "TURN",
    ".rules/examples/turn-unrecorded.md": "TURN",
    ".rules/examples/banned-phrases.md": null,
    ".rules/examples/limits-left.md": null,
  };
  for (const [file, home] of Object.entries(needs)) expect({ file, needs: split(SHIPPED.get(file) ?? "").header?.needs ?? null }).toEqual({ file, needs: home });
});
