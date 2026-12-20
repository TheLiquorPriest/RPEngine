// Core §§4.1–4.3 and §9.1. Keep scalars typed until a text operation needs them.
// Encode once, after transclusion, so nested content cannot double-encode or join HTML tags.
import type { MacroValue, OutputEncoding } from "./context";
import type { Pipe } from "../parser/ast";

export function formatMacroValue(value: MacroValue | undefined): string {
  if (value === undefined || typeof value === "number" && !Number.isFinite(value)) return "";
  if (typeof value !== "object") return String(value);
  if (value.kind === "vague") return value.prose;
  if (!Number.isFinite(value.value)) return "";
  const digits = value.minorUnits;
  const amount = digits !== undefined && Number.isInteger(digits) && digits >= 0 && digits <= 100
    ? value.value.toFixed(digits) : String(value.value);
  return value.unit ? amount + " " + value.unit : amount;
}

function title(text: string) {
  let out = "", start = true;
  for (const c of text) {
    out += start ? c.toUpperCase() : c.toLowerCase();
    start = !c.trim();
  }
  return out;
}

export function applyPipes(value: MacroValue | undefined, pipes: readonly Pipe[]) {
  let result = value;
  for (const pipe of pipes) {
    const text = formatMacroValue(result);
    if (typeof pipe === "object") result = text || pipe.fallback;
    else if (pipe === "format") result = text;
    else if (pipe === "upper") result = text.toUpperCase();
    else if (pipe === "lower") result = text.toLowerCase();
    else if (pipe === "title") result = title(text);
    else result = text.trim();
  }
  return formatMacroValue(result);
}

export function encodeOutput(text: string, encoding: OutputEncoding) {
  const label = encoding === "viewspec_label", markdown = encoding === "markdown_prose";
  let out = "", from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    let replacement: string;
    if (c === "<") replacement = "&lt;";
    else if (c === ">") replacement = "&gt;";
    // Keep literal entity spellings distinct from generated escapes in text-only previews.
    else if (c === "&" && (label || markdown || /^&(amp|lt|gt);/.test(text.slice(i, i + 5)))) replacement = "&amp;";
    else if (label && c === '"') replacement = "&quot;";
    else if (label && c === "'") replacement = "&#39;";
    else if (label && (c === "\r" || c === "\n" || c === "\t")) replacement = " ";
    // Link targets are resolved by the Wiki source chip, never by an inline HTML/URL sink.
    else if (markdown && c === "[") replacement = "&#91;";
    else if (markdown && c === "]") replacement = "&#93;";
    else continue;
    out += text.slice(from, i) + replacement;
    from = i + 1;
  }
  return out + text.slice(from);
}
