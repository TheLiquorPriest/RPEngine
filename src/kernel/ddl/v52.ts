// CORE §§2.2–2.3, 6.5–6.6, 13.1. Shared by first install and the locked v51 upgrade.
export const v52Ddl = `
-- 1. Independent per-half context exclusion + send-time Leave Out + PathEpoch on Chronicle turns (C1, C6, U5):
ALTER TABLE rpe_v5.rpe_chronicle_turn
  ADD COLUMN IF NOT EXISTS exclude_player_input BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS exclude_ai_reply     BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS send_time_leave_out  BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS path_epoch           INTEGER NOT NULL DEFAULT 1;

-- 2. Pre-Draft & Pre-Release desk checkpoint pointers + PathEpoch on Chronicle takes (C1, C3):
ALTER TABLE rpe_v5.rpe_chronicle_take
  ADD COLUMN IF NOT EXISTS path_epoch                    INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS pre_draft_checkpoint_jsonb    JSONB   NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS pre_release_checkpoint_jsonb  JSONB   NOT NULL DEFAULT '{}'::jsonb;

-- 3. Atomic conservation-group tokens & entity read/write version vectors on Kernel receipts (C4):
ALTER TABLE rpe_v5.rpe_kernel_receipt
  ADD COLUMN IF NOT EXISTS conservation_group_id UUID,
  ADD COLUMN IF NOT EXISTS read_version_vector   JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS write_version_vector  JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS rpe_receipt_cons_group_idx
  ON rpe_v5.rpe_kernel_receipt (world_id, branch_id, conservation_group_id)
  WHERE conservation_group_id IS NOT NULL;

-- 4. Root-claim circular-hearsay echo guard, Retcon mistaken-survivor disposition, Understudy provenance, Spirit hard-halt triggers & 3-Facet Tier 2 (BS-09, K5, K7):
ALTER TABLE rpe_v5.rpe_cast_belief
  ADD COLUMN IF NOT EXISTS retcon_disposition TEXT
    CHECK (retcon_disposition IN ('aligned','excised','permitted_character_error')),
  ADD COLUMN IF NOT EXISTS root_claim_id TEXT;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='rpe_v5.rpe_cast_belief'::regclass
    AND conname='rpe_cast_belief_stance_check' AND position('conflicted' in pg_get_constraintdef(oid))=0) THEN
    ALTER TABLE rpe_v5.rpe_cast_belief DROP CONSTRAINT rpe_cast_belief_stance_check,
      ADD CONSTRAINT rpe_cast_belief_stance_check CHECK
      (stance IN ('certain','suspects','rationalizing','conflicted','doubts','dismisses','deceived'));
  END IF;
END $$;

ALTER TABLE rpe_v5.rpe_cast_episode
  ADD COLUMN IF NOT EXISTS retcon_disposition TEXT
    CHECK (retcon_disposition IN ('aligned','excised','permitted_character_error')),
  ADD COLUMN IF NOT EXISTS root_claim_id TEXT,
  ADD COLUMN IF NOT EXISTS inferred_by_understudy BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE rpe_v5.rpe_wiki_article
  ADD COLUMN IF NOT EXISTS tier2_subfacet TEXT
    CHECK (tier2_subfacet IN ('atmosphere_voice','unreviewed_import_quarantine','locked_mystery_twist'));

ALTER TABLE rpe_v5.rpe_cast_seat_config
  ADD COLUMN IF NOT EXISTS spirit_hard_halt_triggers TEXT[] NOT NULL
    DEFAULT ARRAY['irreversible_financial','violence','oath_or_contract','secret_disclosure','relational_rupture'];

-- 5. First-class Dual-Clock CoW Topological Promise DAG Ledger ("Pending World Details" — C3, K6, U4):
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_promise_ledger (
  world_id                TEXT    NOT NULL,
  branch_id               TEXT    NOT NULL,
  promise_id              TEXT    NOT NULL,
  state_seq               BIGINT  NOT NULL,
  reality_id              TEXT    NOT NULL DEFAULT 'r1',
  literary_turn_seq       BIGINT  NOT NULL,
  take_id                 TEXT    NOT NULL,
  beat_index              INTEGER NOT NULL DEFAULT 0,
  path_epoch              INTEGER NOT NULL DEFAULT 1,
  kind                    TEXT    NOT NULL CHECK (kind IN (
                            'inventory_currency','spatial_travel','entity_detail','clock_obligation','consequence_ruling'
                          )),
  status                  TEXT    NOT NULL CHECK (status IN (
                            'promised','claimed','settled','landed_otherwise','superseded','dropped'
                          )),
  canonical_target_id     TEXT,
  reconciliation_unit_key TEXT,
  depends_on_ids          TEXT[]  NOT NULL DEFAULT '{}',
  public_title            TEXT    NOT NULL,
  spec_jsonb              JSONB   NOT NULL,
  patches_jsonb           JSONB   NOT NULL DEFAULT '[]'::jsonb,
  prose_additions_md      TEXT    NOT NULL DEFAULT '',
  sovereignty_pole        TEXT    NOT NULL CHECK (sovereignty_pole IN ('cold_entropy','plausible_drama','story_defined')),
  sovereignty_snapshot    JSONB   NOT NULL DEFAULT '{}'::jsonb,
  affected_workspace_ids  TEXT[]  NOT NULL DEFAULT '{}',
  witness_seat_ids        TEXT[]  NOT NULL DEFAULT '{}',
  landed_otherwise_jsonb  JSONB,
  settled_at_state_seq    BIGINT,
  deleted                 BOOLEAN NOT NULL DEFAULT FALSE,
  created_at              BIGINT  NOT NULL,
  PRIMARY KEY (world_id, branch_id, promise_id, state_seq)
);
CREATE INDEX IF NOT EXISTS rpe_promise_open_idx
  ON rpe_v5.rpe_promise_ledger (world_id, branch_id, literary_turn_seq ASC, state_seq DESC)
  WHERE status IN ('promised','claimed') AND NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_promise_target_idx
  ON rpe_v5.rpe_promise_ledger (world_id, branch_id, canonical_target_id, state_seq DESC)
  WHERE canonical_target_id IS NOT NULL AND NOT deleted;

-- 6. Branch/World/Global Persistent Workspace & Hydrated Window Metadata Store (C6, U6 — isolated from gin_trgm_ops!):
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_workspace_artifact (
  world_id                TEXT    NOT NULL,
  branch_id               TEXT    NOT NULL DEFAULT '',
  scope_kind              TEXT    NOT NULL CHECK (scope_kind IN ('global','world','branch','window_desk')),
  rel_path                TEXT    NOT NULL,
  state_seq               BIGINT  NOT NULL DEFAULT 0,
  owner_seat_id           TEXT,
  visibility              TEXT    NOT NULL DEFAULT 'company' CHECK (visibility IN ('company','shared_room','private_cast')),
  content_inline          TEXT    NOT NULL DEFAULT '',
  cold_content_sha256     TEXT,
  byte_size               BIGINT  NOT NULL DEFAULT 0,
  is_cold_archive         BOOLEAN NOT NULL DEFAULT FALSE,
  housekeeping_checkpoint BOOLEAN NOT NULL DEFAULT FALSE,
  content_sha256          TEXT    NOT NULL,
  metadata_jsonb          JSONB   NOT NULL DEFAULT '{}'::jsonb,
  deleted                 BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at              BIGINT  NOT NULL,
  PRIMARY KEY (world_id, branch_id, scope_kind, rel_path, state_seq)
);
CREATE INDEX IF NOT EXISTS rpe_workspace_lookup_idx
  ON rpe_v5.rpe_workspace_artifact (world_id, branch_id, scope_kind, rel_path, state_seq DESC)
  WHERE NOT deleted;

-- 7. Unindexed Content-Addressed Cold Window Chunks (<= 256 KiB slices for multi-MiB legacy windows — C6):
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_window_cold_chunk (
  world_id       TEXT    NOT NULL,
  content_sha256 TEXT    NOT NULL,
  chunk_index    INTEGER NOT NULL,
  byte_start     BIGINT  NOT NULL,
  byte_end       BIGINT  NOT NULL,
  payload_text   TEXT    NOT NULL,
  PRIMARY KEY (world_id, content_sha256, chunk_index)
);
CREATE INDEX IF NOT EXISTS rpe_window_cold_range_idx
  ON rpe_v5.rpe_window_cold_chunk (world_id, content_sha256, byte_start);
-- Global and unmapped private archives use the empty scope key. Only real
-- world IDs have parents. Keep the key non-null for content deduplication.
ALTER TABLE rpe_v5.rpe_window_cold_chunk
  ADD COLUMN IF NOT EXISTS owning_world_id TEXT GENERATED ALWAYS AS (nullif(world_id,'')) STORED
    REFERENCES rpe_v5.rpe_world(world_id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS rpe_window_cold_owner_idx ON rpe_v5.rpe_window_cold_chunk (owning_world_id);
CREATE INDEX IF NOT EXISTS rpe_workspace_cold_idx ON rpe_v5.rpe_workspace_artifact (world_id,cold_content_sha256,branch_id)
  WHERE cold_content_sha256 IS NOT NULL;

-- 8. Dynamic Lease-Epoch Structural Claim Gate Table (branch_ephemeral — C5):
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_structural_claim_lease (
  world_id      TEXT   NOT NULL,
  branch_id     TEXT   NOT NULL,
  claim_key     TEXT   NOT NULL,
  holder_run_id TEXT   NOT NULL,
  holder_seat   TEXT   NOT NULL,
  holder_stage  TEXT   NOT NULL CHECK (holder_stage IN ('live_turn','clerk','keeper','castlife','build_further','external_mcp')),
  lease_epoch   BIGINT NOT NULL,
  holder_status TEXT   NOT NULL DEFAULT 'active' CHECK (holder_status IN ('active','paused','faulted')),
  heartbeat_at  BIGINT NOT NULL,
  expires_at    BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, claim_key)
);

-- 9. Durable Client Command Idempotency & Steer Receipt Ledger (branch_ephemeral — C5, U2):
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_command_idempotency (
  world_id           TEXT  NOT NULL,
  branch_id          TEXT  NOT NULL,
  op_id              TEXT  NOT NULL,
  op_kind            TEXT  NOT NULL CHECK (op_kind IN ('steer','edit_steer','withdraw_steer','wake_steer','hold','stop','hotswap','cas_resolve')),
  target_key         TEXT  NOT NULL,
  status             TEXT  NOT NULL CHECK (status IN ('waiting_to_send','held_at_seat','delivered_to_model','acted_on','rejected','needs_check')),
  observed_rev_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  response_jsonb     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at         BIGINT NOT NULL,
  updated_at         BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, op_id)
);

ALTER TABLE rpe_v5.rpe_guidance_artifact ALTER COLUMN mode SET DEFAULT 'append';
`;
