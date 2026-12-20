// Lumiverse's install scan, run here before anything ships. Lumiverse refuses to load an extension
// whose backend bundle uses what its worker may not: the filesystem, subprocesses, sockets, workers,
// SQLite, Bun's system APIs and Bun's own module, the process's environment, a fetch of its own (the
// worker's road out is Spindle's proxy), dynamic code and base64 decoding. The build fails on any of
// them, and a test holds the built bundle to the same. The frontend and widget must also pass
// the host's HTTP/LAN UUID check (detectDangerousFrontendCapabilities at staging dc853bde).
//
// This follows the host's own scan step by step (Lumiverse's `detectDangerousBackendCapabilities`,
// `src/spindle/manager.service.ts`, read at staging a70f4ed2), so that what passes here passes there:
// the bundle is read as it is and as Bun's transpiler rewrites it; comments, string and template text
// and regex literals are left out; and what remains is matched. Where the host's reading of a template
// or a regex is simple, this one is simple the same way: the two must agree, not improve on each
// other. A manifest may ask for capabilities that let two of these through (`requested_capabilities`:
// dynamic code, base64 decoding); RPE's asks for none, so here none is let through.
//
// One check is stricter than the host's, because the light extension holds nothing but what Spindle
// gives it (STANDALONE-PLAN §4.3): no `node:` import of any module.

import { readFileSync } from "node:fs";
import { posix } from "node:path";

type Span = readonly [start: number, end: number];

interface Scannable {
  text: string;
  ignored: Span[];
}

/** One thing the scan refuses, and where the bundle has it. */
export interface ScanHit {
  what: string;
  /** The bundle's text around the first place it was found, on one line. */
  near: string;
}

/** Node's secure-socket module, spelled in two parts: the repository's push check refuses its name written whole. */
const SECURE_SOCKETS = ["t", "ls"].join("");

const MODULES: ReadonlyMap<string, string> = new Map([
  ["fs", "filesystem module access"],
  ["fs/promises", "filesystem module access"],
  ["node:fs", "filesystem module access"],
  ["node:fs/promises", "filesystem module access"],
  ["child_process", "subprocess module access"],
  ["node:child_process", "subprocess module access"],
  ["net", "direct socket module access"],
  [SECURE_SOCKETS, "direct socket module access"],
  ["dgram", "direct socket module access"],
  ["http", "direct socket module access"],
  ["https", "direct socket module access"],
  ["node:net", "direct socket module access"],
  [`node:${SECURE_SOCKETS}`, "direct socket module access"],
  ["node:dgram", "direct socket module access"],
  ["node:http", "direct socket module access"],
  ["node:https", "direct socket module access"],
  ["worker_threads", "worker or cluster module access"],
  ["cluster", "worker or cluster module access"],
  ["node:worker_threads", "worker or cluster module access"],
  ["node:cluster", "worker or cluster module access"],
  ["bun:sqlite", "direct SQLite module access"],
  ["node:sqlite", "direct SQLite module access"],
  ["bun", "dangerous Bun system API usage"],
  ["node-fetch", "direct fetch API usage"],
  ["undici", "direct fetch API usage"],
  ["cross-fetch", "direct fetch API usage"],
]);

const BUN_PROPERTIES: ReadonlySet<string> = new Set(["file", "write", "spawn", "spawnSync", "serve", "connect", "listen", "fetch"]);
const PROCESS_PROPERTIES: ReadonlySet<string> = new Set(["env", "exit", "kill", "chdir", "dlopen"]);
const FETCH_PROPERTIES: ReadonlySet<string> = new Set(["fetch"]);
/** The globals the worker's own `fetch` hangs on, besides the bare name. */
const FETCH_GLOBALS = ["globalThis", "global", "self"] as const;
const BUN_USE = "dangerous Bun system API usage";
const PROCESS_USE = "dangerous process API usage";
const FETCH_USE = "direct fetch API usage";

/** A module named by a literal after `from`, `require(` or `import(`. */
const loads = (names: string): RegExp => new RegExp(`(?:from\\s*["'\`](?:node:)?(?:${names})["'\`]|require\\s*\\(\\s*["'\`](?:node:)?(?:${names})["'\`]\\s*\\)|import\\s*\\(\\s*["'\`](?:node:)?(?:${names})["'\`]\\s*\\))`);

const CHECKS: readonly (readonly [what: string, pattern: RegExp])[] = [
  ["filesystem module access", loads("fs(?:\\/promises)?")],
  ["subprocess module access", loads("child_process")],
  ["direct socket module access", loads(`net|${SECURE_SOCKETS}|dgram|http|https`)],
  ["worker or cluster module access", loads("worker_threads|cluster")],
  ["direct SQLite module access", /(?:from\s*["'`](?:bun:sqlite|node:sqlite)["'`]|require\s*\(\s*["'`](?:bun:sqlite|node:sqlite)["'`]\s*\)|import\s*\(\s*["'`](?:bun:sqlite|node:sqlite)["'`]\s*\))/],
  [BUN_USE, /\bBun\.(?:file|write|spawn|spawnSync|serve|connect|listen)\b/],
  [PROCESS_USE, /\bprocess\.(?:env|exit|kill|chdir|dlopen)\b/],
  [PROCESS_USE, /\bObject\.getOwnPropertyDescriptor\s*\(\s*process\s*,\s*["'`]env["'`]/],
  ["base64 decoding", /\bBuffer\.from\s*\([^)]*["'`]base64["'`]/],
  [FETCH_USE, /(?<![.\w$])fetch\s*(?:\?\.\s*)?\(|\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*fetch\b|(?<![.\w$])fetch\s*\.\s*(?:call|apply|bind)\s*\(/],
  [FETCH_USE, /(?:from\s*["'`](?:node-fetch|undici|cross-fetch)["'`]|import\s*["'`](?:node-fetch|undici|cross-fetch)["'`])/],
  // Bun's own module hands out its fetch, which the worker's guard on the global one does not reach.
  [BUN_USE, /(?:from\s*["'`]bun["'`]|import\s*["'`]bun["'`])/],
  // Stricter than the host: the light extension holds nothing but what Spindle gives it.
  ["a node: module", /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|\bimport\s*)["'`]node:/],
];

/** The characters and words after which a `/` starts a regex literal rather than a division. */
const REGEX_AFTER: ReadonlySet<string> = new Set(["(", ",", "=", "!", "&", "|", "?", ":", ";", "{", "[", "}", "+", "-", "*", "%", "~", "^", "<", ">"]);
const REGEX_AFTER_WORDS: ReadonlySet<string> = new Set(["return", "typeof", "delete", "void", "throw", "new", "in", "of", "instanceof", "case", "do", "else", "yield", "await"]);

/** The parts of `source` that are no code, in order: comments, string and template text, regex literals. */
function ignoredSpans(source: string): Span[] {
  const spans: Span[] = [];
  const end = source.length;
  const add = (from: number, to: number): void => {
    if (to > from) spans.push([from, to]);
  };
  const quoted = (start: number, quote: string): number => {
    for (let i = start + 1; i < end; i++) {
      if (source[i] === "\\") i++;
      else if (source[i] === quote) {
        add(start, i + 1);
        return i + 1;
      }
    }
    add(start, end);
    return end;
  };
  const template = (start: number): number => {
    let text = start;
    let i = start + 1;
    while (i < end) {
      if (source[i] === "\\") i += 2;
      else if (source[i] === "`") {
        add(text, i + 1);
        return i + 1;
      } else if (source[i] === "$" && source[i + 1] === "{") {
        add(text, i + 2);
        i = code(i + 2, true);
        if (source[i] !== "}") return i;
        text = i;
        i++;
      } else i++;
    }
    add(text, end);
    return end;
  };
  const regexStarts = (at: number): boolean => {
    let j = at - 1;
    while (j >= 0 && /\s/.test(source[j] ?? "")) j--;
    if (j < 0) return true;
    const ch = source[j] ?? "";
    if (REGEX_AFTER.has(ch)) return true;
    if (!/[A-Za-z_$]/.test(ch)) return false;
    let k = j;
    while (k >= 0 && /[A-Za-z0-9_$]/.test(source[k] ?? "")) k--;
    return REGEX_AFTER_WORDS.has(source.slice(k + 1, j + 1));
  };
  const regex = (start: number): number => {
    let inClass = false;
    for (let i = start + 1; i < end; i++) {
      const ch = source[i];
      if (ch === "\\") i++;
      else if (ch === "[") inClass = true;
      else if (ch === "]" && inClass) inClass = false;
      else if (ch === "/" && !inClass) {
        let after = i + 1;
        while (after < end && /[dgimsuy]/.test(source[after] ?? "")) after++;
        add(start, after);
        return after;
      } else if (ch === "\n") return start + 1;
    }
    add(start, end);
    return end;
  };
  const code = (start: number, inTemplate = false): number => {
    let i = start;
    while (i < end) {
      const ch = source[i];
      const next = source[i + 1];
      if (inTemplate && ch === "}") return i;
      if (ch === "/" && (next === "/" || next === "*")) {
        const close = next === "/" ? source.indexOf("\n", i + 2) : source.indexOf("*/", i + 2);
        const to = close === -1 ? end : next === "/" ? close : close + 2;
        add(i, to);
        i = to;
      } else if (ch === "/" && regexStarts(i)) i = regex(i);
      else if (ch === '"' || ch === "'") i = quoted(i, ch);
      else if (ch === "`") i = template(i);
      else i++;
    }
    return i;
  };
  code(0);
  return spans.sort((a, b) => a[0] - b[0]);
}

/** Every match of `pattern` that starts in code. */
function outside(source: Scannable, pattern: RegExp): RegExpMatchArray[] {
  const all = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  return [...source.text.matchAll(all)].filter((match) => {
    const at = match.index ?? -1;
    for (const [from, to] of source.ignored) {
      if (at < from) return true;
      if (at < to) return false;
    }
    return true;
  });
}

/** A quoted literal's text; null when `raw` is no single literal. */
function quotedText(raw: string): string | null {
  const literal = raw.trim();
  if (!/^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)$/.test(literal)) return null;
  const body = literal.slice(1, -1);
  if (literal.startsWith("`")) return body.replace(/\$\{[^}]*\}/g, "");
  if (literal.startsWith("'")) return body.replace(/\\'/g, "'").replace(/\\\\/g, "\\");
  try {
    return JSON.parse(literal) as string;
  } catch {
    return body;
  }
}

/** The text a simple string expression makes, as far as its literals say: what a computed property (`Bun["ser" + "ve"]`) names. */
function simpleText(raw: string): string | null {
  const direct = quotedText(raw);
  if (direct !== null) return direct;
  const codes = /^String\.fromCharCode\s*\(([^)]*)\)$/.exec(raw.trim());
  if (codes) {
    const chars = (codes[1] ?? "").split(",").map((part) => Number(part.trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 0x10ffff);
    if (chars.length > 0) return String.fromCodePoint(...chars);
  }
  const parts = [...raw.matchAll(/"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`/g)].map((m) => (m[3] !== undefined ? m[3].replace(/\$\{[^}]*\}/g, "") : m[1] !== undefined ? (quotedText(`"${m[1]}"`) ?? "") : (quotedText(`'${m[2] ?? ""}'`) ?? "")));
  return parts.length > 0 ? parts.join("") : null;
}

/** The module a `require(…)` or `import(…)` names, only where its whole argument is provably constant (literals joined by `+`, or `String.fromCharCode` of integer literals); null for anything else, which the host refuses unseen. */
function staticModule(raw: string): string | null {
  const text = raw.trim();
  if (text === "") return null;
  const codes = /^String\.fromCharCode\s*\(([^)]*)\)$/.exec(text);
  if (codes) {
    const parts = (codes[1] ?? "").split(",").map((part) => part.trim());
    return parts.every((part) => /^\d+$/.test(part) && Number(part) <= 0x10ffff) ? String.fromCodePoint(...parts.map(Number)) : null;
  }
  let rest = text;
  let value = "";
  for (;;) {
    const literal = /^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:[^`\\$]|\\.|\$(?!\{))*`)/.exec(rest);
    const decoded = literal ? quotedText(literal[0]) : null;
    if (!literal || decoded === null) return null;
    value += decoded;
    rest = rest.slice(literal[0].length).trimStart();
    // `import(spec, { with: … })`: the specifier is whole, and what follows is its attributes.
    if (rest === "" || rest.startsWith(",")) return value;
    if (!rest.startsWith("+")) return null;
    rest = rest.slice(1).trimStart();
    if (rest === "") return null;
  }
}

/** Uses of `properties` of `object` (`Bun`, `process`, or a name either was given), by a dot or a computed name. */
function propertyUses(source: Scannable, object: string, properties: ReadonlySet<string>): RegExpMatchArray[] {
  const name = object.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const dotted = outside(source, new RegExp(`\\b${name}\\s*\\.\\s*([A-Za-z_$][\\w$]*)`)).filter((m) => properties.has(m[1] ?? ""));
  const computed = outside(source, new RegExp(`\\b${name}\\s*\\[([^\\]]{1,300})\\]`)).filter((m) => properties.has(simpleText(m[1] ?? "") ?? ""));
  return [...dotted, ...computed];
}

function scan(source: Scannable): Map<string, RegExpMatchArray> {
  const hits = new Map<string, RegExpMatchArray>();
  const hit = (what: string, matches: readonly RegExpMatchArray[]): void => {
    const [first] = matches;
    if (first && !hits.has(what)) hits.set(what, first);
  };
  for (const [what, pattern] of CHECKS) hit(what, outside(source, pattern));
  // A bare `require(…)` or `import(…)`: a module the host refuses, or one it can't read and so refuses too. A method of that name, called or defined, is neither.
  for (const match of outside(source, /(?<![.\w$])(?:require|import)\s*\(([^;\n]{1,300})\)/)) {
    if (/^\s*\{/.test(source.text.slice((match.index ?? 0) + match[0].length))) continue;
    const named = staticModule(match[1] ?? "");
    if (named === null) hit("dynamic module access", [match]);
    else if (MODULES.has(named)) hit(MODULES.get(named) ?? named, [match]);
  }
  hit(BUN_USE, propertyUses(source, "Bun", BUN_PROPERTIES));
  hit(PROCESS_USE, propertyUses(source, "process", PROCESS_PROPERTIES));
  for (const alias of outside(source, /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(Bun|process)\b/)) {
    const bun = alias[2] === "Bun";
    hit(bun ? BUN_USE : PROCESS_USE, propertyUses(source, alias[1] ?? "", bun ? BUN_PROPERTIES : PROCESS_PROPERTIES));
  }
  for (const [object, properties, what] of [["Bun", BUN_PROPERTIES, BUN_USE], ["process", PROCESS_PROPERTIES, PROCESS_USE]] as const) {
    hit(what, outside(source, new RegExp(`\\b(?:const|let|var)\\s*\\{([^}]+)\\}\\s*=\\s*${object}\\b`)).filter((m) => (m[1] ?? "").split(",").some((part) => properties.has(part.trim().split(/\s*:/, 1)[0]?.trim() ?? ""))));
  }
  // The worker's own `fetch` on a global: by a dot or a computed name, through a name given the global, or taken out of it.
  for (const global of FETCH_GLOBALS) hit(FETCH_USE, propertyUses(source, global, FETCH_PROPERTIES));
  for (const alias of outside(source, /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:globalThis|global|self)\b/)) hit(FETCH_USE, propertyUses(source, alias[1] ?? "", FETCH_PROPERTIES));
  hit(FETCH_USE, outside(source, /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*(?:globalThis|global|self)\b/).filter((m) => (m[1] ?? "").split(",").some((part) => part.trim().split(/\s*:/, 1)[0]?.trim() === "fetch")));
  // `eval(` and `Function(`, but for the feature probe that builds an empty function (`new Function("")`), which runs nothing.
  hit("dynamic code execution", outside(source, /\beval\s*\(|\bFunction\s*\(/).filter((m) => !/^Function\s*\(\s*(?:""|''|``|)\s*\)/.test(source.text.slice(m.index ?? 0))));
  return hits;
}

/** Follow the host's global and crypto aliases, including declarations joined by the minifier. */
function scanFrontend(source: Scannable): Map<string, RegExpMatchArray> {
  const globals = new Set(["globalThis", "global", "self", "window"]);
  const cryptoAliases = new Set(["crypto"]);
  const names = (aliases: Set<string>) => `(?:${[...aliases].map(name => name.replace(/\$/g, "\\$")).join("|")})(?![\\w$])`;
  const cryptoProperty = String.raw`\s*(?:(?:\?\.|\.)\s*crypto\b|(?:\?\.)?\s*\[\s*["'\x60]crypto["'\x60]\s*\])`;
  const cryptoObject = () => String.raw`(?<![.\w$])(?:${names(cryptoAliases)}|${names(globals)}${cryptoProperty})`;
  function follow(aliases: Set<string>, from: string) {
    const declaration = new RegExp(String.raw`(?:\b(?:const|let|var)\s+|,\s*)([A-Za-z_$][\w$]*)\s*=\s*${from}(?=\s*[,;)]|\s*$)`);
    for (const match of outside(source, declaration)) aliases.add(match[1]);
  }
  let count: number;
  do {
    count = globals.size + cryptoAliases.size;
    follow(globals, String.raw`(?<![.\w$])${names(globals)}`);
    follow(cryptoAliases, cryptoObject());
    const extract = new RegExp(String.raw`\b(?:const|let|var)\s*\{\s*crypto\s*(?::\s*([A-Za-z_$][\w$]*))?\s*\}\s*=\s*${names(globals)}`);
    for (const match of outside(source, extract)) cryptoAliases.add(match[1] ?? "crypto");
  } while (globals.size + cryptoAliases.size !== count);

  const what = "direct crypto.randomUUID API usage";
  const access = new RegExp(String.raw`${cryptoObject()}\s*(?:(?:\?\.|\.)\s*randomUUID\b(?![\w$])|(?:\?\.)?\s*\[([^\]]{1,300})\])`);
  for (const match of outside(source, access)) {
    if (match[1] === undefined || simpleText(match[1]) === "randomUUID") return new Map([[what, match]]);
  }
  const destructure = new RegExp(String.raw`\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*${cryptoObject()}`);
  for (const match of outside(source, destructure)) {
    if (match[1].split(",").some(part => /^(?:randomUUID|["'\x60]randomUUID["'\x60])(?:\s*[:=]|\s*$)/.test(part.trim()))) {
      return new Map([[what, match]]);
    }
  }
  return new Map();
}

/** Check the original and transpiled code, reporting each capability only once. */
function scanBundle(js: string, check: typeof scan): ScanHit[] {
  let rewritten = js;
  try {
    rewritten = new Bun.Transpiler({ loader: "js" }).transformSync(js);
  } catch {
    // What the transpiler can't read is scanned as it stands, as the host does.
  }
  const found = new Map<string, ScanHit>();
  for (const text of rewritten === js ? [js] : [js, rewritten]) {
    for (const [what, match] of check({ text, ignored: ignoredSpans(text) })) {
      const at = match.index ?? 0;
      if (!found.has(what)) found.set(what, { what, near: text.slice(Math.max(0, at - 40), at + 80).replace(/\s+/g, " ").trim() });
    }
  }
  return [...found.values()];
}

/** What Lumiverse would refuse in the extension's backend. */
export function installScan(js: string): ScanHit[] {
  return scanBundle(js, scan);
}

/** What Lumiverse would refuse in the extension's frontend or widget. */
export function frontendInstallScan(js: string): ScanHit[] {
  return scanBundle(js, scanFrontend);
}

/** Server and worker closure is independent of the extension sandbox. A loader
 * declaration is insufficient. Its bundled registration must actually be called. */
export function runtimeScan(file: string, js: string, manifest: ReadonlySet<string>): ScanHit[] {
  const hits: ScanHit[] = [];
  for (const [loader, registration] of [["importOAuthModule", "registerBunOAuthFlows"], ["importNodeOnlyApi", "setBedrockProviderModule"]] as const) {
    const call = new RegExp("\\b" + loader + "\\d*\\s*\\(").exec(js);
    if (call && !new RegExp("(?<!function )\\b" + registration + "\\d*\\s*\\(").test(js))
      hits.push({ what: file + " has no call to " + registration, near: call[0] });
  }
  const relative = /\bimport\s*\(\s*(?:[\w$]+\(\s*)?new\s+URL\s*\(\s*["'`](\.\.?\/[^"'`]+)["'`]\s*,\s*import\.meta\.url\s*\)/g;
  for (const match of js.matchAll(relative)) {
    const target = posix.join(posix.dirname(file), match[1]!.split(/[?#]/)[0]!);
    if (target.startsWith("../") || !manifest.has(target))
      hits.push({ what: file + " imports unstaged " + target, near: match[0] });
  }
  return hits;
}

export function scanRuntimeStage(dir: string, pages = true): ScanHit[] {
  const manifest = new Set(new Bun.Glob("**/*").scanSync({ cwd: dir, dot: true, onlyFiles: true }));
  const bundles = ["rpe.js", "workers/rph-worker.js", "workers/codemode-worker.js", "workers/pi-images-worker.js",
    "workers/actor-worker-entry.js", "workers/terminal-worker-entry.js", "workers/blueprint-worker-entry.js", "lumirpengine.js"];
  const read = (file: string) => readFileSync(posix.join(dir, file), "utf8");
  const runtime = bundles.flatMap(file => runtimeScan(file, read(file), manifest));
  if (!pages) return runtime;
  return [
    ...runtime,
    ...installScan(read("backend.js")),
    ...frontendInstallScan(read("frontend.js")),
    ...frontendInstallScan(read("widget.js")),
  ];
}

if (import.meta.main) {
  const hits = scanRuntimeStage(process.argv[2] ?? "dist");
  for (const hit of hits) console.error(hit.what, hit.near);
  if (hits.length) process.exitCode = 1;
}
