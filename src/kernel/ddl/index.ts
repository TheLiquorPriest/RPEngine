// CORE §§2.2, 8.1, 10 and API chs. 1–6, 9. One serialized bootstrap for the world and read projections.
import { probePgVector, type PgVectorProbeResult } from "rp-harness";
import type { Sql, TransactionSql } from "postgres";

export const RPE_V5_CORE_TABLES = [
  "rpe_world", "rpe_world_opening", "rpe_branch",
  "rpe_reality", "rpe_branch_snapshot", "rpe_kernel_receipt",
  "rpe_entity_rev", "rpe_kernel_head_ptr", "rpe_chronicle_turn",
  "rpe_chronicle_take", "rpe_chronicle_beat", "rpe_cast_tier1_slot",
  "rpe_cast_tier2_memory", "rpe_cast_tier3_self", "rpe_cast_sensory_inbox",
  "rpe_cast_private_desk", "rpe_secret_twin_hash", "rpe_blueprint_component",
  "rpe_blueprint_tick_ledger", "rpe_media_asset", "rpe_media_binding",
  "rpe_seat_grant", "rpe_wiki_article", "rpe_wiki_backlink",
  "rpe_protected_unknown", "rpe_growth_proposal", "rpe_cast_objection",
  "rpe_engine_friction", "rpe_blueprint_archetype", "rpe_pending_external_request",
  "rpe_search_chunk", "rpe_auth_session", "rpe_entity_relation",
  "rpe_portal", "rpe_place_floor_plan", "rpe_wiki_collection",
  "rpe_wiki_template", "rpe_branch_module", "rpe_canon_proposal",
  "rpe_story_horizon", "rpe_wiki_activation_state",
  "rpe_blueprint_mount", "rpe_migration_report", "rpe_mcp_grant",
  "rpe_ingestion_job", "rpe_ingestion_charge", "rpe_ingestion_upload",
  "rpe_ingestion_source", "rpe_ingestion_candidate", "rpe_ingestion_tray",
  "rpe_ingestion_domain_pref", "rpe_ingestion_actor", "rpe_ingestion_edge",
  "rpe_epoch_run",
] as const;

const ddl = `
CREATE SCHEMA IF NOT EXISTS rpe_v5;
CREATE EXTENSION IF NOT EXISTS ltree;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_world (
  world_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  surface_voice TEXT NOT NULL DEFAULT 'parchment' CHECK (surface_voice IN ('parchment','arcane','editorial','noir')),
  forged_sovereignty JSONB NOT NULL,
  default_sovereignty JSONB NOT NULL,
  canon_rev BIGINT NOT NULL DEFAULT 1,
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_world_opening (
  world_id TEXT NOT NULL REFERENCES rpe_v5.rpe_world(world_id) ON DELETE CASCADE,
  opening_id TEXT NOT NULL,
  label TEXT NOT NULL,
  mode_preset TEXT NOT NULL CHECK (mode_preset IN ('play','table','showrun','workshop')),
  prose_template TEXT NOT NULL,
  initial_place_id TEXT,
  initial_clock_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (world_id, opening_id)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_branch (
  world_id TEXT NOT NULL REFERENCES rpe_v5.rpe_world(world_id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL,
  parent_branch_id TEXT,
  fork_turn_seq BIGINT,
  lineage_path LTREE NOT NULL,
  ancestry JSONB NOT NULL DEFAULT '[]'::jsonb,
  base_snapshot_id TEXT,
  disposition TEXT NOT NULL CHECK (disposition IN ('live','rehearsal','promoted','archived','discarded')),
  label TEXT NOT NULL,
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  head_seq BIGINT NOT NULL DEFAULT 0,
  active_reality_id TEXT NOT NULL DEFAULT 'r1',
  sovereignty_profile JSONB NOT NULL,
  story_source_mode TEXT NOT NULL DEFAULT 'everyone' CHECK (story_source_mode IN ('everyone','replies')),
  context_horizon_turn_seq BIGINT NOT NULL DEFAULT 0,
  rph_session_id TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id)
);
CREATE INDEX IF NOT EXISTS rpe_branch_tree_idx ON rpe_v5.rpe_branch USING GIST (lineage_path);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_reality (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  reality_id TEXT NOT NULL,
  label TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('world_revision','turn_snapshot_copy','blank_pocket')),
  source_world_id TEXT NOT NULL,
  source_revision_id TEXT,
  source_turn_seq BIGINT,
  clock_epoch_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  clock_rate_ratio DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  active_scene BOOLEAN NOT NULL DEFAULT FALSE,
  linked_world_id TEXT,
  PRIMARY KEY (world_id, branch_id, reality_id)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_branch_snapshot (
  snapshot_id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  at_turn_seq BIGINT NOT NULL,
  payload_jsonb JSONB NOT NULL,
  byte_size BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_kernel_receipt (
  receipt_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  reality_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  take_id TEXT NOT NULL,
  beat_index INTEGER NOT NULL DEFAULT 0,
  world_clock_ms DOUBLE PRECISION NOT NULL,
  actor_seat TEXT NOT NULL,
  op_kind TEXT NOT NULL,
  target_entity_ids TEXT[] NOT NULL DEFAULT '{}',
  target_place_id TEXT,
  before_slice JSONB NOT NULL,
  after_slice JSONB NOT NULL,
  worded_summary TEXT NOT NULL,
  sovereignty_snapshot JSONB NOT NULL,
  blueprint_id TEXT,
  blueprint_semver TEXT,
  superseded_by_receipt_id UUID,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS rpe_receipt_branch_turn_idx ON rpe_v5.rpe_kernel_receipt (world_id, branch_id, turn_seq DESC);
CREATE INDEX IF NOT EXISTS rpe_receipt_branch_reality_turn_idx ON rpe_v5.rpe_kernel_receipt
  (world_id, branch_id, reality_id, turn_seq DESC, created_at DESC) WHERE superseded_by_receipt_id IS NULL;
CREATE INDEX IF NOT EXISTS rpe_receipt_branch_op_idx ON rpe_v5.rpe_kernel_receipt (world_id, branch_id, op_kind);
CREATE INDEX IF NOT EXISTS rpe_receipt_entities_gin ON rpe_v5.rpe_kernel_receipt USING GIN (target_entity_ids);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_entity_rev (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  reality_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  receipt_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('person','place','item','container','vehicle','organization','parcel','abstract_concept')),
  canonical_name TEXT NOT NULL,
  human_handle TEXT,
  standing TEXT NOT NULL CHECK (standing IN ('provisional','established','canon')),
  speaker_color TEXT,
  state_json JSONB NOT NULL,
  physical_parent JSONB,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, reality_id, entity_id, turn_seq)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_kernel_head_ptr (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  reality_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  receipt_id UUID NOT NULL,
  kind TEXT NOT NULL,
  canonical_name TEXT NOT NULL,
  human_handle TEXT,
  standing TEXT NOT NULL,
  place_id TEXT,
  parent_entity_id TEXT,
  parent_mode TEXT CHECK (parent_mode IN ('at_place','inside','upon','part_of')),
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (branch_id, reality_id, entity_id)
);
CREATE INDEX IF NOT EXISTS rpe_head_ptr_place_idx ON rpe_v5.rpe_kernel_head_ptr (branch_id, reality_id, place_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_head_ptr_kind_idx ON rpe_v5.rpe_kernel_head_ptr (branch_id, reality_id, kind) WHERE NOT deleted;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_chronicle_turn (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  active_take_id TEXT NOT NULL,
  workflow_kind TEXT NOT NULL,
  situations TEXT[] NOT NULL,
  player_input_raw TEXT,
  player_channels JSONB,
  phase_b1_status TEXT NOT NULL CHECK (phase_b1_status IN ('pending','settled','faulted')),
  phase_b2_status TEXT NOT NULL CHECK (phase_b2_status IN ('pending','settled','faulted')),
  bookmarked BOOLEAN NOT NULL DEFAULT FALSE,
  chapter_title TEXT,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, turn_seq)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_chronicle_take (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  take_id TEXT NOT NULL,
  swipe_mode TEXT NOT NULL CHECK (swipe_mode IN ('initial','another_telling','afresh','partial_revise','historical_revise')),
  regeneration_feedback TEXT,
  starred BOOLEAN NOT NULL DEFAULT FALSE,
  pre_release_watermark_seq BIGINT,
  prng_seed NUMERIC(20,0) NOT NULL,
  provenance JSONB NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, turn_seq, take_id)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_chronicle_beat (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  take_id TEXT NOT NULL,
  beat_index INTEGER NOT NULL,
  part_name TEXT NOT NULL,
  reality_id TEXT NOT NULL,
  place_id TEXT,
  world_clock_ms DOUBLE PRECISION NOT NULL,
  prose_literal TEXT NOT NULL,
  speaker_spans JSONB NOT NULL DEFAULT '[]'::jsonb,
  receipt_ids UUID[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (world_id, branch_id, turn_seq, take_id, beat_index)
);
-- Sparse prefix joins resolve the branch from a preceding take. Before
-- statistics are available, seek the turn even without that branch key.
CREATE INDEX IF NOT EXISTS rpe_take_world_turn_idx ON rpe_v5.rpe_chronicle_take (world_id, turn_seq);
CREATE INDEX IF NOT EXISTS rpe_beat_world_turn_idx ON rpe_v5.rpe_chronicle_beat (world_id, turn_seq);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_cast_tier1_slot (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  slot_index SMALLINT NOT NULL CHECK (slot_index BETWEEN 1 AND 12),
  kind TEXT NOT NULL CHECK (kind IN ('scene_read','active_want','acute_fear','unspoken_subtext','material_pressure','active_plan')),
  text_vernacular TEXT NOT NULL,
  source_blueprint_id TEXT,
  updated_at_turn_seq BIGINT NOT NULL,
  PRIMARY KEY (branch_id, actor_id, slot_id)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_cast_tier2_memory (
  memory_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  world_clock_ms DOUBLE PRECISION NOT NULL,
  subjective_text TEXT NOT NULL,
  emotional_charge DOUBLE PRECISION NOT NULL CHECK (emotional_charge BETWEEN 0.0 AND 1.0),
  retention TEXT NOT NULL CHECK (retention IN ('ephemeral','scar','oath','secret')),
  source_receipt_ids UUID[] NOT NULL DEFAULT '{}',
  provenance JSONB NOT NULL,
  entity_refs TEXT[] NOT NULL DEFAULT '{}',
  place_id TEXT,
  tsv_en TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', subjective_text)) STORED
);
CREATE INDEX IF NOT EXISTS rpe_tier2_receipts_gin ON rpe_v5.rpe_cast_tier2_memory USING GIN (source_receipt_ids);
CREATE INDEX IF NOT EXISTS rpe_tier2_actor_turn_idx ON rpe_v5.rpe_cast_tier2_memory (branch_id, actor_id, turn_seq DESC);
CREATE INDEX IF NOT EXISTS rpe_tier2_tsv_gin ON rpe_v5.rpe_cast_tier2_memory USING GIN (tsv_en);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_cast_tier3_self (
  branch_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  seat_tier TEXT NOT NULL CHECK (seat_tier IN ('principal','ensemble_member','extra','parked')),
  ensemble_group_id TEXT,
  understudy_mode TEXT NOT NULL DEFAULT 'off' CHECK (understudy_mode IN ('off','mind','spirit','free')),
  cast_line_trusted BOOLEAN NOT NULL DEFAULT FALSE,
  payload_jsonb JSONB NOT NULL,
  updated_at_turn_seq BIGINT NOT NULL,
  PRIMARY KEY (branch_id, actor_id)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_cast_sensory_inbox (
  sensory_id UUID PRIMARY KEY,
  branch_id TEXT NOT NULL,
  reality_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  beat_index INTEGER NOT NULL,
  source_receipt_id UUID,
  clarity TEXT NOT NULL CHECK (clarity IN ('clear','muffled','visual_only','indistinct')),
  perceived_text TEXT NOT NULL,
  encoding_state TEXT NOT NULL CHECK (encoding_state IN ('heard_waiting','alerted_mid_scene','consolidated')),
  tripped_stake_telemetry TEXT
);
CREATE INDEX IF NOT EXISTS rpe_sensory_inbox_pending_idx ON rpe_v5.rpe_cast_sensory_inbox (branch_id, actor_id, encoding_state);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_cast_private_desk (
  branch_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  doc_path TEXT NOT NULL,
  content_md TEXT NOT NULL,
  updated_at_turn_seq BIGINT NOT NULL,
  PRIMARY KEY (branch_id, actor_id, doc_path)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_secret_twin_hash (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  norm_sha256 TEXT NOT NULL,
  known_seat_ids TEXT[] NOT NULL,
  hidden_from_seat_ids TEXT[] NOT NULL,
  source_ref TEXT NOT NULL,
  PRIMARY KEY (world_id, branch_id, norm_sha256, source_ref)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_blueprint_mount (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  blueprint_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  semver TEXT NOT NULL,
  granularity TEXT NOT NULL CHECK (granularity IN ('off','narrative','detailed','simulation')),
  rule_binding_policy TEXT NOT NULL DEFAULT 'log_and_reconcile' CHECK (rule_binding_policy IN ('log_and_reconcile','hard_stop_before_release')),
  verb_approval_policies JSONB NOT NULL DEFAULT '{}'::jsonb,
  paused_hooks TEXT[] NOT NULL DEFAULT '{}',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  bundle_jsonb JSONB,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, blueprint_id)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_migration_report (
  migration_id TEXT PRIMARY KEY,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('pg_v4','sqlite_v4','combined')),
  status TEXT NOT NULL CHECK (status IN ('running','verified','aborted','completed')),
  schema_pointer_flipped BOOLEAN NOT NULL DEFAULT FALSE,
  peak_rss_bytes BIGINT NOT NULL DEFAULT 0,
  table_digests_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  started_at BIGINT NOT NULL,
  completed_at BIGINT
);
CREATE INDEX IF NOT EXISTS rpe_migration_latest ON rpe_v5.rpe_migration_report (schema_pointer_flipped DESC, started_at DESC, migration_id DESC);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_blueprint_component (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  reality_id TEXT NOT NULL,
  blueprint_id TEXT NOT NULL,
  component_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  semver TEXT NOT NULL,
  data_jsonb JSONB NOT NULL,
  PRIMARY KEY (branch_id, reality_id, blueprint_id, component_id, entity_id)
);
CREATE INDEX IF NOT EXISTS rpe_bp_comp_gin ON rpe_v5.rpe_blueprint_component USING GIN (data_jsonb jsonb_path_ops);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_blueprint_tick_ledger (
  branch_id TEXT NOT NULL,
  reality_id TEXT NOT NULL,
  blueprint_id TEXT NOT NULL,
  schedule_id TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  period_key TEXT NOT NULL,
  receipt_id UUID NOT NULL,
  settled_at_clock_ms DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (branch_id, reality_id, blueprint_id, schedule_id, entity_id, period_key)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_media_asset (
  media_sha256 TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  byte_size BIGINT NOT NULL,
  thumb_sha256 TEXT,
  storage_rel_path TEXT NOT NULL,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_media_binding (
  binding_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  media_sha256 TEXT NOT NULL REFERENCES rpe_v5.rpe_media_asset(media_sha256),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('entity_portrait','entity_expression','place_map','wiki_plate','turn_picture','chat_attachment')),
  target_id TEXT NOT NULL,
  expression_tag TEXT,
  picture_ledger_state TEXT CHECK (picture_ledger_state IN ('kept','lost')),
  membrane_visibility JSONB NOT NULL,
  created_at_turn_seq BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS rpe_media_turn_picture_idx ON rpe_v5.rpe_media_binding
  (target_id, world_id, branch_id, binding_id) WHERE target_kind='turn_picture';

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_seat_grant (
  grant_id TEXT PRIMARY KEY,
  token_sha256 TEXT NOT NULL UNIQUE,
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  seat_id TEXT NOT NULL,
  allowed_posture TEXT NOT NULL DEFAULT 'table_player' CHECK (allowed_posture IN ('table_player','consumer_reader')),
  label TEXT NOT NULL,
  expires_at BIGINT,
  revoked_at BIGINT,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_wiki_article (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  collection_id TEXT,
  title TEXT NOT NULL,
  entity_id TEXT,
  human_handle TEXT,
  markdown_template TEXT NOT NULL,
  activation_rule JSONB NOT NULL,
  turn_seq BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, slug)
);
CREATE INDEX IF NOT EXISTS rpe_wiki_entity_idx ON rpe_v5.rpe_wiki_article (world_id, branch_id, entity_id) WHERE entity_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_wiki_backlink (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  from_slug TEXT NOT NULL,
  to_slug TEXT NOT NULL,
  section_anchor TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (world_id, branch_id, from_slug, to_slug, section_anchor)
);
CREATE INDEX IF NOT EXISTS rpe_wiki_backlink_to_idx ON rpe_v5.rpe_wiki_backlink (world_id, branch_id, to_slug);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_protected_unknown (
  lock_id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL,
  branch_id TEXT,
  subject TEXT NOT NULL,
  scope_tags TEXT[] NOT NULL DEFAULT '{}',
  forbidden_resolution_claims TEXT[] NOT NULL DEFAULT '{}',
  locked_by TEXT NOT NULL CHECK (locked_by IN ('owner','ingestion','author_ruling')),
  status TEXT NOT NULL DEFAULT 'locked' CHECK (status IN ('locked','released')),
  released_at_turn_seq BIGINT,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_growth_proposal (
  proposal_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  target_pillar TEXT NOT NULL,
  proposed_text TEXT NOT NULL,
  justification TEXT NOT NULL,
  source_receipt_ids UUID[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','edited','struck')),
  resolved_text TEXT,
  resolved_at BIGINT
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_cast_objection (
  objection_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  beat_index INTEGER NOT NULL DEFAULT 0,
  reason_text TEXT NOT NULL,
  disposition TEXT NOT NULL DEFAULT 'pending' CHECK (disposition IN ('pending','kept','ask','revise')),
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_engine_friction (
  friction_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  actor_seat TEXT NOT NULL,
  blueprint_id TEXT,
  summary TEXT NOT NULL,
  details_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  seeded_blueprint_draft_id TEXT,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_blueprint_archetype (
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  blueprint_id TEXT NOT NULL,
  archetype_id TEXT NOT NULL,
  label TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  default_components JSONB NOT NULL,
  competence_tags TEXT[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (world_id, branch_id, blueprint_id, archetype_id)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_mcp_grant (
  grant_id UUID PRIMARY KEY,
  token_sha256 TEXT NOT NULL UNIQUE,
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  seat_role TEXT NOT NULL,
  seat_id TEXT,
  write_policy TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  revoked_at BIGINT,
  FOREIGN KEY (world_id, branch_id) REFERENCES rpe_v5.rpe_branch(world_id, branch_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_pending_external_request (
  request_id UUID PRIMARY KEY,
  world_id TEXT,
  branch_id TEXT,
  source_protocol TEXT NOT NULL CHECK (source_protocol IN ('mcp','acp','blueprint_verb')),
  source_label TEXT NOT NULL,
  action_name TEXT NOT NULL,
  args_preview JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','expired')),
  created_at BIGINT NOT NULL,
  resolved_at BIGINT
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_search_chunk (
  chunk_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  reality_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL,
  world_clock_ms DOUBLE PRECISION NOT NULL,
  layer SMALLINT NOT NULL CHECK (layer BETWEEN 1 AND 4),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('prose','dialogue','beat','receipt','wiki','blueprint','memory')),
  source_id TEXT NOT NULL,
  place_id TEXT,
  speaker_id TEXT,
  entity_ids TEXT[] NOT NULL DEFAULT '{}',
  blueprint_id TEXT,
  membrane_acl JSONB NOT NULL,
  title_or_handle TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL,
  tsv_en TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', title_or_handle || ' ' || body_text)) STORED,
  tsv_simple TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', title_or_handle || ' ' || body_text)) STORED
);
CREATE INDEX IF NOT EXISTS rpe_search_tsv_en_gin ON rpe_v5.rpe_search_chunk USING GIN (tsv_en);
CREATE INDEX IF NOT EXISTS rpe_search_tsv_simple_gin ON rpe_v5.rpe_search_chunk USING GIN (tsv_simple);
CREATE INDEX IF NOT EXISTS rpe_search_trgm_gin ON rpe_v5.rpe_search_chunk USING GIN (title_or_handle gin_trgm_ops);
CREATE INDEX IF NOT EXISTS rpe_search_entities_gin ON rpe_v5.rpe_search_chunk USING GIN (entity_ids);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_auth_session (
  session_id TEXT PRIMARY KEY,
  token_sha256 TEXT NOT NULL UNIQUE,
  csrf_sha256 TEXT NOT NULL,
  principal_kind TEXT NOT NULL CHECK (principal_kind IN ('owner','seat_player','hud_companion')),
  grant_id TEXT REFERENCES rpe_v5.rpe_seat_grant(grant_id) ON DELETE CASCADE,
  world_id TEXT, branch_id TEXT, seat_id TEXT,
  device_label TEXT NOT NULL, created_at BIGINT NOT NULL, last_seen_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL, revoked_at BIGINT,
  CHECK (principal_kind <> 'seat_player' OR
    (grant_id IS NOT NULL AND world_id IS NOT NULL AND branch_id IS NOT NULL AND seat_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS rpe_session_active_idx ON rpe_v5.rpe_auth_session (last_seen_at DESC, session_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS rpe_session_grant_idx ON rpe_v5.rpe_auth_session (grant_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_entity_relation (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  relation_id TEXT NOT NULL, turn_seq BIGINT NOT NULL, type TEXT NOT NULL,
  from_entity_id TEXT NOT NULL, to_entity_id TEXT NOT NULL, attributes JSONB NOT NULL DEFAULT '{}',
  valid_from_clock_ms DOUBLE PRECISION NOT NULL, valid_until_clock_ms DOUBLE PRECISION,
  visibility TEXT NOT NULL CHECK (visibility IN ('public','restricted','secret')),
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, reality_id, relation_id, turn_seq)
);
CREATE INDEX IF NOT EXISTS rpe_relation_from_idx ON rpe_v5.rpe_entity_relation (world_id, branch_id, reality_id, from_entity_id, turn_seq DESC);
CREATE INDEX IF NOT EXISTS rpe_relation_to_idx ON rpe_v5.rpe_entity_relation (world_id, branch_id, reality_id, to_entity_id, turn_seq DESC);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_portal (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, portal_id TEXT NOT NULL, turn_seq BIGINT NOT NULL,
  from_reality_id TEXT NOT NULL, from_place_id TEXT NOT NULL, to_reality_id TEXT NOT NULL, to_place_id TEXT NOT NULL,
  kind TEXT CHECK (kind IN ('dimensional','temporal','dream','astral')),
  bidirectional BOOLEAN NOT NULL, permeability JSONB NOT NULL, transit_rule_blueprint TEXT,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  CHECK (from_reality_id = to_reality_id OR kind IS NOT NULL),
  PRIMARY KEY (world_id, branch_id, portal_id, turn_seq)
);
CREATE INDEX IF NOT EXISTS rpe_portal_from_idx ON rpe_v5.rpe_portal (world_id, branch_id, from_reality_id, from_place_id, turn_seq DESC);
CREATE INDEX IF NOT EXISTS rpe_portal_to_idx ON rpe_v5.rpe_portal (world_id, branch_id, to_reality_id, to_place_id, turn_seq DESC);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_place_floor_plan (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL, place_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL, scale_meters DOUBLE PRECISION NOT NULL CHECK (scale_meters IN (0.74,1,1.5,3)),
  rooms JSONB NOT NULL, walls JSONB NOT NULL, fixtures JSONB NOT NULL, anchor_zones JSONB NOT NULL,
  PRIMARY KEY (world_id, branch_id, reality_id, place_id, turn_seq)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_wiki_collection (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, collection_id TEXT NOT NULL,
  title TEXT NOT NULL, enabled BOOLEAN NOT NULL, activation_rule JSONB NOT NULL, updated_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, collection_id)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_wiki_template (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, template_id TEXT NOT NULL,
  title TEXT NOT NULL, articles JSONB NOT NULL, updated_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, template_id)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_branch_module (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, module_id TEXT NOT NULL,
  label TEXT NOT NULL, enabled BOOLEAN NOT NULL, collection_id TEXT NOT NULL,
  tone_overlay JSONB NOT NULL, blueprint_activation JSONB, sovereignty_preset JSONB, updated_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, module_id)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_canon_proposal (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, proposal_id UUID NOT NULL, turn_seq BIGINT NOT NULL,
  expected_canon_rev BIGINT NOT NULL, before_slice JSONB NOT NULL, after_slice JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_at BIGINT NOT NULL, resolved_at BIGINT,
  PRIMARY KEY (world_id, branch_id, proposal_id)
);
CREATE INDEX IF NOT EXISTS rpe_proposal_queue_idx ON rpe_v5.rpe_canon_proposal (world_id, branch_id, status, created_at, proposal_id);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_story_horizon (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL, horizon_id TEXT NOT NULL,
  turn_seq BIGINT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('arc','thread','horizon','quest')),
  title TEXT NOT NULL, payload_jsonb JSONB NOT NULL, due_clock_ms DOUBLE PRECISION,
  discovered_by_seat_ids TEXT[] NOT NULL DEFAULT '{}', deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, reality_id, horizon_id, turn_seq)
);
CREATE INDEX IF NOT EXISTS rpe_horizon_kind_idx ON rpe_v5.rpe_story_horizon (world_id, branch_id, reality_id, kind, due_clock_ms);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_wiki_activation_state (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL, seat_id TEXT NOT NULL,
  slug TEXT NOT NULL, turn_seq BIGINT NOT NULL, activated_at_turn_seq BIGINT NOT NULL,
  sticky_until_turn_seq BIGINT, sticky_until_clock_ms DOUBLE PRECISION, cooldown_until_turn_seq BIGINT, scene_id TEXT,
  PRIMARY KEY (world_id, branch_id, reality_id, seat_id, slug, turn_seq)
);
CREATE INDEX IF NOT EXISTS rpe_search_scope_idx ON rpe_v5.rpe_search_chunk (world_id, branch_id, reality_id, turn_seq DESC);
CREATE INDEX IF NOT EXISTS rpe_wiki_handle_idx ON rpe_v5.rpe_wiki_article (world_id, branch_id, human_handle);
CREATE INDEX IF NOT EXISTS rpe_world_list_idx ON rpe_v5.rpe_world (archived, updated_at DESC, world_id);

-- CORE §10, API §9. A job owns its staging rows. Branch deletion cascades even
-- when the corpus or a half-completed excavation was never committed.
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_ingestion_job (
  job_id TEXT PRIMARY KEY, world_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  reality_id TEXT NOT NULL, base_seq BIGINT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('preflight','running','paused','cancelled','review','committed')),
  stage INTEGER NOT NULL CHECK(stage BETWEEN 1 AND 5),
  preflight JSONB NOT NULL, spend_cap_usd NUMERIC, spent_usd NUMERIC NOT NULL DEFAULT 0,
  checkpoint INTEGER NOT NULL DEFAULT 0, actor_cursor TEXT NOT NULL DEFAULT '',
  generation INTEGER NOT NULL DEFAULT 0, pause_reason TEXT, scorecard JSONB,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
  FOREIGN KEY (world_id,branch_id) REFERENCES rpe_v5.rpe_branch ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS rpe_ingestion_jobs ON rpe_v5.rpe_ingestion_job
  (world_id,((status='running') AND (preflight ? 'epoch')) DESC,created_at DESC,job_id DESC);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_ingestion_charge (
  job_id TEXT NOT NULL REFERENCES rpe_v5.rpe_ingestion_job ON DELETE CASCADE,
  request_id TEXT NOT NULL, reserved_usd NUMERIC NOT NULL, PRIMARY KEY(job_id,request_id)
);
ALTER TABLE rpe_v5.rpe_ingestion_charge ADD COLUMN IF NOT EXISTS result JSONB;
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_ingestion_upload (
  world_id TEXT NOT NULL REFERENCES rpe_v5.rpe_world ON DELETE CASCADE,
  upload_id TEXT NOT NULL, part INTEGER NOT NULL, content TEXT NOT NULL,
  PRIMARY KEY(world_id,upload_id,part)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_ingestion_source (
  job_id TEXT NOT NULL REFERENCES rpe_v5.rpe_ingestion_job ON DELETE CASCADE,
  ordinal INTEGER NOT NULL, source_id TEXT NOT NULL, authority TEXT NOT NULL,
  kind TEXT NOT NULL, passage TEXT NOT NULL, citation JSONB NOT NULL, converted JSONB NOT NULL,
  PRIMARY KEY(job_id,ordinal)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_ingestion_candidate (
  job_id TEXT NOT NULL REFERENCES rpe_v5.rpe_ingestion_job ON DELETE CASCADE,
  candidate_id TEXT NOT NULL, ordinal BIGINT GENERATED ALWAYS AS IDENTITY,
  category TEXT NOT NULL, kind TEXT NOT NULL, payload JSONB NOT NULL, citation JSONB NOT NULL,
  authority TEXT NOT NULL, confidence DOUBLE PRECISION NOT NULL CHECK(confidence BETWEEN 0 AND 1),
  causal_dependents_count INTEGER NOT NULL DEFAULT 0, conflict_severity TEXT NOT NULL DEFAULT 'none'
    CHECK(conflict_severity IN ('none','soft','hard_contradiction','causal_break','protected_unknown_clash')),
  conflict_score DOUBLE PRECISION NOT NULL DEFAULT 0, conflicts JSONB NOT NULL DEFAULT '[]',
  subject_key TEXT, claim_value TEXT, actor_id TEXT,
  decision TEXT NOT NULL DEFAULT 'pending' CHECK(decision IN ('pending','accept','edit','reject','keep_as_layer3_testimony')),
  target_actor_id TEXT, PRIMARY KEY(job_id,candidate_id)
);
CREATE INDEX IF NOT EXISTS rpe_ingestion_category ON rpe_v5.rpe_ingestion_candidate (job_id,category,ordinal);
CREATE INDEX IF NOT EXISTS rpe_ingestion_clean ON rpe_v5.rpe_ingestion_candidate (job_id,category,ordinal)
  WHERE conflict_severity='none' OR decision<>'pending';
CREATE INDEX IF NOT EXISTS rpe_ingestion_exceptions ON rpe_v5.rpe_ingestion_candidate (job_id,category,ordinal)
  WHERE conflict_severity<>'none' AND decision='pending';
CREATE INDEX IF NOT EXISTS rpe_ingestion_pair ON rpe_v5.rpe_ingestion_candidate (job_id,subject_key,ordinal) WHERE subject_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS rpe_ingestion_kind ON rpe_v5.rpe_ingestion_candidate (job_id,kind,ordinal);
CREATE INDEX IF NOT EXISTS rpe_ingestion_scene ON rpe_v5.rpe_ingestion_candidate
  (job_id,(payload->>'sourceSceneId'),ordinal) WHERE kind='scene';
CREATE INDEX IF NOT EXISTS rpe_ingestion_order ON rpe_v5.rpe_ingestion_candidate (job_id,ordinal);
CREATE INDEX IF NOT EXISTS rpe_ingestion_person ON rpe_v5.rpe_ingestion_candidate (job_id,actor_id,kind,ordinal);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_ingestion_tray (
  job_id TEXT NOT NULL REFERENCES rpe_v5.rpe_ingestion_job ON DELETE CASCADE,
  category TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 0,
  conflicts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(job_id,category)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_ingestion_domain_pref (
  world_id TEXT NOT NULL REFERENCES rpe_v5.rpe_world ON DELETE CASCADE, category TEXT NOT NULL,
  review_depth TEXT NOT NULL CHECK(review_depth IN ('express','balanced','exhaustive')),
  PRIMARY KEY(world_id,category)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_ingestion_actor (
  job_id TEXT NOT NULL REFERENCES rpe_v5.rpe_ingestion_job ON DELETE CASCADE,
  actor_id TEXT NOT NULL, name TEXT NOT NULL, citation JSONB NOT NULL, PRIMARY KEY(job_id,actor_id)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_ingestion_edge (
  job_id TEXT NOT NULL, scene_id TEXT NOT NULL, actor_id TEXT NOT NULL, ordinal BIGINT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('firsthand','rumor')), source_actor_id TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL, spin TEXT NOT NULL, hops INTEGER NOT NULL,
  PRIMARY KEY(job_id,scene_id,actor_id,mode,source_actor_id),
  FOREIGN KEY(job_id,scene_id) REFERENCES rpe_v5.rpe_ingestion_candidate ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS rpe_ingestion_life ON rpe_v5.rpe_ingestion_edge (job_id,actor_id,ordinal DESC);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_epoch_run (
  run_id TEXT PRIMARY KEY, world_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES rpe_v5.rpe_ingestion_job ON DELETE CASCADE,
  config JSONB NOT NULL, status TEXT NOT NULL CHECK(status IN ('running','paused','interrupted','completed','cancelled')),
  step INTEGER NOT NULL, head_seq BIGINT NOT NULL, clock_ms DOUBLE PRECISION NOT NULL,
  state JSONB NOT NULL, interrupt JSONB, updated_at BIGINT NOT NULL,
  FOREIGN KEY(world_id,branch_id) REFERENCES rpe_v5.rpe_branch ON DELETE CASCADE
);
DO $epoch$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='rpe_v5.rpe_epoch_run'::regclass
    AND conname='rpe_epoch_run_status_check' AND pg_get_constraintdef(oid) NOT LIKE '%cancelled%' LIMIT 1) THEN
    ALTER TABLE rpe_v5.rpe_epoch_run DROP CONSTRAINT rpe_epoch_run_status_check,
      ADD CONSTRAINT rpe_epoch_run_status_check CHECK(status IN ('running','paused','interrupted','completed','cancelled'));
  END IF;
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('rpe_v5.rpe_epoch_branch')
    AND pg_get_expr(indpred,indrelid) NOT LIKE '%cancelled%' LIMIT 1) THEN
    DROP INDEX rpe_v5.rpe_epoch_branch;
  END IF;
END $epoch$;
CREATE UNIQUE INDEX IF NOT EXISTS rpe_epoch_branch ON rpe_v5.rpe_epoch_run (world_id,branch_id)
  WHERE status NOT IN ('completed','cancelled');
`;

function locked<T>(sql: Sql | TransactionSql, fn: (tx: TransactionSql) => Promise<T>) {
  const migrate = async (tx: TransactionSql) => {
    await tx`SELECT pg_advisory_xact_lock(7245001)`;
    return fn(tx);
  };
  return "savepoint" in sql ? sql.savepoint(migrate) : sql.begin(migrate);
}

export async function ensureRpeV5Schema(sql: Sql | TransactionSql): Promise<PgVectorProbeResult> {
  return locked(sql, async tx => {
    await tx.unsafe(ddl).simple();
    // RPH isolates a denied optional extension install in its own savepoint.
    return probePgVector(tx);
  });
}

export async function ensureHalfvecPartitionTable(sql: Sql | TransactionSql, modelSlug: string, dims: number) {
  const table = `rpe_search_vec_${modelSlug}_${dims}`;
  if (!Number.isInteger(dims) || dims < 1 || dims > 4000 || !/^[a-z0-9_-]+$/.test(modelSlug)
    || table.length + "_hnsw".length > 63) throw new RangeError("Invalid halfvec model slug or dimensions");
  return locked(sql, async tx => {
    if (!(await probePgVector(tx)).halfvecSupported) return null;
    await tx.unsafe(`CREATE TABLE IF NOT EXISTS rpe_v5."${table}" (
      chunk_id UUID PRIMARY KEY REFERENCES rpe_v5.rpe_search_chunk(chunk_id) ON DELETE CASCADE,
      emb halfvec(${dims}) NOT NULL
    )`);
    await tx.unsafe(`CREATE INDEX IF NOT EXISTS "${table}_hnsw" ON rpe_v5."${table}" USING hnsw (emb halfvec_cosine_ops)`);
    return table;
  });
}
