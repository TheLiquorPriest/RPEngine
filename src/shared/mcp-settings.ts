// The MCP server's answer-size setting (`mcpServer.answerChars`, plan §2.1 point 5): declared once
// here so RPE's settings registry (`src/app/mcp-settings.ts`) and lumirpengine (`src/cli/`) share
// the exact default, bounds and `RPE-global.yml` reader without importing RPE's server code into the
// standalone CLI.

/** The most characters one tool answer holds by default. */
export const MCP_ANSWER_CHARS_DEFAULT = 24_000;

/** What a value's text takes in an answer by default, leaving room for its header and hints. */
export const MCP_BODY_CHARS_DEFAULT = 20_000;

/**
 * The setting declaration fields for `mcpServer.answerChars`: a positive whole number of characters,
 * or `~` for no cap.
 */
export const MCP_ANSWER_CHARS_SETTING = {
  key: "mcpServer.answerChars",
  default: MCP_ANSWER_CHARS_DEFAULT,
  takes: { type: "whole", least: 1 },
  orNone: true,
  none: "no cap",
  advice: [
    { below: 2000, says: "An answer shorter than 2,000 characters leaves little room for outlines, headers and hints." },
    { above: 200_000, says: "Answers over 200,000 characters are handed whole to the calling harness's context." },
  ],
  levels: ["shipped", "global"] as const,
  perConnection: false,
  name: "Largest MCP tool answer",
  about: "Characters of one answer from the lumirpengine MCP server and command line; larger JSON values are outlined or paged by pointer, entries or offset. Empty for no cap.",
  effect: "use" as const,
} as const;

/** Body budget (room for headers and hints) for an answer limit; `null` lifts the cap. */
export function bodyLimitFor(answerChars?: number | null): number {
  if (answerChars === undefined) return MCP_BODY_CHARS_DEFAULT;
  if (answerChars === null) return Number.POSITIVE_INFINITY;
  return Math.max(200, answerChars - Math.min(4_000, Math.floor(answerChars / 6)));
}

/** Validates a raw value as `mcpServer.answerChars` takes it (`whole >= 1` or `null`); undefined otherwise. */
function takeAnswerChars(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1) return value;
  return undefined;
}

/** Strips an unquoted YAML `#` comment from a line. */
function stripComment(line: string): string {
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
    } else if (quote === '"') {
      if (ch === "\\") i++;
      else if (ch === '"') quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1] ?? ""))) {
      return line.slice(0, i);
    }
  }
  return line;
}

/** Parses a simple scalar from YAML (`~`, `null`, empty, or integer) without `Bun.YAML` so Node 22+ reads it too. */
function parseScalar(raw: string): number | null | undefined {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "~" || trimmed === "null") return null;
  if (/^\d+$/.test(trimmed)) return takeAnswerChars(Number(trimmed));
  return undefined;
}

/** Unquotes a YAML key token when quoted with `'` or `"`. */
function unquoteKey(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      return trimmed;
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) return trimmed.slice(1, -1).replaceAll("''", "'");
  return trimmed;
}

/** Reads `mcpServer.answerChars` from YAML text under Node 22+ without requiring `Bun.YAML`. */
function readAnswerCharsFallback(yamlText: string): number | null | undefined {
  const lines = yamlText.split(/\r?\n/);
  let found: number | null | undefined = undefined;
  let inSection = false;
  let childIndent: number | null = null;
  for (const rawLine of lines) {
    const clean = stripComment(rawLine);
    const trimmed = clean.trim();
    if (trimmed === "" || trimmed === "---" || trimmed === "...") continue;
    const indent = clean.length - clean.trimStart().length;
    if (inSection && indent === 0) {
      inSection = false;
      childIndent = null;
    }
    const colon = clean.indexOf(":");
    if (colon < 0) continue;
    const key = unquoteKey(clean.slice(indent, colon));
    const rest = clean.slice(colon + 1).trim();
    if (!inSection && indent === 0 && key === "mcpServer") {
      if (rest === "") {
        inSection = true;
        childIndent = null;
      } else if (rest.startsWith("{") && rest.endsWith("}")) {
        for (const entry of rest.slice(1, -1).split(",")) {
          const idx = entry.indexOf(":");
          if (idx >= 0 && unquoteKey(entry.slice(0, idx)) === "answerChars") found = parseScalar(entry.slice(idx + 1));
        }
      } else {
        found = undefined;
      }
      continue;
    }
    if (inSection && indent > 0) {
      childIndent ??= indent;
      if (indent === childIndent && key === "answerChars") found = parseScalar(rest);
    }
  }
  return found;
}

/**
 * Reads `mcpServer.answerChars` from a user's `RPE-global.yml` text. Returns a positive integer,
 * `null` when explicitly cleared (`~` / `null`), or `undefined` when absent or invalid.
 */
export function readMcpAnswerChars(yamlText: string): number | null | undefined {
  const bunYaml = (globalThis as { Bun?: { YAML?: { parse(text: string): unknown } } }).Bun?.YAML;
  if (typeof bunYaml?.parse === "function") {
    try {
      const doc = bunYaml.parse(yamlText);
      if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return undefined;
      const section = (doc as Record<string, unknown>).mcpServer;
      if (typeof section !== "object" || section === null || Array.isArray(section)) return undefined;
      return takeAnswerChars((section as Record<string, unknown>).answerChars);
    } catch {
      return undefined;
    }
  }
  return readAnswerCharsFallback(yamlText);
}
