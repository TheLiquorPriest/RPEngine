// CORE §§15.1, 15.4. Forward-only branch, Chronicle, witness and archive metadata.
export const v53Ddl = `
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_constraint
    WHERE conrelid='rpe_v5.rpe_command_idempotency'::regclass
      AND conname='rpe_command_idempotency_op_kind_check'
      AND position('hand_back' IN pg_get_constraintdef(oid))=0) THEN
    ALTER TABLE rpe_v5.rpe_command_idempotency
      DROP CONSTRAINT rpe_command_idempotency_op_kind_check,
      ADD CONSTRAINT rpe_command_idempotency_op_kind_check CHECK (op_kind IN
        ('steer','edit_steer','withdraw_steer','wake_steer','hold','stop','hotswap','cas_resolve','hand_back'));
  END IF;
END $$;

-- §15.6.4. A merge retains its source and every historical revision.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='rpe_v5.rpe_entity_rev'::regclass
      AND conname='rpe_entity_rev_standing_check' AND position('retired' IN pg_get_constraintdef(oid))=0) THEN
    ALTER TABLE rpe_v5.rpe_entity_rev DROP CONSTRAINT rpe_entity_rev_standing_check,
      ADD CONSTRAINT rpe_entity_rev_standing_check CHECK (standing IN ('provisional','established','canon','retired'));
  END IF;
END $$;

-- 1. Active POV entity binding & qualitative ODCF pacing posture (0 numeric word quotas!) on branches:
ALTER TABLE rpe_v5.rpe_branch
  ADD COLUMN IF NOT EXISTS active_pov_entity_id TEXT,
  ADD COLUMN IF NOT EXISTS pacing_posture TEXT NOT NULL DEFAULT 'adaptive'
    CHECK (pacing_posture IN ('adaptive','unhurried','taut'));

-- 2. Structured Diegetic Artifact anchor array on Chronicle beats (CAP-REQ-04):
ALTER TABLE rpe_v5.rpe_chronicle_beat
  ADD COLUMN IF NOT EXISTS artifacts_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 3. Reversible dead-v3 tool-override quarantine metadata on Guidance artifacts (CAP-REQ-03):
ALTER TABLE rpe_v5.rpe_guidance_artifact
  ADD COLUMN IF NOT EXISTS quarantine_reason TEXT,
  ADD COLUMN IF NOT EXISTS quarantined_at    BIGINT;

-- 4. Supersede legacy HTML/CSS-injecting [phone]/[imsg] display regex rules cleanly (CAP-REQ-04):
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'rpe_v5.rpe_display_style_rule'::regclass
      AND conname = 'rpe_display_style_rule_engine_status_check'
      AND position('superseded_by_artifact_spec' IN pg_get_constraintdef(oid)) = 0
  ) THEN
    ALTER TABLE rpe_v5.rpe_display_style_rule
      DROP CONSTRAINT rpe_display_style_rule_engine_status_check,
      ADD CONSTRAINT rpe_display_style_rule_engine_status_check
        CHECK (engine_status IN (
          'active_re2','needs_re2_rewrite','needs_craft_migration',
          'retired_tag_stripper','superseded_by_artifact_spec'
        ));
  END IF;
END $$;

-- 5. Caseboard spatial pins for cross-surface "Pin to Caseboard" (CAP-REQ-09 / D1-CR-04):
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_caseboard_pin_shortcut (
  world_id       TEXT   NOT NULL,
  branch_id      TEXT   NOT NULL,
  pin_id         TEXT   NOT NULL,
  state_seq      BIGINT NOT NULL,
  reality_id     TEXT   NOT NULL DEFAULT 'r1',
  source_kind    TEXT   NOT NULL CHECK (source_kind IN ('chronicle_beat','diegetic_artifact','wiki_article','entity','manual')),
  source_ref     TEXT   NOT NULL,
  title          TEXT   NOT NULL,
  excerpt_md     TEXT   NOT NULL DEFAULT '',
  board_id       TEXT   NOT NULL DEFAULT 'default',
  pos_x          DOUBLE PRECISION NOT NULL DEFAULT 0,
  pos_y          DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_by     TEXT   NOT NULL,
  deleted        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, pin_id, state_seq)
);

ALTER TABLE rpe_v5.rpe_cast_episode ADD COLUMN IF NOT EXISTS source_artifact_id TEXT;
CREATE INDEX IF NOT EXISTS rpe_episode_artifact_idx ON rpe_v5.rpe_cast_episode
  (world_id,branch_id,source_artifact_id,actor_id) WHERE source_artifact_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS rpe_bp_pov_revision_idx ON rpe_v5.rpe_blueprint_head_ptr (rev_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_bp_pov_owner_idx ON rpe_v5.rpe_blueprint_head_ptr
  (branch_id,reality_id,owner_entity_id,blueprint_id,table_id,record_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_bp_pov_target_idx ON rpe_v5.rpe_blueprint_head_ptr
  (branch_id,reality_id,target_entity_id,blueprint_id,table_id,record_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_bp_pov_weather_idx ON rpe_v5.rpe_blueprint_head_ptr
  (branch_id,reality_id,place_id) WHERE NOT deleted AND blueprint_id='weather';
CREATE INDEX IF NOT EXISTS rpe_bp_pov_holder_idx ON rpe_v5.rpe_blueprint_record_rev
  (world_id,reality_id,(data_jsonb->>'presumedHolderEntityId')) WHERE blueprint_id='economy-core' AND table_id='accounts';
CREATE INDEX IF NOT EXISTS rpe_guidance_quarantine_idx ON rpe_v5.rpe_guidance_artifact
  (world_id,branch_id,artifact_id) WHERE quarantine_reason IS NOT NULL AND NOT deleted;
`;
