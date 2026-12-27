// CORE 16.1. Only legacy casting rows are eligible. No settings files participate.
import type { Sql, TransactionSql } from "postgres";

export async function runV54StartupHygiene(sql: Sql | TransactionSql, migrated = 0) {
  const run = async (tx: TransactionSql) => {
    await tx`SELECT pg_advisory_xact_lock(7245001)`;
    const rows = await tx`UPDATE rpe_v5.rpe_cast_seat_config SET seat_tier='supporting'
      WHERE seat_tier='ensemble_member' AND NOT EXISTS (
        SELECT FROM pg_constraint WHERE conrelid='rpe_v5.rpe_cast_seat_config'::regclass
          AND conname='rpe_cast_seat_config_seat_tier_check' AND convalidated
          AND pg_get_constraintdef(oid) LIKE '%supporting%' AND pg_get_constraintdef(oid) NOT LIKE '%ensemble_member%'
        LIMIT 1)`;
    return { migratedSupportingSeats: migrated + rows.count, effortMutated: 0 as const };
  };
  return "savepoint" in sql ? sql.savepoint(run) : sql.begin(run);
}
