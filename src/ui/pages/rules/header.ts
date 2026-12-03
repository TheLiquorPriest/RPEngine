// A rule's header in words (plan §5.4): the file's front matter read for what the rule looks at and what it does, so the page says in plain
// words what triggers it and where it is used. RPH reads the file for what holds; this only says what the header says, and a header it cannot
// read says nothing. The Files page reads any file's header so too, for what the file is for.

import type { RuleView } from "../../../shared/api";

/** A rule file split into its header's fields (each as written) and its text. */
export interface RuleFile {
  fields: ReadonlyMap<string, string>;
  body: string;
}

const KEY = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/;

/** The header of a file (between the two `---` lines) as `name: value` lines, and the text after it; a list written a line an item (`- gm`) is read as `[gm, …]`. A file with no header has none. */
export function ruleFileOf(text: string): RuleFile {
  const source = (text.startsWith("\uFEFF") ? text.slice(1) : text).replace(/\r\n?/g, "\n");
  const open = /^---[ \t]*\n/.exec(source);
  if (open === null) return { fields: new Map(), body: source };
  const rest = source.slice(open[0].length);
  const close = /(^|\n)---[ \t]*(\n|$)/.exec(rest);
  if (close === null) return { fields: new Map(), body: source };
  const fields = new Map<string, string>();
  const lines = rest.slice(0, close.index + (close[1] === "" ? 0 : 1)).split("\n");
  lines.forEach((line, at) => {
    if (line.startsWith("#") || line.startsWith(" ")) return;
    const found = KEY.exec(line);
    if (found === null || fields.has(found[1] as string)) return;
    const value = unquoted((found[2] as string).trim());
    fields.set(found[1] as string, value === "" ? blockListAfter(lines, at) : value);
  });
  return { fields, body: rest.slice(close.index + close[0].length) };
}

/** The items of a list written a line an item under the line `at`, as a flow list; "" where none follows. */
function blockListAfter(lines: readonly string[], at: number): string {
  const items: string[] = [];
  for (const line of lines.slice(at + 1)) {
    const item = /^[ \t]+-[ \t]+(.*)$/.exec(line);
    if (item === null) break;
    items.push((item[1] as string).trim());
  }
  return items.length === 0 ? "" : `[${items.join(", ")}]`;
}

function unquoted(value: string): string {
  const q = value[0];
  return value.length >= 2 && (q === '"' || q === "'") && value.endsWith(q) ? value.slice(1, -1) : value;
}

/** A flow list `[a, b]` or a single name as its names. */
export function namesOf(value: string | undefined): string[] {
  if (value === undefined || value === "") return [];
  const inner = value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  return inner.split(",").map((n) => unquoted(n.trim())).filter((n) => n !== "");
}

const SCOPE_WORDS: Readonly<Record<string, string>> = { text: "the agent's text", thinking: "its thinking", reply: "the reply", arguments: "a tool's arguments", result: "a tool's result" };

function scopeWords(value: string | undefined): string {
  const names = namesOf(value);
  const list = names.length === 0 ? ["text"] : names;
  return list
    .map((n) => {
      const [kind, tool] = n.split(":");
      const words = SCOPE_WORDS[kind ?? ""] ?? n;
      return tool === undefined ? words : `${words} of ${tool}`;
    })
    .join(", ");
}

const MOMENT_WORDS: Readonly<Record<string, string>> = { "turn-start": "a turn's start", "run-start": "the start of each of its runs", "after-message": "the end of each message that made a call", "run-end": "a run's end", "before-compaction": "before a compaction" };

/** What triggers the rule, in a sentence or two, from its header. */
export function triggerWords(fields: ReadonlyMap<string, string>): string {
  const get = (name: string): string | undefined => fields.get(name);
  const repeat = get("repeat") === undefined ? "" : ` It may fire ${get("repeat")}.`;
  if (get("condition") !== undefined) {
    const stops = get("interrupt") === "never" ? "lets the writing finish and speaks after it" : "stops the call and adds its text";
    return `A pattern, \`${get("condition")}\`${get("case") === "ignore" ? " (case ignored)" : ""}, looked for in ${scopeWords(get("scope"))}; a match ${stops}${get("hold") === "true" ? ", and holds a tool's call until the rule has had its say" : ""}.${repeat}`;
  }
  if (get("question") !== undefined) return `A question put to a judging model${get("judge") === undefined ? " (the agent's own)" : ` on the connection ${get("judge")}`} about ${scopeWords(get("scope"))}: “${get("question")}” It fires on yes.${repeat}`;
  if (get("at") !== undefined) {
    const fact = get("fact") === undefined ? "" : ` while ${get("fact")} holds`;
    const command = get("command") === undefined ? "" : `, when the command ${get("command")} answers yes`;
    return `At ${MOMENT_WORDS[get("at") ?? ""] ?? get("at")}${fact}${command}.${repeat}`;
  }
  if (get("every") !== undefined) return `Every ${get("every")} turns${get("fact") === undefined ? "" : ` while ${get("fact")} holds`}.${repeat}`;
  const turns = namesOf(get("turns"));
  return turns.length === 0 ? "No trigger of its own: it is in the briefing of every turn." : `No trigger of its own: it is in the briefing of the turns of these kinds: ${turns.join(", ")}.`;
}

const KIND_TRIGGER_WORDS: Readonly<Record<NonNullable<RuleView["trigger"]>, string>> = {
  always: "in every briefing",
  pattern: "when its pattern is found",
  question: "when a judging model answers yes",
  moment: "at a moment of the run",
  command: "when its command answers yes",
  interval: "every few turns",
};

/** What triggers the rule in a few words, for its row: from its header where it was read, else from the kind of trigger RPH names. */
export function triggerShort(fields: ReadonlyMap<string, string> | null, kind: RuleView["trigger"]): string | null {
  const get = (name: string): string | undefined => fields?.get(name);
  const fact = get("fact") === undefined ? "" : ` while ${get("fact")}`;
  if (get("condition") !== undefined) return `when its pattern is found in ${scopeWords(get("scope"))}`;
  if (get("question") !== undefined) return `when a judging model answers yes about ${scopeWords(get("scope"))}`;
  if (get("at") !== undefined) return `at ${MOMENT_WORDS[get("at") ?? ""] ?? get("at")}${fact}`;
  if (get("every") !== undefined) return `every ${get("every")} turns${fact}`;
  const turns = namesOf(get("turns"));
  if (turns.length > 0) return `in the briefing of ${turns.join(", ")} turns`;
  if (fields !== null && fields.size > 0) return KIND_TRIGGER_WORDS.always;
  return kind === undefined ? null : KIND_TRIGGER_WORDS[kind];
}

/** Whom a rule is for, in words: "every agent", or its agents by name. */
export function forWords(agents: RuleView["agents"]): string {
  return agents === "all" ? "for every agent" : agents.length === 0 ? "for no agent" : `for ${agents.join(", ")}`;
}

/** Where a rule is used, for its row: whom it is for, what triggers it, the files it needs and the skills it puts before its agents. */
export function whereWords(rule: Pick<RuleView, "agents" | "trigger" | "skills">, fields: ReadonlyMap<string, string> | null): string {
  const needs = namesOf(fields?.get("needs"));
  const skills = rule.skills ?? namesOf(fields?.get("skills"));
  return [
    forWords(rule.agents),
    triggerShort(fields, rule.trigger),
    needs.length === 0 ? null : `needs ${needs.join(", ")}`,
    skills.length === 0 ? null : `puts the skill${skills.length === 1 ? "" : "s"} ${skills.join(", ")}`,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

const FENCE = /^---[ \t]*$/;

/**
 * The file with its header's `agents:` line saying whom it is for (`all`, or the names as a list), every other line and the text as they
 * were: the line, with a list written under it a line an item, is replaced where it stands, put first in the header where there is none,
 * and a header made for it where the file has none.
 */
export function withAgents(text: string, agents: "all" | readonly string[]): string {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const source = text.slice(bom.length);
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const line = `agents: ${agents === "all" ? "all" : `[${agents.join(", ")}]`}`;
  const lines = source.split(eol);
  const close = FENCE.test(lines[0] ?? "") ? lines.findIndex((l, i) => i > 0 && FENCE.test(l)) : -1;
  if (close < 0) return `${bom}---${eol}${line}${eol}---${eol}${source}`;
  const at = lines.findIndex((l, i) => i > 0 && i < close && /^agents:/.test(l));
  if (at < 0) return bom + [lines[0], line, ...lines.slice(1)].join(eol);
  let end = at + 1;
  while (end < close && /^[ \t]/.test(lines[end] ?? "")) end += 1;
  return bom + [...lines.slice(0, at), line, ...lines.slice(end)].join(eol);
}
