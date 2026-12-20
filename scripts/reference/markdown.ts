// Overhaul §10.3. Keep generated references byte-stable and check them
// without changing a checkout. An explicit --out-dir can stage a review copy.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "../..");

export function by<T>(items: readonly T[], key: (item: T) => string) {
  return [...items].sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
}

export function code(text: string) {
  const ticks = "`".repeat(1 + Math.max(0, ...Array.from(text.matchAll(/`+/g), m => m[0].length)));
  return ticks + (text.includes("`") ? " " + text + " " : text) + ticks;
}

export function codes(names: readonly string[]) {
  return names.length ? names.map(code).join(", ") : "—";
}

export function table(head: string[], rows: string[][]) {
  const row = (cells: string[]) => "| " + cells.map(cell => cell.replace(/\r?\n/g, " ").replaceAll("|", "\\|")).join(" | ") + " |";
  return [row(head), row(head.map(() => "---")), ...rows.map(row), ""];
}

export function document(path: string, text: string) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--out-dir");
  const output = at === -1 ? path : join(resolve(args[at + 1]), basename(path));
  const file = "docs/" + basename(path);
  const bytes = Buffer.from(text);
  const current = existsSync(output) && readFileSync(output).equals(bytes);
  if (current) console.log(file + " is current");
  else if (args.includes("--check")) {
    console.error(file + " is missing or stale");
    process.exitCode = 1;
  } else {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, bytes);
    console.log(`Wrote ${basename(output)} (${bytes.length} bytes)`);
  }
}
