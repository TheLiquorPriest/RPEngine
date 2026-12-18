// The guidance files RPE lays its own texts out by (plan §5.4, §14): a prompt part (`.prompts/`), a tool's description (`.tools/`) or
// a skill, in force for a scope. RPH's reader of the levels is its own and not a host's to import (`rp-harness/helpers`), so this one
// reads them as RPH does, through the file port: the nearest level that holds a file of the name, passing over one its levels' config
// switches off (`stack.off`). A part's header and body are laid out by RPH's one template renderer (`renderTemplate`, R-44), the header's
// fields the outermost, as every shipped part is; a part whose header says `format: lines` holds one `name: text` template per line.
// A file that cannot be read whole is no part, as RPH reads it: what it holds is not used. It is the application's, so every area
// that lays out its texts by the chat's guidance (the turn, the lore, the cast, the story, the operations, the tree) reads through it.
// Read as a definition (`as`), a part is worded as RPH words that definition's agents, by the rule RPH exports for a host
// (`ownName`, `wordingOf`, `mergedLineSet`): this reader finds the files, and the rule is RPH's alone.

import type { FilesPort, GuidanceKind, JsonObject, JsonValue, Layer, LayerLevel, UserScope } from "rp-harness/contracts";
import type { Scope } from "./host-contracts";
import { mergedLineSet, ownName, renderTemplate, wordingOf } from "rp-harness/helpers";

/** A value a template is filled with. */
export type Field = JsonValue;
/** The named fields a template is filled from. An absent or undefined field is absent. */
export type Fields = { readonly [name: string]: Field | undefined };

/** A guidance file's header, as `name: value` lines between two `---` lines at its top, and its body. */
export interface Split {
  header: Record<string, unknown>;
  body: string;
}

const FENCE = /^---[ \t]*$/;

/** Splits a guidance file. A header that does not parse throws, saying which file. */
export function splitFile(text: string, what: string): Split {
  const lines = (text.startsWith("\uFEFF") ? text.slice(1) : text).replace(/\r\n?/g, "\n").split("\n");
  if (!FENCE.test(lines[0] ?? "")) return { header: {}, body: lines.join("\n") };
  const end = lines.findIndex((line, i) => i > 0 && FENCE.test(line));
  if (end === -1) throw new Error(`${what}: the header that starts on line 1 has no closing line`);
  const parsed: unknown = Bun.YAML.parse(lines.slice(1, end).join("\n"));
  if (parsed !== null && parsed !== undefined && (typeof parsed !== "object" || Array.isArray(parsed))) throw new Error(`${what}: the header is not name: value lines`);
  return { header: (parsed ?? {}) as Record<string, unknown>, body: lines.slice(end + 1).join("\n") };
}

/** A template filled in: its text, and every field it put in that had no value. */
export interface Rendered {
  text: string;
  missing: string[];
}

interface PartBase {
  /** Its file's name, without `.md`. */
  name: string;
  kind: "prompts" | "tools";
  /** What it is, from its header. */
  description?: string;
  header: JsonObject;
  /** The file in force, as the agents' paths name it, and its level. */
  source: { path: string; level: LayerLevel };
}

export interface TemplatePart extends PartBase {
  format: "template";
  /** The body filled in; the header's fields are the outermost fields, and `fields` stand over them. */
  render(fields?: Fields): Rendered;
}

/** A part whose header says `format: lines`: one `name: text` template per line. */
export interface LinesPart extends PartBase {
  format: "lines";
  /** The lines' names, in the file's order. */
  names: string[];
  /** The lines as written (the file's body): what a keeper of text made from them compares, with the header, to know the lines changed. */
  text: string;
  /** Each line's template as written, by its name. */
  lines: ReadonlyMap<string, string>;
  /** For a definition's own lines merged over the general part of its name: the general file. */
  over?: PartBase["source"];
  /** One line filled in; undefined when the file holds no line of that name, which means it is not shown. */
  line(name: string, fields?: Fields): string | undefined;
}

export type PromptPart = TemplatePart | LinesPart;

/** A skill in force: its header's name and description, its whole header as read (fields a reader of it names, such as `relive:`), and its body as written. */
export interface Skill {
  name: string;
  description: string;
  header: Record<string, unknown>;
  body: string;
  source: { path: string; level: LayerLevel };
}

/** The guidance in force for a scope: each file read once for this load. */
export interface Guidance {
  readonly scope: Scope | UserScope;
  /** The prompt part in force of that name; undefined when there is none, it is switched off, or it does not read whole. */
  part(name: string): Promise<PromptPart | undefined>;
  /** A tool's description in force (`.tools/<name>.md`), as a part. */
  tool(name: string): Promise<PromptPart | undefined>;
  skill(name: string): Promise<Skill | undefined>;
  /** The same files, each part and tool's text as `definition`'s agents are worded by (RPH's rule, `rp-harness/helpers`): its own file of the name at any level over the general file at any level. */
  as(definition: string): Guidance;
}

/** A line of a `format: lines` part: a name of letters, digits, `_` and `-`, a colon, and its text. */
const LINE = /^([A-Za-z0-9_-]+):[ \t]?(.*)$/;
const KINDS: readonly GuidanceKind[] = ["agents", "skills", "rules", "hooks", "prompts", "tools", "workflows"];

/** A text filled in by RPH's renderer, the header's fields under `fields` (a field given as undefined leaves the header's); null where it does not parse. */
function filled(text: string, header: JsonObject, fields: Fields | undefined, path: string): Rendered | null {
  const given = Object.fromEntries(Object.entries(fields ?? {}).filter(([, value]) => value !== undefined));
  const done = renderTemplate(text, { ...header, ...given }, { path });
  return done.text === undefined ? null : { text: done.text, missing: done.missing };
}

/** A part as its file reads: undefined where its header or any template in it does not read. */
function partOf(text: string, name: string, kind: "prompts" | "tools", source: PartBase["source"]): PromptPart | undefined {
  let split: Split;
  try {
    split = splitFile(text, source.path);
  } catch {
    return undefined;
  }
  const header = split.header as JsonObject;
  const base: PartBase = { name, kind, ...(typeof header.description === "string" ? { description: header.description } : {}), header, source };
  if (header.format === "lines") {
    const lines = new Map<string, string>();
    for (const line of split.body.split("\n")) {
      const m = LINE.exec(line);
      if (m?.[1] !== undefined && !lines.has(m[1])) lines.set(m[1], (m[2] ?? "").trimEnd());
    }
    return { ...base, format: "lines", names: [...lines.keys()], lines, text: split.body, line: (line, fields) => {
      const said = lines.get(line);
      return said === undefined ? undefined : (filled(said, header, fields, source.path)?.text ?? undefined);
    } };
  }
  if (header.format !== undefined && header.format !== "template") return undefined;
  if (filled(split.body, header, {}, source.path) === null) return undefined;
  return { ...base, format: "template", render: (fields) => filled(split.body, header, fields, source.path) ?? { text: "", missing: [] } };
}

/** A `stack.off` entry as RPH keys it (`prompts/notices`), however it was written: with a mount, a level's own folder name, `.md` or `/SKILL.md`. */
function offKey(entry: string, layers: readonly Layer[]): string {
  let s = entry.trim().replace(/^(?:\.\/|\/)+/, "");
  const mounted = layers.find((l) => l.mount !== "" && s.startsWith(l.mount));
  if (mounted !== undefined) s = s.slice(mounted.mount.length);
  s = s.endsWith("/SKILL.md") ? s.slice(0, -"/SKILL.md".length) : s.endsWith(".md") ? s.slice(0, -".md".length) : s;
  const slash = s.indexOf("/");
  if (slash <= 0) return s;
  const folder = s.slice(0, slash);
  const kind = KINDS.find((k) => k === folder || layers.some((l) => l.folders?.[k]?.replace(/\/+$/, "") === folder));
  return kind === undefined ? s : `${kind}/${s.slice(slash + 1)}`;
}

export function loadGuidance(files: Pick<FilesPort, "layers" | "read"> & Partial<Pick<FilesPort, "find">>, scope: Scope | UserScope): Guidance {
  let layers: Promise<Layer[]> | undefined;
  let off: Promise<Set<string>> | undefined;
  const memo = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, make: () => Promise<T>): Promise<T> => {
    let made = memo.get(key) as Promise<T> | undefined;
    if (made === undefined) {
      made = make();
      memo.set(key, made);
    }
    return made;
  };
  const levels = (): Promise<Layer[]> => (layers ??= Promise.resolve(files.layers(scope)).then(all => [...all]));
  /** What the levels' config files switch off, as RPH keys it. */
  const switchedOff = (): Promise<Set<string>> =>
    (off ??= (async () => {
      const all = await levels();
      const names = new Set<string>();
      for (const layer of all) {
        if (layer.config === undefined) continue;
        const read = await files.read(scope, `${layer.mount}${layer.config}`);
        if (read.status !== "read") continue;
        let config: unknown;
        try {
          config = Bun.YAML.parse(read.text);
        } catch {
          continue;
        }
        const stack = typeof config === "object" && config !== null && !Array.isArray(config) ? (config as Record<string, unknown>).stack : undefined;
        const listed = typeof stack === "object" && stack !== null && !Array.isArray(stack) ? (stack as Record<string, unknown>).off : undefined;
        if (Array.isArray(listed)) for (const name of listed) if (typeof name === "string") names.add(offKey(name, all));
      }
      return names;
    })());
  /** Cached directory index per `(layer, kind)` (depth 2) so probing missing override layers does not issue hundreds of redundant `files.read` calls. */
  const layerIndex = (layer: Layer, kind: "prompts" | "tools" | "skills"): Promise<Set<string> | null> =>
    once(`index:${layer.level}:${kind}`, async () => {
      if (files.find === undefined) return null;
      const folder = layer.folders?.[kind]?.replace(/\/+$/, "");
      if (folder === undefined) return new Set<string>();
      const found = await files.find(scope, { by: "list", path: `${layer.mount}${folder}`, depth: 2, limit: Number.POSITIVE_INFINITY });
      if (found.status !== "found" || found.stopped?.limit !== undefined) return null;
      const set = new Set<string>();
      for (const hit of found.hits) {
        if (hit.type === "file") set.add(hit.path.toLowerCase());
      }
      return set;
    });
  /** The nearest level's file of a kind and name, unless switched off: its text and where it is. */
  const nearest = (kind: "prompts" | "tools" | "skills", name: string): Promise<{ text: string; path: string; level: LayerLevel } | undefined> =>
    once(`${kind}/${name}`, async () => {
      if ((await switchedOff()).has(`${kind}/${name}`)) return undefined;
      const depth = name.split("/").length + (kind === "skills" ? 1 : 0);
      for (const layer of [...(await levels())].reverse()) {
        const folder = layer.folders?.[kind]?.replace(/\/+$/, "");
        if (folder === undefined) continue;
        const path = `${layer.mount}${folder}/${name}${kind === "skills" ? "/SKILL.md" : ".md"}`;
        if (depth <= 2) {
          const indexed = await layerIndex(layer, kind);
          if (indexed !== null && !indexed.has(path.toLowerCase())) continue;
        }
        const read = await files.read(scope, path);
        if (read.status === "read") return { text: read.text, path, level: layer.level };
      }
      return undefined;
    });
  const part = async (kind: "prompts" | "tools", name: string): Promise<PromptPart | undefined> => {
    const found = await nearest(kind, name);
    return found === undefined ? undefined : partOf(found.text, name, kind, { path: found.path, level: found.level });
  };
  /** A part as `as`'s agents are worded by, by RPH's own rule (`wordingOf`): its own file of the name (`ownName`) over the general one, its own lines merged over general lines. */
  const worded = async (kind: "prompts" | "tools", name: string, as: string | undefined): Promise<PromptPart | undefined> => {
    const general = await part(kind, name);
    if (as === undefined) return general;
    const own = await part(kind, ownName(as, name));
    const wording = wordingOf(general, own);
    if (wording === "general" || own === undefined) return general;
    if (wording === "merged" && general?.format === "lines" && own.format === "lines") return mergedOver(general, own);
    return { ...own, name };
  };
  const read = (as: string | undefined): Guidance => ({
    scope,
    part: (name) => worded("prompts", name, as),
    tool: (name) => worded("tools", name, as),
    async skill(name) {
      const found = await nearest("skills", name);
      if (found === undefined) return undefined;
      try {
        const { header, body } = splitFile(found.text, found.path);
        return { name: typeof header.name === "string" ? header.name : name, description: typeof header.description === "string" ? header.description : "", header, body, source: { path: found.path, level: found.level } };
      } catch {
        return undefined;
      }
    },
    as: (definition) => read(definition),
  });
  return read(undefined);
}

/**
 * A definition's own part of lines over the general part of its name, as RPH merges them (`mergedLineSet`): each line its own file
 * has, each other the general file's, the general lines first; each line filled with its own file's header. The part is its own file,
 * as the pages show it, with the general one it stands over (`over`); its text is the merged lines, under both headers' fields.
 */
function mergedOver(general: LinesPart, own: LinesPart): LinesPart {
  const { names, lines } = mergedLineSet(general, own);
  return {
    ...own,
    name: general.name,
    header: { ...general.header, ...own.header },
    names,
    lines,
    text: names.map((name) => `${name}: ${lines.get(name) ?? ""}`).join("\n"),
    over: general.source,
    line: (name, fields) => (own.lines.has(name) ? own.line(name, fields) : general.line(name, fields)),
  };
}
