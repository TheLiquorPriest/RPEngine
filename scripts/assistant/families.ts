// Writes `src/assistant/tools/list.ts` from the family files in `src/assistant/tools/` (`bun scripts/assistant/families.ts`; the
// build runs it first). A family file is a module there, other than the list, that exports `family: AssistantFamily`
// (`src/assistant/kit.ts`); a module that does not is a part of some family's file.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..");
export const FAMILIES_FOLDER = join(ROOT, "src", "assistant", "tools");
export const FAMILY_LIST = join(FAMILIES_FOLDER, "list.ts");

/** The modules of the folder that are family files, by their names without the extension, in name order. */
export function familyModules(folder: string = FAMILIES_FOLDER): string[] {
  return readdirSync(folder)
    .filter((name) => name.endsWith(".ts") && name !== "list.ts" && /^export const family\b/m.test(readFileSync(join(folder, name), "utf8")))
    .map((name) => name.slice(0, -".ts".length))
    .sort();
}

/** `owner-jobs` as an identifier: `ownerJobsFamily`. */
const identifierOf = (name: string): string => `${name.replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) => (next ?? "").toUpperCase())}Family`;

/** The list's source for the modules named. */
export function familyListSource(modules: readonly string[]): string {
  return [
    "// Written by `bun scripts/assistant/families.ts` from the family files in this folder, and again by the build: never by hand.",
    "// Every family of the Assistant's tools, in name order.",
    "",
    'import type { AssistantFamily } from "../kit";',
    ...modules.map((name) => `import { family as ${identifierOf(name)} } from "./${name}";`),
    "",
    `export const FAMILIES: readonly AssistantFamily[] = [${modules.map(identifierOf).join(", ")}];`,
    "",
  ].join("\n");
}

/** Writes the list when it is not what the folder gives; whether it was written. */
export function writeFamilyList(): boolean {
  const next = familyListSource(familyModules());
  if (existsSync(FAMILY_LIST) && readFileSync(FAMILY_LIST, "utf8") === next) return false;
  writeFileSync(FAMILY_LIST, next);
  return true;
}

if (import.meta.main) console.log(writeFamilyList() ? "Wrote src/assistant/tools/list.ts." : "The family list is as the folder gives it.");
