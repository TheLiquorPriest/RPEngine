// CORE §§16.1, 17.4. Repair legacy cast and entity revisions without touching settings.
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
    const entities = await tx`UPDATE rpe_v5.rpe_entity_rev SET state_json = CASE WHEN kind='person' THEN
        (state_json - 'pronouns') || jsonb_build_object('gender', CASE
          WHEN state_json->>'gender' IN ('male','female') THEN state_json->>'gender'
          WHEN state_json->>'gender' ~* '^[[:space:]]*female[[:space:]]*$'
            OR state_json#>>'{pronouns,subj}' ~* '^(she|her)$'
            OR state_json#>>'{pronouns,obj}' ~* '^(she|her)$' THEN 'female'
          ELSE 'male' END)
        ELSE state_json - 'pronouns' - 'gender' END
      WHERE state_json ? 'pronouns' OR (kind='person' AND state_json->>'gender' IS DISTINCT FROM 'male'
        AND state_json->>'gender' IS DISTINCT FROM 'female') OR (kind<>'person' AND state_json ? 'gender')`;
    return { migratedSupportingSeats: migrated + rows.count, normalizedEntities: entities.count, effortMutated: 0 as const };
  };
  return "savepoint" in sql ? sql.savepoint(run) : sql.begin(run);
}
