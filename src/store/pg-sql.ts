// Shared PostgreSQL SQL fragment helpers for the `src/store/` zone (plan 4.1.1.3 W2).
// Keeps array binding and boolean normalization concise without introducing SQLite compatibility shims.

/** SQL expression expanding a JSON-encoded string array parameter (`$N`) into a `TEXT[]` for `= ANY(...)` scans. */
export function pgTextArray(param: string): string {
  return `ARRAY(SELECT jsonb_array_elements_text((${param}::text)::jsonb))`;
}

/** SQL expression expanding a JSON-encoded numeric id array parameter (`$N`) into a `BIGINT[]` for `= ANY(...)` scans. */
export function pgBigintArray(param: string): string {
  return `ARRAY(SELECT (jsonb_array_elements_text((${param}::text)::jsonb))::bigint)`;
}

/** Normalizes a PostgreSQL `BOOLEAN` (or legacy `0`/`1` integer) column value to a JS boolean. */
export function pgBool(value: unknown): boolean {
  return value === true || value === 1;
}
