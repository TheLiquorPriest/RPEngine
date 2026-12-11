// The shipped guidance as RPH's own loader reads it: RPH's `guidance/` first, RPE's over it, RPE's
// `chat-defaults/` at the level's root (`shippedPlaces`, the one rule of the layout), as the shipped level
// of a folder host. The tests of the shipped texts run on this and never on a reading of their own, so
// what they find is what an agent is given. Holds no tests. Every name is invented.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, relative, sep } from "node:path";
import { loadGuidance, type Guidance } from "../../src/app/guidance";
import { createHarness, type Harness } from "rp-harness";
import { SHIPPED_GUIDANCE } from "rp-harness/helpers";
import type { DefinitionKeySource, DefinitionPartView, FactDef, FactValue, LayerLevel, RunAs, Scope } from "rp-harness/contract";
import { createFolderHost, type FolderHost } from "rp-harness/hosts/folder";
import { shippedPlaces } from "../../src/tree/shipped";

/** RPE's own shipped folder. */
export const RPE_FOLDER = resolve(import.meta.dir, "../../guidance");
/** RPH's, as RPE has it at its pin. */
export const RPH_FOLDER = SHIPPED_GUIDANCE;

export const USER = "reader";
export const CHARACTER = "hero";
export const CHAT = "c1";
export const SCOPE: Scope = { user: USER, chat: CHAT, session: "s1" };

/** The text of every file below a folder, by its path below it ("/" between names). */
function below(folder: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (at: string): void => {
    for (const name of readdirSync(join(folder, at))) {
      const path = at === "" ? name : `${at}/${name}`;
      if (statSync(join(folder, path)).isDirectory()) walk(path);
      else out.set(path, readFileSync(join(folder, path), "utf8"));
    }
  };
  walk("");
  return out;
}

/** The shipped level as RPE lays it: every file's place in it, and its text. */
export function shippedTexts(): Map<string, string> {
  const rph = below(RPH_FOLDER);
  const rpe = below(RPE_FOLDER);
  const out = new Map<string, string>();
  for (const place of shippedPlaces([...rph.keys()], [...rpe.keys()])) {
    const text = (place.from === "rph" ? rph : rpe).get(place.source);
    if (text === undefined) throw new Error(`${place.source} is in no shipped folder`);
    out.set(place.path, text);
  }
  return out;
}

/** The place of a file below RPE's folder in the shipped level (its `chat-defaults/` at the root). */
export function placeOf(rpePath: string): string {
  return rpePath.startsWith("chat-defaults/") ? rpePath.slice("chat-defaults/".length) : rpePath;
}

/**
 * What RPH's own loader gives beside the parts (its problems, rules, definitions and stack), which RPE's host reads no more (`src/app/guidance.ts`
 * reads parts only): read through RPH's harness over the same host (`openSet`).
 */
export interface LoaderGuidance extends Guidance {
  problems(): Promise<{ path: string; message: string }[]>;
  rules(): Promise<{ name: string; path: string; inForce: boolean; why?: string }[]>;
  definition(
    name: string,
    run?: RunAs,
  ): Promise<
    | {
        model?: string;
        effort?: string;
        tools: string[];
        reads: string[];
        given: string[];
        outOfReach: string[];
        writer?: string;
        starts?: string[];
        tier?: string;
        lane?: string;
        standing?: true;
        sources?: DefinitionKeySource[];
        parts?: DefinitionPartView[];
      }
    | undefined
  >;
  stack(agent: string, options?: { situations?: readonly string[]; run?: RunAs }): Promise<{ entries: { kind: string; where: string; left?: unknown; text?: string }[] }>;
}

export interface OpenSet {
  host: FolderHost;
  harness: Harness;
  scope: Scope;
  /** The guidance of the chat, as RPH loads it now. */
  guidance(): LoaderGuidance;
  /** Puts a file in a level of the tree, over what is there. */
  put(level: LayerLevel, path: string, text: string): void;
  /** The host's facts' values for the chat, from now on. */
  facts(values: Record<string, FactValue>): void;
  close(): Promise<void>;
}

export interface SetOptions {
  /** The facts the host declares (RPE's own, for a rule that tests one). */
  defs?: readonly FactDef[];
}

/** The folder of a level inside a test's directory. */
function levelDir(dir: string, level: LayerLevel): string {
  const files = join(dir, "files");
  if (level === "shipped") return join(files, "defaults");
  if (level === "global") return files;
  if (level === "character") return join(files, "chats", CHARACTER);
  return join(files, "chats", CHARACTER, CHAT);
}

/** A folder host over `texts` as its shipped level, for one chat. */
export async function openSet(texts: ReadonlyMap<string, string>, options: SetOptions = {}): Promise<OpenSet> {
  const dir = mkdtempSync(join(tmpdir(), "rpe-shipped-"));
  const put = (level: LayerLevel, path: string, text: string): void => {
    const at = join(levelDir(dir, level), ...path.split("/"));
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text, "utf8");
  };
  mkdirSync(levelDir(dir, "chat"), { recursive: true });
  // RPH's folder host reads a shipped level's workflows from `.workflows/`; RPE's shipped level keeps them in `workflows/` (`SHIPPED_FOLDERS`).
  for (const [path, text] of texts) put("shipped", path.startsWith("workflows/") ? `.${path}` : path, text);
  mkdirSync(join(dir, "host", "chats", CHAT), { recursive: true });
  writeFileSync(join(dir, "host", "chats", CHAT, "chat.json"), JSON.stringify({ character: CHARACTER }));
  const facts = (values: Record<string, FactValue>): void => writeFileSync(join(dir, "host", "facts.json"), JSON.stringify({ defs: options.defs ?? [], values: { [CHAT]: values } }));
  facts({});
  const host = await createFolderHost({ dir, user: USER });
  // RPH's harness over the same host gives what the loader's own reading of the set gives besides the parts: the problems it finds, the rules in force, each definition and each agent's stack.
  const harness = createHarness(host);
  // Bare FolderHost registers no RPE host tools; tool/family name checks against RPE's full registry run on the composed TurnBed in shipped.test.ts and purposes.test.ts.
  const UNKNOWN_HOST_TOOL = /and there is no (?:tool|family of tools) of that name\. It is left out\.$/;
  const guidance = (): LoaderGuidance => ({
    ...loadGuidance(host.files, SCOPE),
    problems: async () => (await harness.problems(SCOPE)).filter((p) => !UNKNOWN_HOST_TOOL.test(p.message)).map((p) => ({ path: p.path, message: p.message })),
    rules: async () => (await harness.rules.list(SCOPE)).map((r) => ({ name: r.name, path: r.path, inForce: r.inForce, ...(r.why === undefined ? {} : { why: r.why }) })),
    definition: async (name, run) => {
      const listed = (await harness.definitions.list(SCOPE, run)).find((d) => d.name === name);
      if (listed === undefined) return undefined;
      return {
        ...(listed.model === undefined ? {} : { model: listed.model }),
        ...(listed.effort === undefined ? {} : { effort: listed.effort }),
        tools: listed.tools,
        reads: listed.reads,
        given: listed.given,
        outOfReach: listed.outOfReach,
        ...(listed.writer === undefined ? {} : { writer: listed.writer }),
        ...(listed.starts === undefined ? {} : { starts: listed.starts }),
        ...(listed.tier === undefined ? {} : { tier: listed.tier }),
        ...(listed.lane === undefined ? {} : { lane: listed.lane }),
        ...(listed.standing === true ? { standing: true as const } : {}),
        ...(listed.sources === undefined ? {} : { sources: listed.sources }),
        ...(listed.parts === undefined ? {} : { parts: listed.parts }),
      };
    },
    stack: async (agent, opts) => ({ entries: await harness.definitions.stack(SCOPE, agent, opts) }),
  });
  return {
    host,
    harness,
    scope: SCOPE,
    guidance,
    put,
    facts,
    close: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A copy of the shipped texts with changes made: a file given new text, or taken out. */
export function changed(texts: ReadonlyMap<string, string>, changes: Record<string, string | null>): Map<string, string> {
  const out = new Map(texts);
  for (const [path, text] of Object.entries(changes)) {
    if (text === null) out.delete(path);
    else out.set(path, text);
  }
  return out;
}

/** Splits a file's text into its header (as a mapping) and its body, or no header. */
export function split(text: string): { header: Record<string, unknown> | null; body: string } {
  if (!text.startsWith("---\n")) return { header: null, body: text };
  const end = text.indexOf("\n---\n", 4);
  if (end < 0) throw new Error("the header is never closed");
  const header = Bun.YAML.parse(text.slice(4, end));
  if (header === null || typeof header !== "object" || Array.isArray(header)) throw new Error("the header is not a set of fields");
  return { header: header as Record<string, unknown>, body: text.slice(end + 5) };
}

/** A path relative to a folder, with "/" between names. */
export function rel(from: string, to: string): string {
  return relative(from, to).split(sep).join("/");
}
