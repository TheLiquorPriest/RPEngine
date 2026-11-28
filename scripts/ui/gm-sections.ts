// Writes `src/ui/kept/gm/list.ts` from the GM page's sections in `src/ui/kept/gm/` (`bun scripts/ui/gm-sections.ts`; the build
// runs it first). A section is a module there that exports `section: GmPageSection` (`src/ui/kept/gm/section.ts`); a module that
// does not (the mount, the contract, the list) is a part of the page, not a section.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..");
const FOLDER = join(ROOT, "src", "ui", "kept", "gm");
const LIST = join(FOLDER, "list.ts");

/** The modules of the folder that are sections, by their names without the extension, in name order. */
export function gmSectionModules(folder: string = FOLDER): string[] {
  return readdirSync(folder)
    .filter((name) => /\.tsx?$/.test(name) && name !== "list.ts" && /^export const section\b/m.test(readFileSync(join(folder, name), "utf8")))
    .map((name) => name.replace(/\.tsx?$/, ""))
    .sort();
}

/** `my-area` as an identifier: `myAreaSection`. */
const identifierOf = (name: string): string => `${name.replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) => (next ?? "").toUpperCase())}Section`;

/** The list's source for the modules named. */
export function gmSectionListSource(modules: readonly string[]): string {
  return [
    "// Written by `bun scripts/ui/gm-sections.ts` from the sections in this folder, and again by the build: never by hand.",
    "// Every section of the GM page, in the order each declares.",
    "",
    'import type { GmPageSection } from "./section";',
    ...modules.map((name) => `import { section as ${identifierOf(name)} } from "./${name}";`),
    "",
    `export const GM_SECTIONS: readonly GmPageSection[] = [${modules.map(identifierOf).join(", ")}].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));`,
    "",
  ].join("\n");
}

/** Writes the list when it is not what the folder gives; whether it was written. */
export function writeGmSectionList(): boolean {
  const next = gmSectionListSource(gmSectionModules());
  if (existsSync(LIST) && readFileSync(LIST, "utf8") === next) return false;
  writeFileSync(LIST, next);
  return true;
}

if (import.meta.main) console.log(writeGmSectionList() ? "Wrote src/ui/kept/gm/list.ts." : "The GM page's section list is as the folder gives it.");
