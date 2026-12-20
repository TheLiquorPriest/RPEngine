// Overhaul §10.3. Build-time contracts for validating the raw data in
// data-src. They have no dependency on a runtime table store.
import type { JsonObject, JsonValue } from "rp-harness/contracts";
export type { JsonObject, JsonValue };

export function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Units used by numeric columns. Money is always integer cents. */
export type TableUnit =
  | "cents"
  | "cents_per_gal"
  | "cents_per_kwh"
  | "cents_per_month"
  | "cents_per_h"
  | "cents_per_year"
  | "pct"
  | "multiplier"
  | "g"
  | "kg"
  | "l"
  | "gal"
  | "kwh"
  | "mpg"
  | "mi_per_kwh"
  | "gal_per_h"
  | "mi"
  | "h"
  | "min"
  | "day"
  | "week";

export type ColumnType = "int" | "number" | "text" | "bool" | "band" | "enum" | "ref" | "list" | "json";

export interface ColumnDef {
  type: ColumnType;
  /** For `list`, the unit of each element (e.g. maintenance intervals in `mi`). */
  unit?: TableUnit;
  /** Allowed values for `enum`. */
  values?: string[];
  /** Target table for `ref` (row id) and for `list` of refs. */
  ref?: string;
  /** Element type for `list`. */
  of?: Exclude<ColumnType, "list">;
  optional?: boolean;
  doc?: string;
}

export type TableRow = Record<string, JsonValue>;

/** Where a default table came from. Absent on author-made tables. */
export interface TableSource {
  /** The default data pack, e.g. `modern-us` (D26). */
  dataPack: string;
  /** Source file under `data-src/`, e.g. `us/prices.json`. */
  file: string;
  /** The source file's `schema` string, e.g. `lre-data-src/us/prices/v1`. */
  sourceSchema: string;
  reflectsPeriod: string;
  approximate: boolean;
  /** The source's `basis`: a sentence, or one per aspect (regions, occupations and vehicles use objects). */
  basis: string | Record<string, string>;
}

export interface DataTable {
  id: string;
  /** Owning pack. */
  pack: string;
  /** `lre-table/<tableId>/v<n>`: the row shape version the pack reads. */
  schema: string;
  label: string;
  source?: TableSource;
  columns: Record<string, ColumnDef>;
  /** Rows keyed by stable row id. */
  rows: Record<string, TableRow>;
}

/** Build-time mapping from one raw source to one pinned table (scripts/tables). */
export interface TableMapping {
  table: string;
  pack: string;
  schema: string;
  file: string;
  /** JSON path of the source array or object inside the file, e.g. `categories[].items[]`. */
  from: string;
  columns: Record<string, ColumnDef>;
}
