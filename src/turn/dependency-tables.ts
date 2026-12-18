// Scene dependency selection schema metadata (plan §5.continuity, 4.1.1.3 W2).
// Canonical PostgreSQL table and indexes are created by `ensureRpePostgresSchema` (`src/store/postgres/ddl-harness.ts`).
import type { Migration } from "../app/migrations";

export const DEPENDENCY_STEP: Migration = {
  version: 37,
  name: "scene dependency selections and operation receipts",
};
