// His pins (STANDALONE-PLAN §15.2 "Pins", R-174; `4.01-definitions.md` §8.3): a file pinned in today's
// build for a definition (LumiAH's `FileEntry.pins` on a chat's notes and on his `~/` files; the agents
// engine's pin on a workspace file) is a pin in RPE: an entry under `pins` in that agent's `context.yml`
// at the chat's level (`agents/<agent>/context.yml`) or the global level (`.agents/<agent>/context.yml`),
// naming the carried file as that level's view names it, so that agent is handed the file whole at the
// start of each run. A pin for today's lead agent (`main`) is the Author's; a pin for a definition RPE
// has an agent of that name for is that agent's; a pin for one of his own definitions is kept under its
// name (the definition is carried switched off, so nobody is handed it until he switches it on), and a
// pin for a role RPE has no agent for is pinned for the Author; the last two are listed with that said.
// A later run puts what an earlier run put and removes it where today's side no longer pins it; a pin he
// took out in RPE is not put again.

import { mkdir, readdir, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readText, writeWhole } from "../app/disk";
import { yamlMapping } from "../app/yaml";
import { removeYamlKey, setYamlKey } from "../shared/definition-file";
import { isRecord } from "../shared/json";
import type { PinWanted } from "./own-files";

/** The agent today's lead agent is in RPE. */
const LEAD = "author";

/** What a run did with the pins of today's build. */
export interface PinsCarried {
  /** Pins written, each in its agent's `context.yml` at that level. */
  carried: number;
  /** Pins for a role RPE has no agent for, pinned for the Author: the file and the role it was pinned for in today's build. */
  forAuthor: { file: string; role: string }[];
  /** Pins for one of his own definitions, which is carried switched off: the file and the definition. */
  forOwn: { file: string; agent: string }[];
  /** Pins an earlier run put that he took out in RPE since: not put again. */
  takenOut: number;
  /** Pins an earlier run put that today's side no longer pins: taken out. */
  removed: number;
}

/** The identity a run keeps of a pin it put: its level's config, its file and its agent. */
const keyOf = (config: string, file: string, agent: string): string => `pin ${config}\u0000${file}\u0000${agent}`;

/** The agents RPE ships: folders (`agent.yml`, `identity.md`, `system-prompt.md`) and `.md` files of the shipped level's agents folder, by name. */
async function shippedAgents(dir: string): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".md")) {
        out.add(entry.name.slice(0, -3));
      } else if (entry.isDirectory() && entry.name !== "_all" && !entry.name.startsWith("_tier.") && !entry.name.startsWith("_lane.")) {
        const inner = await readdir(join(dir, entry.name)).catch((): string[] => []);
        if (inner.includes("agent.yml") || inner.includes("identity.md") || inner.includes("system-prompt.md")) out.add(entry.name);
      }
    }
  } catch {
    // Missing shipped agents folder.
  }
  return out;
}

/** Where an agent's `context.yml` lives for `config`: `.agents/<agent>/context.yml` at global, `agents/<agent>/context.yml` at a chat. */
function contextFileFor(config: string, globalConfig: string, agentsFolder: string, agent: string): { base: string; file: string } {
  const base = join(dirname(config), config === globalConfig ? agentsFolder : "agents");
  return { base, file: join(base, agent, "context.yml") };
}

/** Reads every file currently pinned `"on"` in `context.yml` text. */
function pinnedFilesIn(text: string, where: string): Set<string> {
  const out = new Set<string>();
  if (text.trim() === "") return out;
  const doc = yamlMapping(text, where);
  const pins = doc.pins;
  if (!isRecord(pins)) return out;
  for (const [file, val] of Object.entries(pins)) {
    const state = typeof val === "string" ? val : isRecord(val) && typeof val.state === "string" ? val.state : null;
    if (state === "on") out.add(file);
  }
  return out;
}

/**
 * Writes the pins `wanted` into each agent's `context.yml` at the level named by `config`. `globalConfig` is `RPE-global.yml`, where a pin
 * with no config belongs; `shipped` is the folder of the shipped agents; `own` the ids of his own definitions; `earlier` what earlier runs
 * put (`putPrints`). Answers what was done and the prints of what it put now (`keepPutPrints`).
 */
export async function carryPins(input: { wanted: readonly PinWanted[]; globalConfig: string; shipped: string; own: ReadonlySet<string>; earlier: ReadonlyMap<string, string>; agentsFolder?: string }): Promise<{ carried: PinsCarried; put: Map<string, string> }> {
  const agentsFolder = input.agentsFolder ?? ".agents";
  const known = await shippedAgents(input.shipped);
  const agentFor = (role: string): { agent: string; how: "own" | "ships" | "own definition" | "none" } => {
    if (role === "main") return { agent: LEAD, how: "own" };
    if (known.has(role)) return { agent: role, how: "ships" };
    if (input.own.has(role)) return { agent: role, how: "own definition" };
    return { agent: LEAD, how: "none" };
  };
  const out: PinsCarried = { carried: 0, forAuthor: [], forOwn: [], takenOut: 0, removed: 0 };
  const put = new Map<string, string>();
  const byTarget = new Map<string, { config: string; agent: string; wanted: { file: string; role: string; how: string }[] }>();
  const targetKey = (config: string, agent: string): string => `${config}\u0000${agent}`;
  const ensureTarget = (config: string, agent: string) => {
    const k = targetKey(config, agent);
    let entry = byTarget.get(k);
    if (entry === undefined) {
      entry = { config, agent, wanted: [] };
      byTarget.set(k, entry);
    }
    return entry;
  };
  for (const p of input.wanted) {
    const { agent, how } = agentFor(p.role);
    const config = p.config ?? input.globalConfig;
    const entry = ensureTarget(config, agent);
    if (!entry.wanted.some((x) => x.file === p.file)) entry.wanted.push({ file: p.file, role: p.role, how });
  }
  // An agent's `context.yml` an earlier run put pins in is looked at again, to take out what today's side no longer pins.
  for (const key of input.earlier.keys()) {
    const m = /^pin ([^\u0000]*)\u0000([^\u0000]*)\u0000([^\u0000]*)$/.exec(key);
    if (m !== null) ensureTarget(m[1] ?? "", m[3] ?? "");
  }
  for (const { config, agent, wanted } of byTarget.values()) {
    const { base, file: contextFile } = contextFileFor(config, input.globalConfig, agentsFolder, agent);
    const before = await readText(contextFile);
    let text = before ?? "";
    const now = pinnedFilesIn(text, contextFile);
    const wantedFiles = new Set(wanted.map((w) => w.file));
    let changed = false;
    // What an earlier run put here and today's side no longer pins goes, where it still stands.
    for (const key of input.earlier.keys()) {
      const m = /^pin ([^\u0000]*)\u0000([^\u0000]*)\u0000([^\u0000]*)$/.exec(key);
      if (m === null || m[1] !== config || m[3] !== agent) continue;
      const pinnedFile = m[2] ?? "";
      if (wantedFiles.has(pinnedFile)) continue;
      if (now.has(pinnedFile)) {
        text = removeYamlKey(text, ["pins", pinnedFile]);
        now.delete(pinnedFile);
        out.removed++;
        changed = true;
      }
    }
    for (const w of wanted) {
      const key = keyOf(config, w.file, agent);
      put.set(key, "1");
      if (now.has(w.file)) continue;
      if (input.earlier.has(key)) {
        out.takenOut++;
        continue;
      }
      text = setYamlKey(text, ["pins", w.file], "on");
      now.add(w.file);
      out.carried++;
      changed = true;
      if (w.how === "none") out.forAuthor.push({ file: w.file, role: w.role });
      else if (w.how === "own definition") out.forOwn.push({ file: w.file, agent });
    }
    if (!changed) continue;
    if (text.trim() === "") {
      if (before !== null) {
        await rm(contextFile, { force: true });
        for (let dir = dirname(contextFile); dir.startsWith(base) && dir !== base; dir = dirname(dir)) {
          try {
            await rmdir(dir);
          } catch {
            break;
          }
        }
      }
    } else {
      await mkdir(dirname(contextFile), { recursive: true });
      await writeWhole(contextFile, text);
    }
  }
  return { carried: out, put };
}
