// The operation reference: docs/operations.md, generated from the engine's tools as they are registered.
//
//   bun scripts/operations.ts            writes docs/operations.md
//   bun scripts/operations.ts --check    exits 1 when the committed file differs from a fresh build
//
// Every everyday operation of `world_apply` and every searchable tool, each with what it takes and a
// worked example: the operations and tools as `src/iface/` registers them (their arguments' shapes,
// what they need, their lanes, their examples), and their words as their files in `guidance/.tools/`
// say them. Nothing here describes a tool in words of its own.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createRegistry } from "../src/engine/registry-impl";
import { OPERATION_PROPERTIES, OPERATIONS, SCENE_FROM_NOTHING } from "../src/iface/apply";
import type { ToolSpec } from "../src/iface/kit";
import { MAP_TOOLS } from "../src/iface/maptools";
import { SEARCHABLE_TOOLS } from "../src/iface/searchable";
import { PROVENANCE_PROPERTIES } from "../src/iface/source";
import { ENGINE_TOOLS, FIXED_TOOLS, REALITY_ARG, realityWords } from "../src/iface/tools";
import { Lines, shippedTexts, type ToolText, toolText } from "../src/iface/texts";
import { KIT_PART, LEVELS } from "../src/assistant/kit";
import { FAMILIES } from "../src/assistant/tools/list";
import type { JsonObject, JsonValue } from "../src/shared/json";
import { ALL_PACKS } from "../src/packs/index";

const ROOT = resolve(import.meta.dir, "..");
export const OPERATIONS_PATH = join(ROOT, "docs/operations.md");

const isObject = (v: JsonValue | undefined): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v);

/** An argument's shape in words a reader knows. */
function shapeOf(schema: JsonObject): string {
  if (Array.isArray(schema.enum)) return `one of ${schema.enum.map(String).join(", ")}`;
  if (Array.isArray(schema.anyOf)) {
    const consts = schema.anyOf.filter((s): s is JsonObject => isObject(s) && "const" in s);
    const others = schema.anyOf.filter((s) => !(isObject(s) && "const" in s)).map((s) => (isObject(s) ? shapeOf(s) : "any value"));
    return [...(consts.length > 0 ? [`one of ${consts.map((s) => String(s.const)).join(", ")}`] : []), ...others].join(", or ");
  }
  switch (schema.type) {
    case "string":
      return "text";
    case "number":
      return "number";
    case "integer":
      return "whole number";
    case "boolean":
      return "true or false";
    case "array":
      return `list of ${isObject(schema.items) ? shapeOf(schema.items) : "any value"}`;
    case "object":
      return isObject(schema.properties) ? `object: ${Object.keys(schema.properties).join(", ")}` : "object";
    default:
      return "any value";
  }
}

/** A table cell: one line, with its bars kept as text. */
const cell = (text: string): string => text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();

/**
 * A tool's guide (`guidance/.tools/<tool>.guide.md`), read for the words its file no longer holds: the line of each
 * heading `### name (its one line)`, and each argument's line `- \`name\`: what it is`, by the section it stands in.
 */
class Guide {
  /** Each section's argument lines, by the section's name (`move`, `Every operation`). */
  private readonly sections = new Map<string, Map<string, string>>();
  /** Each heading's one line, by its name (`move` → `go somewhere, others along`). */
  readonly lines = new Map<string, string>();

  constructor(text: string) {
    let section = new Map<string, string>();
    for (const line of text.split("\n")) {
      const heading = /^#{2,3} ([^(]+?)(?: \((.*)\))?$/.exec(line);
      if (heading?.[1] !== undefined) {
        section = new Map();
        this.sections.set(heading[1], section);
        if (heading[2] !== undefined) this.lines.set(heading[1], heading[2]);
        continue;
      }
      const argument = /^- `([A-Za-z_]+)`: (.+)$/.exec(line);
      if (argument?.[1] !== undefined && argument[2] !== undefined && !section.has(argument[1])) section.set(argument[1], argument[2]);
    }
  }

  /** An argument's line in a section, else in the guide's `Every operation`. */
  in(name: string, arg: string): string | undefined {
    return this.sections.get(name)?.get(arg) ?? this.sections.get("Every operation")?.get(arg);
  }

  /** An argument's first line anywhere in the guide. */
  first(arg: string): string | undefined {
    for (const section of this.sections.values()) if (section.has(arg)) return section.get(arg);
    return undefined;
  }
}

/** A tool's file read, with its guide (empty where it has none). */
type Worded = ToolText & { guide: Guide };

/** Each tool's file, read: its words for the model and for each argument, and its guide. */
async function textsOf(names: readonly string[]): Promise<Map<string, Worded>> {
  const files = shippedTexts();
  const out = new Map<string, Worded>();
  for (const name of names) {
    const text = await files.read("tools", name);
    if (text === undefined) throw new Error(`guidance/.tools/${name}.md is missing`);
    out.set(name, { ...toolText(text, `${name}.md`), guide: new Guide((await files.read("tools", `${name}.guide`)) ?? "") });
  }
  return out;
}

/** What each operation is, by operation: the parenthesis after its name in `world_apply`'s `op` argument (`move (go somewhere, others along)`), else the one line of its heading in the guide. */
function operationLines(apply: Worded): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of (apply.arguments["operations.op"] ?? "").matchAll(/([a-z_]+) \(([^()]+)\)/g)) if (m[1] !== undefined && m[2] !== undefined) out.set(m[1], m[2]);
  for (const [name, line] of apply.guide.lines) if (!out.has(name)) out.set(name, line);
  return out;
}

function everydaySection(apply: Worded, said: ReadonlyMap<string, string>, sources: ReadonlyMap<string, string>): string[] {
  const of = apply.arguments;
  /** An argument's words for an operation: the file's, else the guide's for that operation. */
  const words = (op: string, arg: string): string => of[`operations.${arg}`] ?? apply.guide.in(op, arg) ?? "";
  const lines = [
    "## Everyday operations",
    "",
    "Each is one item of `world_apply`'s `operations` list, named by `op`. A call's operations are applied in order and recorded in one write; a later one may name what an earlier one made.",
    "",
    "An operation whose entry says it takes its provenance takes these three arguments:",
    "",
    "| Argument | Shape | What it is |",
    "|---|---|---|",
    ...Object.entries(PROVENANCE_PROPERTIES).map(([arg, schema]) => `| \`${arg}\` | ${cell(shapeOf(OPERATION_PROPERTIES[arg] ?? schema))} | ${cell(words("Every operation", arg))} |`),
    "",
    "A scene set from nothing in one call (an island, a kitchen on it, two people there, a lamp):",
    "",
    "```json",
    JSON.stringify(SCENE_FROM_NOTHING, null, 2),
    "```",
    "",
  ];
  for (const op of OPERATIONS) {
    lines.push(`### ${op.name}`, "");
    const what = said.get(op.name);
    if (what !== undefined) lines.push(what, "");
    lines.push(`Lane: ${op.lane}.${op.needs.length > 0 ? ` Needs: ${op.needs.map((n) => `\`${n}\``).join(", ")}.` : ""}${op.provenance === false ? "" : " Takes its provenance."}`, "");
    lines.push("| Argument | Shape | What it is |", "|---|---|---|");
    for (const arg of op.takes) lines.push(`| \`${arg}\` | ${cell(shapeOf(OPERATION_PROPERTIES[arg] ?? {}))} | ${cell(words(op.name, arg))} |`);
    lines.push("", ...reportsLine(op.name, sources), "Worked example:", "", "```json", JSON.stringify({ operations: [op.example] }, null, 2), "```", "");
  }
  return lines;
}

/** Every source file of `src/iface/`, by its path from the repository, read once: where a tool's code is, for the reports it can give. */
function ifaceSources(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else if (entry.name.endsWith(".ts")) out.set(relative(ROOT, join(dir, entry.name)), readFileSync(join(dir, entry.name), "utf8"));
    }
  };
  walk(join(ROOT, "src/iface"));
  return out;
}

/** The reports the file that defines a tool or operation can give: every `report("name"` in it, with the file. */
function reportsLine(name: string, sources: ReadonlyMap<string, string>): string[] {
  const file = [...sources].find(([, text]) => text.includes(`name: "${name}"`));
  if (file === undefined) return [];
  const reports = [...new Set([...file[1].matchAll(/report\("([a-z_]+)"/g)].map((m) => m[1] as string))].sort();
  return reports.length === 0 ? [] : [`Reports its code (\`${file[0]}\`) can give: ${reports.map((r) => `\`${r}\``).join(", ")}.`, ""];
}

function toolEntry(spec: ToolSpec, text: Worded, sources: ReadonlyMap<string, string>): string[] {
  const own = Object.entries(spec.properties).filter(([arg]) => !(spec.tier === "write" && Object.hasOwn(PROVENANCE_PROPERTIES, arg)));
  const sourced = Object.keys(PROVENANCE_PROPERTIES).every((arg) => Object.hasOwn(spec.properties, arg));
  const lines = [`#### ${spec.name}`, "", text.description, "", spec.tier === "write" ? `Writes the ${spec.lane ?? "engine"} lane.${sourced ? "" : " Takes no provenance."}` : "Reads; changes nothing.", ""];
  if (own.length > 0) {
    lines.push("| Argument | Shape | Needed | What it is |", "|---|---|---|---|");
    for (const [arg, schema] of own) lines.push(`| \`${arg}\` | ${cell(shapeOf(schema))} | ${spec.required.includes(arg) ? "yes" : ""} | ${cell(text.arguments[arg] ?? text.guide.first(arg) ?? "")} |`);
    lines.push("");
  }
  return [...lines, ...reportsLine(spec.name, sources), "Worked example:", "", "```json", JSON.stringify(spec.example, null, 2), "```", ""];
}

/** The fixed tools besides `world_apply`, which the everyday operations are: reading the world, finding in it, and rolling. */
const FIXED_BESIDES_APPLY = FIXED_TOOLS.filter((t) => t.name !== "world_apply");

function fixedSection(texts: ReadonlyMap<string, Worded>, sources: ReadonlyMap<string, string>): string[] {
  return ["## Fixed tools", "", "The agents' own list holds these with `world_apply`: read the tree at a point and depth, find by words, and roll.", "", ...FIXED_BESIDES_APPLY.flatMap((spec) => toolEntry(spec, texts.get(spec.name) as Worded, sources))];
}

function searchableSection(texts: ReadonlyMap<string, Worded>, sources: ReadonlyMap<string, string>): string[] {
  const lines = ["## Searchable tools", "", "Found by `tool_search` and called through `tool_use`, family by family. Every write also takes the provenance of an everyday operation (`source`, `precision`, `standing`), unless its entry says it takes none.", ""];
  const families = [...new Set(SEARCHABLE_TOOLS.map((t) => t.family))];
  for (const family of families) {
    lines.push(`### ${family}`, "");
    for (const spec of SEARCHABLE_TOOLS.filter((t) => t.family === family)) lines.push(...toolEntry(spec, texts.get(spec.name) as Worded, sources));
  }
  return lines;
}

function mapSection(texts: ReadonlyMap<string, Worded>, sources: ReadonlyMap<string, string>): string[] {
  return ["## Map tools", "", "Found by `tool_search` as the searchable tools are: lay a room, place people and things on its squares, edit it, work its doors, show it and measure on it.", "", ...MAP_TOOLS.flatMap((spec) => toolEntry(spec, texts.get(spec.name) as Worded, sources))];
}

/** The Assistant's tools (`src/assistant/tools/`), family by family: offered to a talk alone, each with the kit's `chat` and `level` where it acts at one. */
async function assistantSection(): Promise<string[]> {
  const kit = Lines.parse((await shippedTexts().read("prompts", KIT_PART)) ?? "", `.prompts/${KIT_PART}.md`);
  const lines = ["## The Assistant's tools", "", "Offered to a talk alone, a thread of the Assistant (a chat's, or one of no chat), and found there by `tool_search`, family by family. A tool that acts at a chat or a level takes `chat` and `level`, the thread's chat by default.", ""];
  for (const family of FAMILIES) {
    lines.push(`### ${family.name}`, "");
    const texts = await textsOf(family.tools.map((t) => t.name));
    for (const spec of family.tools) {
      const text = texts.get(spec.name) as ToolText;
      const args: [string, JsonObject, string][] = Object.entries(spec.properties).map(([arg, schema]) => [arg, schema, text.arguments[arg] ?? ""]);
      if (spec.at !== undefined) args.push(["chat", { type: "string" }, text.arguments.chat ?? kit.line("arg_chat") ?? ""]);
      if (spec.at === "level") args.push(["level", { type: "string", enum: [...LEVELS] }, text.arguments.level ?? kit.line("arg_level") ?? ""]);
      lines.push(`#### ${spec.name}`, "", text.description, "", spec.tier === "write" ? "Changes what its receipt names." : "Reads; changes nothing.", "");
      if (args.length > 0) {
        lines.push("| Argument | Shape | Needed | What it is |", "|---|---|---|---|");
        for (const [arg, schema, said] of args) lines.push(`| \`${arg}\` | ${cell(shapeOf(schema))} | ${spec.required.includes(arg) || (arg === "chat" && spec.at === "chat") ? "yes" : ""} | ${cell(said)} |`);
        lines.push("");
      }
      lines.push("Worked example:", "", "```json", JSON.stringify(spec.example, null, 2), "```", "");
    }
  }
  return lines;
}

/** The families each domain skill's work is in; a tool of the family `reads` is placed by name. */
const SKILL_FAMILIES: Readonly<Record<string, readonly string[]>> = {
  economy: ["money", "business"],
  "items-and-wardrobe": ["things"],
  vehicles: ["vehicles"],
  "ruleset-and-sheets": ["checks", "people"],
  combat: ["fights"],
  "places-and-maps": ["map"],
  quests: [],
  time: ["time", "calendar"],
  groups: ["groups"],
};
const READS_IN: Readonly<Record<string, string>> = { items_access: "items-and-wardrobe", items_of: "items-and-wardrobe", orgs_list: "groups", orgs_read: "groups", people_regard: "ruleset-and-sheets", places_route: "places-and-maps", money_balances: "economy" };

/** Per domain skill: the operations and engine tools its text names, the packs' actions it names (which `act` carries out), the snake_case names it gives that are none of these (RPH's tools among them), and the tools of its families it does not name. */
function skillsSection(): string[] {
  const known = new Set([...OPERATIONS.map((o) => o.name), ...ENGINE_TOOLS.map((t) => t.name)]);
  const actions = new Set(createRegistry(ALL_PACKS).actions.keys());
  const lines = ["## What each domain skill names", "", "For each domain skill: the everyday operations and engine tools its text names in backticks; the packs' actions it names, which the `act` operation carries out; the names with an underscore it gives that are none of these (RPH's own tools among them: each one is for the skill's writer to check); and the engine tools of its families it does not name.", ""];
  for (const [skill, families] of Object.entries(SKILL_FAMILIES)) {
    const text = readFileSync(join(ROOT, "guidance/.skills", skill, "SKILL.md"), "utf8");
    const said = [...new Set([...text.matchAll(/`([a-z][a-z_]*)`/g)].map((m) => m[1] as string))];
    const named = said.filter((n) => known.has(n));
    const acted = said.filter((n) => !known.has(n) && actions.has(n));
    const unknown = said.filter((n) => !known.has(n) && !actions.has(n) && n.includes("_"));
    const mine = ENGINE_TOOLS.filter((t) => families.includes(t.family) || READS_IN[t.name] === skill).map((t) => t.name);
    const unsaid = mine.filter((n) => !said.includes(n));
    const list = (names: readonly string[]): string => (names.length === 0 ? "none" : names.map((n) => `\`${n}\``).join(", "));
    lines.push(`### ${skill}`, "", `- Names: ${list(named)}.`, `- Actions it names, carried out by \`act\`: ${list(acted)}.`, `- Names with no engine tool, operation or action of that name: ${list(unknown)}.`, `- Its families' tools it does not name: ${list(unsaid)}.`, "");
  }
  return lines;
}

export async function buildOperations(): Promise<string> {
  const texts = await textsOf(["world_apply", ...ENGINE_TOOLS.map((t) => t.name).filter((n) => n !== "world_apply")]);
  const sources = ifaceSources();
  const lines = [
    "# The engine's operations",
    "",
    "Generated by `bun scripts/operations.ts` from the engine's tools as `src/iface/` registers them, the Assistant's as `src/assistant/tools/` holds them, and their files in `guidance/.tools/`. Do not edit it by hand: change a tool or its file and run the script again (`--check` says whether this file is current).",
    "",
    `${OPERATIONS.length} everyday operations, ${FIXED_BESIDES_APPLY.length} more fixed tools, ${SEARCHABLE_TOOLS.length} searchable tools and ${MAP_TOOLS.length} map tools; and ${FAMILIES.flatMap((f) => f.tools).length} of the Assistant's tools.`,
    "",
    `Every engine tool (\`world_apply\` and every tool of the fixed, searchable and map sections) but those that act on the chat's own world (${ENGINE_TOOLS.filter((t) => t.ownWorld === true).map((t) => `\`${t.name}\``).join(", ")}) also takes \`${REALITY_ARG}\`, which its own table does not list: ${(await realityWords({ files: shippedTexts() })) ?? ""}`,
    "",
    ...everydaySection(texts.get("world_apply") as Worded, operationLines(texts.get("world_apply") as Worded), sources),
    ...fixedSection(texts, sources),
    ...searchableSection(texts, sources),
    ...mapSection(texts, sources),
    ...(await assistantSection()),
    ...skillsSection(),
  ];
  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
}

if (import.meta.main) {
  const text = await buildOperations();
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(OPERATIONS_PATH, "utf8");
    } catch {
      current = "";
    }
    if (current !== text) {
      console.log("docs/operations.md differs from a fresh build; run `bun scripts/operations.ts`");
      process.exit(1);
    }
    console.log("docs/operations.md is current");
  } else {
    writeFileSync(OPERATIONS_PATH, text);
    console.log(`wrote ${OPERATIONS_PATH} (${text.length} bytes)`);
  }
}
