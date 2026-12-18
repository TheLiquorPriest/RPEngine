// PLAN §§1–3. The proof server sends actor-addressed steps to the installed worker.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { RphServiceOptions } from "../../../src/turn/rph/service";

export type Answer = Exclude<RphServiceOptions["faux"], boolean | undefined>[number];
export const SCRIPTED_MODEL = "scripted";

export function stepsFor(scripts: Readonly<Record<string, readonly Answer[]>>): Answer[] {
  return Object.entries(scripts).flatMap(([actor, steps]) =>
    steps.map(step => typeof step === "string" ? { actor, text: step } : { actor, ...step }));
}

export function ruling(text: string): Answer[] {
  return [
    { calls: [{ name: "workflow", args: { name: "ruling" } }] },
    { calls: [{ name: "reply_edit", args: { text } }] },
    { calls: [{ name: "reply_release", args: {} }] },
    "Closed.",
  ];
}

export interface Delays {
  firstThinking?: number;
  firstWord?: number;
  between?: number;
  end?: number;
}

export function definitionsOf(guidance: string): Map<string, string> {
  const folder = join(guidance, ".agents");
  const found = new Map<string, string>();
  for (const entry of readdirSync(folder)) {
    const full = join(folder, entry);
    if (statSync(full).isDirectory()) {
      if (entry.startsWith("_")) continue;
      if (!existsSync(join(full, "agent.yml"))) continue;
      const bodyFile = existsSync(join(full, "identity.md")) ? join(full, "identity.md") : join(full, "system-prompt.md");
      if (!existsSync(bodyFile)) throw new Error(`the shipped definition folder ${entry} has no identity.md or system-prompt.md to tell its agent by`);
      const text = readFileSync(bodyFile, "utf8").replace(/\r\n?/g, "\n");
      const opening = text.split("\n").map((line) => line.trim()).find((line) => line !== "" && !line.startsWith("#"));
      if (opening === undefined) throw new Error(`the shipped definition ${entry} has no body to tell its agent by`);
      found.set(entry, opening);
    } else if (entry.endsWith(".md")) {
      const text = readFileSync(full, "utf8").replace(/\r\n?/g, "\n");
      const lines = text.split("\n");
      const end = lines[0] === "---" ? lines.findIndex((line, i) => i > 0 && line === "---") : -1;
      const body = lines.slice(end + 1).map((line) => line.trim()).filter((line) => line !== "");
      // The first lines of the body that make a sentence of their own are what no other agent's definition holds.
      const opening = body.find((line) => !line.startsWith("#"));
      if (opening === undefined) throw new Error(`the shipped definition ${entry} has no body to tell its agent by`);
      found.set(entry.replace(/\.md$/, ""), opening);
    }
  }
  return found;
}

/** The agent a request is, from the system messages it carries; null for none or more than one. */
export function identify(messages: readonly { role: string; content: unknown }[], definitions: ReadonlyMap<string, string>): { agent: string } | { fault: string } {
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n");
  const held = [...definitions].filter(([, opening]) => system.includes(opening)).map(([name]) => name);
  const [one] = held;
  if (held.length === 1 && one !== undefined) return { agent: one };
  return { fault: held.length === 0 ? "no agent of the shipped set is recognised in this request: none of their definitions' opening words is in its system messages" : `this request holds the definitions of ${held.join(" and ")}: it is not one agent's` };
}
