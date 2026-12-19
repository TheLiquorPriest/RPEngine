// Public entry for RPE's native PostgreSQL client and canonical schema (plan 4.1.1.3 W2).

export {
  bindSqlParams,
  isPgClosedError,
  openRpePgPool,
  PgDb,
  PgTx,
  type PgParam,
  type PgParams,
  type PgQueryable,
  type PgTxOptions,
} from "./client";
export { PG_MIGRATION_TABLE_DDL } from "./ddl-core";
export {
  ensureRpePostgresSchema,
  PG_RESERVED_IDENTIFIERS,
  quotePgIdent,
  RPE_PG_SCHEMA_BATCHES,
  RPE_SERIAL_COLUMNS,
  syncRpeSequences,
} from "./schema";
