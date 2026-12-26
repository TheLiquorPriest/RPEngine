// Overhaul §10.3. Validate source mappings, raw templates and playable
// starter manifests in memory. Both normal and --check runs are read-only.
import { PALETTES, contrastRatio, oklchDeltaE, toOklch } from "../../src/studio/tokens/palettes";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isRecord, type DataTable, type JsonObject, type JsonValue, type TableMapping, type TableRow, type TableSource } from "./types";
import { checkStarters, checkTemplates } from "./starters";
import { TableBuildError, reporter } from "./issues";
import type { Issue, Report } from "./issues";
import { DATA_PACK, LABELS, MAPPINGS } from "./mappings";
import { ROW_SPECS } from "./rows";
import type { RowSpec } from "./rows";
import { Fields, select } from "./source";
import { validateMapping, validateRefs, validateRows } from "./validate";
import type { RefUse } from "./validate";

export const ROOT = resolve(import.meta.dir, "../..");
export const DATA_DIR = join(ROOT, "data-src");

/** Parsed source files keyed by a mapping's `file` (for example `us/prices.json`). */
export type Sources = Record<string, JsonValue>;

export function readSources(mappings: readonly TableMapping[] = MAPPINGS): Sources {
  const out: Sources = {};
  for (const { file } of mappings) {
    if (!Object.hasOwn(out, file)) out[file] = JSON.parse(readFileSync(join(DATA_DIR, file), "utf8"));
  }
  return out;
}

function basisOf(basis: JsonValue | undefined): string | Record<string, string> | undefined {
  if (typeof basis === "string") return basis;
  if (!isRecord(basis)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(basis)) {
    if (typeof value !== "string") return undefined;
    out[key] = value;
  }
  return out;
}

/** What an exact source's basis must carry: where it was fetched, when, and the SHA-256 of what was fetched, so it can be checked against its source. */
export const EXACT_BASIS_KEYS = ["url", "retrieved", "sha256"] as const;

/**
 * The provenance every table keeps: the source's schema, period, whether it is approximate and its
 * basis. Figures compiled by hand are `approximate: true`. A source copied exactly from published
 * data (the stock index's history) is `approximate: false` and pins its retrieval in its basis.
 */
function sourceOf(file: JsonObject, mapping: TableMapping, report: Report): TableSource | undefined {
  const { schema, reflects_period: period, approximate } = file;
  const basis = basisOf(file.basis);
  if (typeof schema !== "string" || typeof period !== "string" || basis === undefined) {
    report("source", `${mapping.file} needs string \`schema\` and \`reflects_period\` and a \`basis\` (text, or an object of text)`);
    return undefined;
  }
  if (approximate === false) {
    const missing = EXACT_BASIS_KEYS.filter((key) => typeof basis === "string" || !Object.hasOwn(basis, key) || basis[key] === "");
    if (missing.length > 0) {
      report("source", `${mapping.file} is exact (\`approximate: false\`), so its \`basis\` must pin where and when it was fetched: ${missing.join(", ")}`);
      return undefined;
    }
  } else if (approximate !== true) {
    report("source", `${mapping.file} must keep \`approximate: true\`, or be exact with \`approximate: false\` and its retrieval pinned`);
    return undefined;
  }
  return { dataPack: DATA_PACK, file: mapping.file, sourceSchema: schema, reflectsPeriod: period, approximate, basis };
}

function buildRows(mapping: TableMapping, spec: RowSpec, file: JsonObject, report: Report): Record<string, TableRow> {
  const rows: Record<string, TableRow> = {};
  for (const node of select(file, mapping.from, report)) {
    if (!isRecord(node.value)) {
      report("source", `source row ${node.key} is not an object`);
      continue;
    }
    const fields = new Fields(node.value, report);
    const own = node.kind === "item" ? fields.take("id") : undefined;
    const id = spec.id?.(node) ?? (node.kind === "entry" ? node.key : own);
    if (typeof id !== "string" || id === "") {
      report("source", `source row ${node.key} has no id`);
      continue;
    }
    fields.at = id;
    if (Object.hasOwn(rows, id)) {
      report("duplicate", `row id "${id}" appears more than once`, { row: id });
      continue;
    }
    const raw = spec.row(fields, node, { file });
    for (const leftover of fields.leftovers()) report("source", `source field "${leftover}" is not mapped to any column`, { row: id });
    // Declared columns first, in declaration order; undeclared ones last so validation can name them.
    const row: TableRow = {};
    for (const name of Object.keys(mapping.columns)) {
      if (raw[name] !== undefined) row[name] = raw[name];
    }
    for (const [name, value] of Object.entries(raw)) {
      if (value !== undefined && !Object.hasOwn(mapping.columns, name)) row[name] = value;
    }
    rows[id] = row;
  }
  spec.check?.(rows, report);
  return rows;
}

/**
 * Builds and validates every mapped table. Throws one `TableBuildError` listing every finding;
 * otherwise returns the tables in mapping order.
 */
export function buildTables(sources: Sources, mappings: readonly TableMapping[] = MAPPINGS): DataTable[] {
  const issues: Issue[] = [];
  const tableIds = mappings.map((mapping) => mapping.table);
  const refs: RefUse[] = [];
  const rowsByTable: Record<string, Record<string, TableRow>> = {};
  const built: { mapping: TableMapping; source: TableSource; rows: Record<string, TableRow> }[] = [];

  for (const mapping of mappings) {
    const report = reporter(issues, mapping.table);
    if (Object.hasOwn(rowsByTable, mapping.table)) {
      report("duplicate", "two mappings build this table");
      continue;
    }
    rowsByTable[mapping.table] = {};
    validateMapping(mapping, tableIds, report);
    const file = sources[mapping.file];
    const spec = ROW_SPECS[mapping.table];
    if (!isRecord(file)) {
      report("source", `source file ${mapping.file} is missing or not an object`);
      continue;
    }
    if (!spec) {
      report("source", "no row builder is registered for this table");
      continue;
    }
    if (!LABELS[mapping.table]) report("source", "no label is registered for this table");
    const source = sourceOf(file, mapping, report);
    const rows = buildRows(mapping, spec, file, report);
    validateRows(mapping.table, mapping.columns, rows, report, refs);
    rowsByTable[mapping.table] = rows;
    if (source) built.push({ mapping, source, rows });
  }
  validateRefs(rowsByTable, refs, issues);
  if (issues.length > 0) throw new TableBuildError(issues);

  return built.map(({ mapping, source, rows }) => {
    const columns = structuredClone(mapping.columns);
    const { schema } = mapping;
    return { id: mapping.table, pack: mapping.pack, schema, label: LABELS[mapping.table] ?? mapping.table, source, columns, rows };
  });
}

// V53 catalogs are consumed as JSON, not relational rows. Keep validation in
// the same read-only build so an unknown catalog cannot hide a misspelled table.
function checkCatalog(file: string) {
  const data: unknown = JSON.parse(readFileSync(join(DATA_DIR, file), "utf8"));
  function fail(detail: string): never { throw Error("Invalid data-src/" + file + " – " + detail); }
  if (!isRecord(data)) return fail("expected a catalog object");
  const text = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  const texts = (value: unknown) => Array.isArray(value) && value.every(text);
  const record = (value: unknown, valid: (entry: JsonValue) => boolean) =>
    isRecord(value) && Object.keys(value).length > 0 && Object.values(value).every(valid);
  if (file === "themes/cast-inks.json") {
    if (data.version !== 3 || !Array.isArray(data.swatches) || data.swatches.length < 60) return fail("expected 60 or more paired inks");
    for (const mode of ["light","dark"] as const) {
      const seen: string[] = [];
      for (const entry of data.swatches) {
        const hex = isRecord(entry) && entry[mode];
        if (typeof hex !== "string" || !/^#[\da-f]{6}$/i.test(hex)) return fail("expected six-digit " + mode + " ink");
        const hue = toOklch(hex).h, degrees = (hue * 180 / Math.PI + 360) % 360;
        if (degrees >= 10 && degrees <= 36 || degrees >= 55 && degrees <= 95 || degrees >= 135 && degrees <= 165)
          fail(hex + " falls in a reserved status arc");
        for (const voice of Object.values(PALETTES)) {
          for (const key of ["--tone-neg","--tone-pos","--tone-warn"] as const)
            if (Math.cos(toOklch(voice[mode][key]).h - hue) > Math.cos(7 * Math.PI / 180)) fail(hex + " overlaps " + key);
          for (const key of ["--bg-canvas","--bg-surface","--bg-elevated"] as const)
            if (contrastRatio(hex, voice[mode][key]) < 4.5) fail(hex + " lacks contrast on " + voice[mode][key]);
        }
        for (const prior of seen)
          if (oklchDeltaE(hex, prior) < (seen.length < 11 ? 15 : 6.2)) fail(hex + " collides with " + prior);
        seen.push(hex);
      }
    }
  } else if (file.startsWith("presets/")) {
    const layout = data.version === 3 && record(data.presets, p =>
      isRecord(p) && record(p.workspaceTabs, texts) && texts(p.quickDockTiles));
    const genre = ["presetId","title","tagline","description","surfaceVoice","defaultPacingPosture","defaultGranularity"]
      .every(k => text(data[k])) && texts(data.blueprintIds) && isRecord(data.eraVocabularySkins)
      && Object.values(data.eraVocabularySkins).every(text) && texts(data.enabledArtifactArchetypes)
      && texts(data.recommendedStarterWorkspaceOrder);
    if (!layout && !genre) fail("expected a genre or v3 workspace preset");
  } else if (file.startsWith("maps/")) {
    if (data.version !== 3 || data.workspaceAppId !== "atlas-maps" || !record(data.scales, isRecord)
      || !record(data.backings, isRecord)) fail("expected v3 atlas scales and backings");
  } else if (!record(data.surfaceVoices, text) || !record(data.palettes, p =>
    isRecord(p) && record(p.light, text) && record(p.dark, text))) fail("expected voices and light/dark palettes");
}

function main() {
  let catalogs = 0;
  const sources = readSources();
  const templates: string[] = [];
  for (const file of [...new Bun.Glob("**/*.json").scanSync({ cwd: DATA_DIR })].sort()) {
    if (file.startsWith("templates/")) templates.push(file);
    else if (/^(presets|themes|maps)\//.test(file)) { checkCatalog(file); catalogs++; }
    else if (!Object.hasOwn(sources, file)) throw new Error("No mapping for data-src/" + file);
  }
  const tables = buildTables(sources);
  const rows = tables.reduce((n, t) => n + Object.keys(t.rows).length, 0);
  checkTemplates(DATA_DIR, templates);
  const starters = checkStarters();
  console.log(`Validated ${tables.length} tables (${rows} rows), ${catalogs} catalogs, ${templates.length} templates and ${starters} starter worlds.`);
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
