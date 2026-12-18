// Scoped trace accounting schema metadata (plan 4.1.1.3 W2).
// Canonical PostgreSQL tables and indexes are created by `ensureRpePostgresSchema` (`src/store/postgres/ddl-harness.ts`).
import type { Migration } from "../app/migrations";

export const TRACE_STEP: Migration = {
  version: 39,
  name: "scoped trace accounting and terminal projections",
};
