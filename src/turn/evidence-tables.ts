// Evidence, dependency, effect, and delivery schema metadata (plan §5.revisions, §5.delivery, §5.recovery, 4.1.1.3 W2).
// Canonical PostgreSQL tables, indexes, and `evidence_unplaced` triggers are created by
// `ensureRpePostgresSchema` (`src/store/postgres/ddl-harness.ts`).
import type { Migration } from "../app/migrations";

export const EVIDENCE_STEP: Migration = {
  version: 35,
  name: "source revisions, dependencies, effect decisions and delivery",
};
