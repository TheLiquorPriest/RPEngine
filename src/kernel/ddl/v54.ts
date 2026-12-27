// CORE 16.1. Keep every historical revision, including the original trust and grouping choices.
export const v54Ddl = `
DO $$
DECLARE migrated BIGINT := 0;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='rpe_v5.rpe_cast_seat_config'::regclass
    AND conname='rpe_cast_seat_config_seat_tier_check' AND convalidated AND pg_get_constraintdef(oid) LIKE '%supporting%'
    AND pg_get_constraintdef(oid) NOT LIKE '%ensemble_member%') THEN
    ALTER TABLE rpe_v5.rpe_cast_seat_config DROP CONSTRAINT IF EXISTS rpe_cast_seat_config_seat_tier_check;
    UPDATE rpe_v5.rpe_cast_seat_config SET seat_tier='supporting' WHERE seat_tier='ensemble_member';
    GET DIAGNOSTICS migrated = ROW_COUNT;
    ALTER TABLE rpe_v5.rpe_cast_seat_config ADD CONSTRAINT rpe_cast_seat_config_seat_tier_check
      CHECK (seat_tier IN ('principal','supporting','extra','parked'));
  END IF;
  PERFORM set_config('rpe.migrated_supporting_seats',migrated::text,true);
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='rpe_v5.rpe_promise_ledger'::regclass
    AND conname='rpe_promise_ledger_kind_check' AND pg_get_constraintdef(oid) LIKE '%offscreen_character_beat%') THEN
    ALTER TABLE rpe_v5.rpe_promise_ledger DROP CONSTRAINT IF EXISTS rpe_promise_ledger_kind_check;
    ALTER TABLE rpe_v5.rpe_promise_ledger ADD CONSTRAINT rpe_promise_ledger_kind_check
      CHECK (kind IN ('inventory_currency','spatial_travel','entity_detail','clock_obligation','consequence_ruling','offscreen_character_beat'));
  END IF;
END $$;
ALTER TABLE rpe_v5.rpe_cast_seat_config
  ADD COLUMN IF NOT EXISTS lived_elapsed_ms BIGINT NOT NULL DEFAULT 0,
  ALTER COLUMN ensemble_group_id DROP NOT NULL,
  ALTER COLUMN cast_line_trusted SET DEFAULT FALSE;
ALTER TABLE rpe_v5.rpe_cast_episode
  ADD COLUMN IF NOT EXISTS enacted_by_self BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS portrayal_mode TEXT CHECK (portrayal_mode IS NULL OR portrayal_mode IN
    ('dedicated_agent','ensemble_group','direct_authorial','post_release_agent'));
ALTER TABLE rpe_v5.rpe_chronicle_beat ADD COLUMN IF NOT EXISTS beat_actor_entry_points JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE rpe_v5.rpe_promise_ledger
  ADD COLUMN IF NOT EXISTS reality_id TEXT NOT NULL DEFAULT 'r1',
  ADD COLUMN IF NOT EXISTS horizon_tier TEXT NOT NULL DEFAULT 'turn' CHECK (horizon_tier IN ('turn','short','medium','long')),
  ADD COLUMN IF NOT EXISTS due_clock_ms DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS trigger_condition_md TEXT,
  ADD COLUMN IF NOT EXISTS offscreen_spec_jsonb JSONB;
CREATE INDEX IF NOT EXISTS rpe_promise_horizon_idx ON rpe_v5.rpe_promise_ledger
  (world_id, branch_id, reality_id, horizon_tier, due_clock_ms) WHERE status IN ('promised','claimed') AND NOT deleted;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_diegetic_artifact (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL, artifact_id TEXT NOT NULL, state_seq BIGINT NOT NULL,
  archetype TEXT NOT NULL, blueprint_id TEXT, artifact_kind TEXT, title TEXT NOT NULL, medium TEXT NOT NULL,
  place_id TEXT, container_entity_id TEXT, sender_entity_id TEXT, visible_to_entity_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  concealed BOOLEAN NOT NULL DEFAULT FALSE, payload_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  tombstoned BOOLEAN NOT NULL DEFAULT FALSE, created_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, reality_id, artifact_id, state_seq)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_diegetic_artifact_head_ptr (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL, artifact_id TEXT NOT NULL, head_state_seq BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, reality_id, artifact_id)
);
CREATE INDEX IF NOT EXISTS rpe_bp_projector_place_idx ON rpe_v5.rpe_blueprint_head_ptr
  (branch_id,reality_id,place_id,blueprint_id,table_id,record_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_bp_projector_fields_idx ON rpe_v5.rpe_blueprint_record_rev USING GIN (data_jsonb jsonb_path_ops);
CREATE INDEX IF NOT EXISTS rpe_artifact_place_idx ON rpe_v5.rpe_diegetic_artifact (world_id, branch_id, reality_id, place_id);
CREATE INDEX IF NOT EXISTS rpe_artifact_container_idx ON rpe_v5.rpe_diegetic_artifact (world_id, branch_id, reality_id, container_entity_id);
CREATE INDEX IF NOT EXISTS rpe_artifact_sender_idx ON rpe_v5.rpe_diegetic_artifact (world_id, branch_id, reality_id, sender_entity_id);
CREATE INDEX IF NOT EXISTS rpe_artifact_visible_idx ON rpe_v5.rpe_diegetic_artifact USING GIN (visible_to_entity_ids);
`;
