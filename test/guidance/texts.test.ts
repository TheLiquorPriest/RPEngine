// CORE-LOGIC-SPEC §§4–7, 9 and 11. Read the shipped definitions through RPH,
// keeping the expected grants independent of the files and of each other.
import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createGuidanceResolver, guidanceText, parseFrontmatter, parseYaml, renderTemplate, resolveShippedGuidanceDir } from "rp-harness";
import { API } from "typescript/unstable/async";
import * as ts from "typescript/unstable/ast";
import {
  BLUEPRINT_SKILLS, CANONICAL_12_BLUEPRINT_IDS, CANONICAL_16_ROLES, CANONICAL_20_WORKFLOWS, CANONICAL_40_SKILLS,
  CORE_SKILLS, RPE_V5_TOOL_NAMES, RPH_BUILTIN_TOOL_NAMES, STUDIO_SKILLS,
} from "./rpe-v5-tools";
import { SEAT_EPISTEMIC_MATRIX } from "../../src/pipeline/seats";

const GUIDANCE_ROOT = process.env.RPE_GUIDANCE_DIR ?? resolve(import.meta.dir, "../../guidance");
const project = resolve(import.meta.dir, "../..");
const guidance = createGuidanceResolver({ shipped: GUIDANCE_ROOT });
afterAll(() => guidance.close());

function inventory(pattern: string, cwd = GUIDANCE_ROOT) {
  return [...new Bun.Glob(pattern).scanSync({ cwd, dot: true, onlyFiles: true })].sort();
}

const files = inventory("**/*");
const read = (path: string) => readFileSync(resolve(GUIDANCE_ROOT, path), "utf8");
const all = files.map(path => path + "\n" + read(path)).join("\n");
const exact = (folder: string, expected: string[], paths = files) =>
  expect(paths.filter(path => path.startsWith(folder + "/"))).toEqual(expected.map(path => folder + "/" + path).sort());

function includes(path: string, ...phrases: string[]) {
  const body = read(path);
  for (const phrase of phrases) expect(body.includes(phrase), path + " needs " + phrase).toBe(true);
}

function document(path: string) {
  const doc = parseFrontmatter(read(path));
  expect(doc.disabled, path).toBe(false);
  expect(doc.body.trim(), path).toMatch(/\w+\s+\w+/);
  return doc;
}

function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Expected a YAML mapping");
  return Object.fromEntries(Object.entries(value));
}

test("the connection and persona probes have exactly five active guides", () => {
  const probes = ["capabilities.md", "connection.md", "format.md", "lowball.md", "persona.md"];
  exact("probes", probes);
  for (const name of probes) document("probes/" + name);
});

test("each RPE tool has exactly one guide, and built-ins come from RPH", () => {
  expect(new Set(RPE_V5_TOOL_NAMES).size).toBe(29);
  exact(".tools", RPE_V5_TOOL_NAMES.map(name => name + ".md"));
  const reader = guidanceText(GUIDANCE_ROOT, resolveShippedGuidanceDir());
  for (const name of RPE_V5_TOOL_NAMES) {
    const { header, body } = document(".tools/" + name + ".md");
    expect(header.name).toBe(name);
    expect(reader.tool(name)).toBe(body.trim());
    expect(header.description).toMatch(/\S+ \S+/);
    expect(header.doing).toMatch(/\S/);
    expect(body.trim().split(/\s+/).length, name).toBeGreaterThan(20);
  }
  for (const name of RPH_BUILTIN_TOOL_NAMES) {
    const path = resolve(resolveShippedGuidanceDir(), ".tools", name + ".md");
    expect(parseFrontmatter(readFileSync(path, "utf8")).header.description, name).toBeTruthy();
    expect(files).not.toContain(".tools/" + name + ".md");
  }
});

const listed = [...CORE_SKILLS, ...STUDIO_SKILLS.map(name => "studio/" + name)];
const fragments = ".skills/blueprints/fragments";
test("40 distinct craft guides, with active Blueprint fragments outside standing skill lists", () => {
  expect(new Set(CANONICAL_40_SKILLS).size).toBe(40);
  const paths = [...listed, ...Object.keys(BLUEPRINT_SKILLS).map(name => "blueprints/" + name)];
  exact(".skills", paths.map(path => path + "/SKILL.md"), files.filter(path => !path.startsWith(fragments + "/")));
  const bodies = new Set<string>();
  for (const path of paths) {
    const { body, header } = document(".skills/" + path + "/SKILL.md");
    expect(header.name).toBe(path.split("/").at(-1)!);
    expect(header.description).toMatch(/\S+ \S+/);
    const prose = body.replace(/^#.*$/gm, "").trim();
    expect(prose.split(/\s+/).length, path).toBeGreaterThan(80);
    bodies.add(prose);
  }
  expect(bodies.size).toBe(40);
  for (const [name, blueprints] of Object.entries(BLUEPRINT_SKILLS)) {
    const markdownPath = ".skills/blueprints/" + name + "/SKILL.md";
    expect(document(markdownPath).header).toMatchObject({
      blueprints, fragmentId: name, markdownPath, loadCondition: "scene_entity_present",
      audiences: ["gm_steward", "author_horizon", "workshop_architect"],
    });
  }
  includes(".skills/verse/SKILL.md", "scansion", "Invent no facts");
  includes(".skills/studio/bootstrap/SKILL.md", "AttendanceGraph", "RumorTransmissionGraph");
  includes(".skills/studio/rpe-rules-hooks/SKILL.md", "evolveState", "BlueprintBudgetFault");
});

test("12 active Blueprints each supply separate actor and steward guidanceFragments", () => {
  expect(new Set(CANONICAL_12_BLUEPRINT_IDS).size).toBe(12);
  exact(fragments, CANONICAL_12_BLUEPRINT_IDS.flatMap(id => [id + "-actor.md", id + "-steward.md"]));
  const bodies = new Set<string>();
  // Keep audience IDs, tool commands and Blueprint verbs out of actor prose, including the cue.
  const commands = /\b(?:\w+_\w+|bp\.\w+|adjudicat\w*|set the dc|advance the clock|make a ruling)\b/i;
  const backstage = /\b(?:gm|steward|author|workshop|blueprint|layer[\s\p{Pd}]*4|living horizons?|worldclock|competenceenvelope|trialcard)\b/iu;
  for (const blueprint of CANONICAL_12_BLUEPRINT_IDS) {
    for (const role of ["actor", "steward"]) {
      const actor = role === "actor";
      const fragmentId = blueprint + "-" + role;
      const markdownPath = fragments + "/" + fragmentId + ".md";
      const { header, body } = document(markdownPath);
      expect(header, markdownPath).toEqual({
        name: fragmentId, description: expect.stringMatching(/^[^.!?\n]+ [^.!?\n]+[.!?]$/),
        blueprint, fragmentId, audiences: actor ? ["pov_actor"] : ["gm_steward", "author_horizon", "workshop_architect"],
        loadCondition: "scene_entity_present", markdownPath,
      });
      if (actor) {
        const text = header.description + "\n" + body;
        expect(text, markdownPath).not.toMatch(commands);
        expect(text, markdownPath).not.toMatch(backstage);
      }
      const prose = body.replace(/^#.*$/gm, "").trim().split(/\s+/);
      expect(prose.length, fragmentId).toBeGreaterThanOrEqual(actor ? 60 : 90);
      bodies.add(prose.join(" "));
    }
  }
  expect(bodies.size).toBe(24);
  includes(".tools/bp_invoke.md", "schema", "audience", "granularity", "approvalPolicy", "pov_actor",
    "acting identity", "read-only", "trial preview", "approved commit", "receipt", "BlueprintBudgetFault", "rollbackConfirmed");
});

type Role = typeof CANONICAL_16_ROLES[number];
const company = "say listen window tool_search ";
const studio = "window tool_search file_read file_write ";
const gm = company + "world_graph_query canon_check canon_read epistemic_query reality_link reality_shift pose_move item_transfer " +
  "portal_set trial_roll clock_advance bp_invoke picture_draw friction";
const cast = "recall canon_read say listen whisper_bid desk_read desk_write cast_objection write_reply bp_invoke";
const grants: Record<Role, string> = {
  author: company + "chronicle_search chronicle_span world_graph_query epistemic_query canon_check canon_read write_reply " +
    "reply_edit reply_release lore_propose picture_draw friction macro_eval bp_invoke desk_read desk_write",
  "co-writer": company + "chronicle_search chronicle_span world_graph_query epistemic_query canon_check canon_read lore_propose friction",
  gm, "co-gm": gm,
  narrator: company + "write_reply chronicle_span canon_read picture_draw friction",
  editor: company + "reply_edit chronicle_search canon_check canon_read friction",
  keeper: company + "chronicle_search chronicle_span epistemic_query canon_read mind_consolidate growth_propose friction",
  clerk: company + "world_graph_query canon_check bp_invoke wiki_edit friction",
  director: company + "epistemic_query pose_move portal_set friction",
  referee: company + "trial_roll canon_check friction",
  character: cast, ensemble: cast, understudy: cast,
  assistant: studio + "chronicle_search chronicle_span world_graph_query epistemic_query canon_check canon_read lore_propose " +
    "macro_eval bp_invoke wiki_edit friction desk_read picture_draw",
  "workshop-architect": studio + "bp_invoke wiki_edit canon_check canon_read world_graph_query macro_eval lore_propose friction",
  "corpus-excavator": "file_read file_write",
};

const understudyPrompt = ".agents/understudy/system-prompt.md";
const castSeat = { tier: "cast", layers: [1, 3], rooms: ["play"], presence: "required", canon: "public", desk: "self" };
const studioSeat = { tier: "studio", rooms: [], outboundMcp: "OwnerGate" };
const briefed = { layers: [1, 2, 3], scope: "briefed", desk: "read_briefed" };
const assigned = "assigned_domain_or_place";
const seats: Record<Role, object> = {
  author: { rooms: ["company", "table", "play"], knots: "all", desk: "write_all", writer: "narrator" },
  "co-writer": {},
  gm: { rooms: ["company", "table"], outboundMcp: "OwnerGate" },
  "co-gm": { layers: [1, 2, 4], rooms: ["company", "table"], scope: assigned },
  narrator: briefed, editor: briefed,
  keeper: { phase: "post_reply", desk: "write_all" },
  clerk: { layers: [1, 2], phase: "post_reply" },
  director: { rooms: ["company", "play"], knots: "all" },
  referee: { layers: [1, 2, 3], rooms: ["table", "play"], scope: "active_scene", knots: "active_scene", desk: "read_scene_cast" },
  character: { ...castSeat, knots: "own", scope: "self", canon: "public_origin" },
  ensemble: { ...castSeat, knots: "member", scope: "memberEntityId", who: "memberEntityId", desk: "active_who" },
  understudy: { ...castSeat, knots: "player", scope: "player", modes: ["off", "mind", "spirit", "free"] },
  assistant: { ...studioSeat, session: "showrunner_desk", scope: "veil", mutations: "approvalPolicy" },
  "workshop-architect": { ...studioSeat, layers: [1, 2, 4], session: "workshop_forge" },
  "corpus-excavator": { tier: "studio", layers: ["SourceCorpus", "Staging"], rooms: [], desk: "staging",
    session: "ingestion", scope: "staging", plane: "worker-terminal" },
};

const actorLimits = { write_reply: { mode: "line", trusted: true }, bp_invoke: { audience: "pov_actor" } };
const steward = { bp_invoke: { audience: "gm_steward" } };
const limits: Partial<Record<Role, object>> = {
  author: { bp_invoke: { audience: "author_horizon" } },
  gm: steward, "co-gm": { ...steward, epistemic_query: { scope: assigned, minds: false } },
  narrator: { chronicle_span: { purpose: "voice" } }, editor: { reply_edit: { released: false } },
  keeper: { mind_consolidate: { scope: "actor_receipts" } },
  clerk: { bp_invoke: { audience: "gm_steward", scope: "bookkeeping" } },
  character: actorLimits, ensemble: actorLimits, understudy: actorLimits,
  assistant: { bp_invoke: { scope: "read_only" }, file_write: { scope: "drafts" } },
  "workshop-architect": { bp_invoke: { audience: "workshop_architect" }, file_write: { scope: "workshop" } },
  "corpus-excavator": { file_read: { scope: "source_and_staging" }, file_write: { scope: "staging" } },
};

test("16 seats resolve with exact layers, rooms, desks, outbound gates, verbs and restrictions", async () => {
  const definitions = ["agent.yml", "tools.yml", "skills.yml", "system-prompt.md"];
  expect(new Set(CANONICAL_16_ROLES).size).toBe(16);
  exact(".agents", CANONICAL_16_ROLES.flatMap(role => definitions.map(f => role + "/" + f)));
  const offered = new Set<string>();
  const used = new Set<string>();
  for (const agent of CANONICAL_16_ROLES) {
    const [identity, tools, skills, prompt] = await Promise.all(definitions.map(async file => {
      const doc = await guidance.resolve(file, { agent });
      if (!doc || doc.disabled) throw Error(agent + "/" + file + " missing or disabled");
      if (file.endsWith(".yml")) {
        const expectedYaml = { ...fields(parseYaml(read(".agents/" + agent + "/" + file))) };
        delete expectedYaml.enabled;
        expect(doc.header).toEqual(expectedYaml);
      }
      return doc;
    }));
    expect(identity.header, agent).toEqual({
      role: agent, tier: "company", thinkingLevel: expect.stringMatching(/^(medium|high)$/),
      layers: [1, 2, 3, 4], rooms: ["company"], knots: "none", desk: "read_all", outboundMcp: false, ...seats[agent],
    });
    // A Pi AgentDoc.tools array is a closed selection. Unmentioned map keys can inherit grants.
    const expected = grants[agent].split(" ");
    const restrictions = limits[agent];
    const allowed = tools.header.tools;
    if (!Array.isArray(allowed)) throw Error(agent + " needs a closed tool list");
    expect(tools.header, agent).toEqual(restrictions ? { tools: allowed, restrictions } : { tools: allowed });
    expect([...allowed].sort(), agent).toEqual(expected.sort());
    const matrixEntry = Object.entries(SEAT_EPISTEMIC_MATRIX).find(([name]) =>
      (name === "Principal Character" ? "character" : name.toLowerCase().replaceAll(" ", "-")) === agent);
    expect(matrixEntry, "SEAT_EPISTEMIC_MATRIX entry for " + agent).toBeDefined();
    expect([...matrixEntry![1].tools].sort(), "SEAT_EPISTEMIC_MATRIX vs tools.yml for " + agent).toEqual([...allowed].sort());
    for (const name of allowed) used.add(name);
    const entries = fields(skills.header.skills);
    expect(skills.header).toEqual({ skills: entries });
    expect(Object.keys(entries).length, agent).toBeGreaterThan(0);
    for (const [name, level] of Object.entries(entries)) {
      expect(listed, agent).toContain(name);
      expect(level).toMatch(/^(listed|always)$/);
      offered.add(name);
    }
    expect(renderTemplate(prompt.body)).toEqual(prompt.body);
    expect(prompt.body.trim().split(/\s+/).length, agent).toBeGreaterThan(60);
  }
  expect([...offered].sort()).toEqual([...listed].sort());
  expect([...used].sort()).toEqual([...RPE_V5_TOOL_NAMES, ...RPH_BUILTIN_TOOL_NAMES].sort());
});

test("D165 belongs to independent lives and yields to player agency", async () => {
  for (const role of ["character", "ensemble"]) {
    includes(".agents/" + role + "/system-prompt.md", "D165", "Protagonist-Ego", "main character of your own lived life",
      "pride", "grudges", "leverage", "whisper_bid", "understudy");
  }
  includes(".agents/ensemble/system-prompt.md", "who = memberEntityId", "carry nothing across", "promotion");
  expect(files).not.toContain(".agents/character/understudy.md");
  includes(understudyPrompt, "supersedes D165 unconditionally", "off | mind | spirit | free", "No model call",
    "Interiority only", "@player", "stated words and intent", "delegated open span", 'playedBy: "understudy"',
    "Channel-1 Thought Firewall", "telepathy_intercept");
  expect(await guidance.prompt("cast-stakes", {})).toBe("");
  expect(guidanceText(GUIDANCE_ROOT).prompt("cast-stakes", {})).toBe("");
  expect(await guidance.prompt("cast-stakes", { pressure: "rent" })).toBe("Material pressure · rent");
  expect(await guidance.prompt("cast-stakes", { stakes: "home", pressure: "rent", friction: "credit" }))
    .toBe("Personal stakes · home\nMaterial pressure · rent\nFriction here · credit");
  includes(".prompts/salience-gate.md", "stateless", "read-only", "raw SensoryReceipt", "trippedStake", "only its raw");
  includes(".prompts/skills.md", "SKILL.md", "guidanceFragments", "only while active");
});

test("copy-on-override, company profiles and stable prompt slots", () => {
  const config = parseYaml(read("RPE-global.yml"));
  expect(config.schema).toBe("rpe_v5");
  exact("chat-defaults", ["WORLD.md", "WRITING.md", "SIMULATION.md", "TURN.md", "AGENTS.md", "BOUNDARIES.md", "SHOWRUNNER_NOTES.md"]);
  exact(".prompts", ["cast-stakes.md", "closing-craft-reminder.md", "salience-gate.md", "skills.md"]);
  exact(".rules", ["perceptions.md", "improvising.md", "sovereignty.md"]);
  expect(config.stack).toMatchObject({ layered: ["AGENTS"], off: [] });
  expect(config.promptSlots).toEqual({
    WORLD_LAW: 1, CRAFT_VOICE: 1, SCENE_FRAME: 2, ACTIVE_CANON: 2, PERSONA: 2, DIRECTOR_NOTE: 2,
    "OUTLET:*": 2, POST_HISTORY_CRAFT: 3,
  });
  const profiles = fields(config.profiles);
  expect(Object.keys(profiles).sort()).toEqual(["balanced-chapter", "fast-rehearsal", "max-literary"]);
  const selectors = ["author", "narrator", "gm", "principal_cast", "ensemble", "salience_gate", "excavator"];
  for (const profile of Object.values(profiles)) {
    expect(Object.keys(fields(profile)).sort()).toEqual([...selectors].sort());
    for (const setting of Object.values(fields(profile))) {
      expect(setting).toEqual({ connectionId: null, modelId: null, effort: expect.stringMatching(/^(low|medium|high|xhigh|max)$/) });
    }
  }
  includes("ALL-AGENTS.md", "0 Shipped Read-Only", "1 User Global", "2 World", "3 Branch/Rehearsal",
    "Copy-on-Override", "D39", "D58", "off:", "layered:", "D98", "let_go", "drop_to_ref", "bring_back", "handoff");
  includes("chat-defaults/AGENTS.md", "layered:");
  includes("chat-defaults/WORLD.md", "Hard Limits (What Never Happens Here)");
  const truth = read("chat-defaults/SIMULATION.md");
  expect(truth).toMatch(/0\. Active Tier-1 Retcon Fences.*\n1\. Established Story Prose & Settled Rolls.*\n2\. Layer-1 Enduring Canon.*\n3\. Active Tier-1 Blueprint Rules.*\n4\. World-Bound Common Sense/);
  includes("chat-defaults/SIMULATION.md", "Cold World (0.0)", "Plausible Drama (0.50", "Story First (1.0)",
    "off | narrative | detailed | simulation", "trial_roll", "TrialCard");
  includes(".rules/sovereignty.md", "Sovereignty Dial", "Per-Blueprint Granularity", "Settled Rolls");
});

test("the perceptual membrane applies to improvisation, secrets, memory and literary voice", () => {
  includes("ALL-AGENTS.md", "Enduring Canon", "Branch History", "Minds & Rumors", "Living Horizons",
    "Perceptual Membrane", "ProtectedUnknownLock", "{{#secret}}", "unclosed", "twin");
  includes(".rules/improvising.md", "canon_check", "ProtectedUnknownLock", "LOCKED_UNKNOWN", "spatial_conflict",
    "conservation", "provisional -> established -> canon");
  includes(".rules/perceptions.md", ">= 38 dB", "24 dB <= sound < 38 dB", "visual_only", "Channel-1 Thought Firewall",
    "CognitiveProvenance", "sourceReceiptIds", "syntheticOrigin", "agendaLens", "epistemicChain", "fidelityState",
    "scar | oath | secret", "warpedFrom");
  for (const path of ["ALL-AGENTS.md", "chat-defaults/WRITING.md", ".skills/voice/SKILL.md", ".skills/prose-craft/SKILL.md"]) {
    includes(path, "Anti-Exposition", "Anti-Clinical Voice");
  }
  includes("chat-defaults/WRITING.md", "speakerSpans", "speakerEntityId");
});

test("each of the 20 situations is reachable from TURN and carries its own obligations", () => {
  expect(new Set(CANONICAL_20_WORKFLOWS).size).toBe(20);
  exact("workflows", CANONICAL_20_WORKFLOWS.map(name => name + ".md"));
  const turn = "chat-defaults/TURN.md";
  includes(turn, "Phase A", "A.0", "A.1", "Phase B1", "Phase B2", "D63", "D64", "ReplyDraft", "write_reply",
    "reply_edit", "expectedRevision", "reply_release", "through", "Dual-mode", "(((OOC)))", "Inline 5a", "Standalone 5b");
  const obligations: Record<typeof CANONICAL_20_WORKFLOWS[number], string[]> = {
    new: ["D63", "A.0", "B1", "B2"], line: ["cast.line", "write_reply", "Keeper"], scene: ["one or two", "Narrator"],
    production: ["Beat Outline", "campfire", "tabletop", "ReplyDraft"], skip: ["weather", "hinges", "told"],
    ruling: ["0 ms", "zero diegetic beats"], swipe: ["another_telling", "play_carry", "afresh", "feedback"],
    revise: ["verbatim", "revision_drop", "Rebase", "wake: false"], continue: ["joined", "same turn"],
    prefill: ["prefix", "canon_check"], impersonate: ["off", "mind", "spirit", "free", "@player"],
    edited: ["absolute canon", "wake: false"], earlier: ["downstream", "wake: false"], delete: ["parent turn", "ghost memories"],
    unplayed: ["Keeper", "Clerk", "B2"], group: ["muted", "seat_forbidden"], request: ["pass_time", "before narration"],
    "no-premise": ["Co-Writer", "Opening Contract"], "base-older": ["Keeper", "Layer 3"], growth: ["accept or strike", "Tier 3"],
  };
  for (const name of CANONICAL_20_WORKFLOWS) {
    includes(turn, "`" + name + "`");
    const path = "workflows/" + name + ".md";
    expect(document(path).header).toMatchObject({ situations: [name], when: expect.stringMatching(/\S/) });
    includes(path, ...obligations[name]);
  }
  expect(document("workflows/production.md").header.requires).toEqual({ outline: "locked" });
});

test("shipped prose contains no retired host or tool language, scaffolding or speaker markup", () => {
  const retired = /wi_state|bulk[-_]hide|lumiverse|minds_carried|gm_parts|world_search|game\s+master|world_(?:query|apply)|cast_(?:query|update)|chat_(?:read|search)|4\.1\.1/i;
  const unwanted = /<\s*\/?font\b|\b(?:TODO|TBD|FIXME|placeholder|as you know|as an AI|processing trauma|attachment style|emotional boundary)\b/i;
  expect(files.filter(path => [retired, unwanted].some(pattern => pattern.test(path + "\n" + read(path))))).toEqual([]);
});

test("guidance carries no game or publisher names", () => {
  const names = /\b(?:d\s*(?:&|and|n)\s*d|dungeons\s*(?:&|and)\s*dragons|pathfinder|paizo|wizards of the coast|wotc|gurps|fate|shadowrun|call of cthulhu|blades in the dark|pbta|powered by the apocalypse|spheres of power)\b/i;
  expect(files.filter(path => names.test((path + "\n" + read(path)).replace(/[\s_-]+/g, " ")))).toEqual([]);
});

test("private vocabulary stays out of guidance and its checks, including linked worktrees", () => {
  if (!existsSync(resolve(project, ".git"))) return;
  const git = Bun.spawnSync(["git", "rev-parse", "--git-common-dir"], { cwd: project });
  expect(git.exitCode).toBe(0);
  const terms = resolve(project, git.stdout.toString().trim(), "info/private-terms.regex");
  if (!existsSync(terms)) return;
  const tests = ["texts.test.ts", "rpe-v5-tools.ts"].map(name => readFileSync(resolve(import.meta.dir, name), "utf8"));
  // Match the local pre-push vocabulary without emitting a term or a matching passage.
  const cmd = Bun.which("rg") ? ["rg", "--no-config", "-aiq", "-f", terms, "-"] : ["grep", "-aiEq", "-f", terms];
  const result = Bun.spawnSync(cmd, { stdin: Buffer.from([all, ...tests].join("\n")) });
  expect(result.exitCode, "private terms scan must find no match").toBe(1);
});

// Inspect syntax rather than comments or serialized schemas. Carry the prompt
// destination through arrays, joins, branches, template spans and message parts.
function promptLines(source: ts.SourceFile) {
  const findings = new Set<number>();
  const target = /(?:prompt(?:s|text|parts?|template)?|instructions?|system|systemMessage|developerMessage|guidanceText|craftVoice)$/i;
  const destination = (name: string) => target.test(name.replace(/['"_-]/g, ""));
  const direct = /^(?:you (?:are|must|should|will)\b|your (?:role|task|job)\b|act as\b|stay in character\b|never (?:reveal|break|invent)\b)/i;
  // Follow file-local constants used as prompt fragments, including aliases.
  const constants = new Map<string, ts.Expression>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const decl of statement.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.initializer) constants.set(decl.name.text, decl.initializer);
    }
  }
  const examined = new Set<string>();
  function visit(node: ts.Node, writing = false) {
    if (ts.isThrowStatement(node)) writing = false;
    if (writing && ts.isIdentifier(node) && !examined.has(node.text)) {
      const init = constants.get(node.text);
      if (init && node.parent && (!ts.isPropertyAssignment(node.parent) || node.parent.name !== node)
          && !ts.isPropertyAccessExpression(node.parent)) {
        examined.add(node.text);
        visit(init, true);
      }
    }
    if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)
        || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
      writing ||= destination(node.name?.getText(source) ?? "");
    }
    if (ts.isCallExpression(node)) writing ||= destination(node.expression.getText(source));
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      writing ||= destination(node.left.getText(source));
    }
    if (ts.isObjectLiteralExpression(node)) {
      writing ||= node.properties.some(prop => ts.isPropertyAssignment(prop) && prop.name.getText(source).replace(/['"]/g, "") === "role"
        && ts.isStringLiteralLikeNode(prop.initializer) && /^(system|developer|user|assistant)$/.test(prop.initializer.text));
    }
    if (ts.isStringLiteralLikeNode(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      const text = node.text.trim();
      if (direct.test(text) || (writing && /\p{L}\s+\p{L}|\p{L}[!?.。]$/u.test(text))) {
        findings.add(source.text.slice(0, node.getStart(source)).split("\n").length);
      }
    }
    node.forEachChild(child => visit(child, writing));
  }
  visit(source);
  return [...findings];
}

test("supervisor, kernel, macros, minds, pipeline, wiki, Blueprints, ingestion and API have no embedded model prompts", async () => {
  const active = inventory("src/{supervisor,kernel,macros,minds,pipeline,wiki,blueprints,ingestion,api}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", project);
  // A virtual source exercises the detector even on a branch awaiting its first
  // source merge. TypeScript 7 parses just these files, without a dependency walk.
  const config = resolve(project, "tsconfig.guidance.json");
  const probe = resolve(project, "guidance-probe.ts");
  const virtual = new Map([
    [config, JSON.stringify({ compilerOptions: { noLib: true, noResolve: true, allowJs: true, types: [] }, files: [probe, ...active] })],
    [probe, [
      '// const systemPrompt = "one two";',
      'const reference = { prompt: ".prompts/cast-stakes.md", message: "missing record" };',
      'const systemPrompt = "one two";',
      'const msg = { role: "system", content: [{ text: "three four" }] };',
      'const instructions = `${name} five six`;',
      'const part = "seven eight";',
      'function compileSeatPrompt() { throw new RangeError("Tier 3 exceeds the live seat budget"); }',
      'const SYSTEM_PROMPT_TEXT = [part].join("");',
    ].join("\n")],
  ]);
  const api = new API({ cwd: project, fs: {
    fileExists: path => virtual.has(path) || undefined,
    readFile: path => virtual.get(path),
  } });
  try {
    const snapshot = await api.updateSnapshot({ openProjects: [config] });
    try {
      const program = snapshot.getProject(config)?.program;
      if (!program) throw Error("Missing guidance scan project");
      const violations: string[] = [];
      for (const file of [probe, ...active]) {
        const source = await program.getSourceFile(resolve(project, file));
        if (!source) throw Error("Unparsed source " + file);
        const lines = promptLines(source);
        if (file === probe) expect(lines).toEqual([3, 4, 5, 6]);
        else for (const line of lines) violations.push(file + ":" + line);
      }
      expect(violations).toEqual([]);
    } finally {
      await snapshot.dispose();
    }
  } finally {
    await api.close();
  }
});
