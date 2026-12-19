// Public entry for RPE's non-destructive SQLite -> PostgreSQL migration module (plan 4.1.1.3 W2).

export {
  importSqliteRpeToPostgres,
  openSqliteReadOnly,
  postProcessImportedSessions,
  preflightLegacySqlite,
  readPgMigrationImports,
  type PgMigrationImportRecord,
  type SqliteImportOptions,
  type SqliteImportReport,
} from "./import-sqlite";
