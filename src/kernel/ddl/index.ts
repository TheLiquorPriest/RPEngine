// CORE §§2, 8.1, 9.1, 10 and API §§1–6, 9. Serialize native schema setup across isolates.
import { probePgVector, type PgVectorProbeResult } from "rp-harness";
import type { Sql, TransactionSql } from "postgres";
import { upgradeCampaignRoles } from "./roles";
import { v54Ddl } from "./v54";
import { v53Ddl } from "./v53";
import { v52Ddl } from "./v52";
import { verifyTableLifecycleRegistry } from "./registry";
export * from "./registry";

const ddl = `
CREATE SCHEMA IF NOT EXISTS rpe_v5;
CREATE EXTENSION IF NOT EXISTS ltree;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_world (
  world_id TEXT PRIMARY KEY, title TEXT NOT NULL,
  surface_voice TEXT NOT NULL DEFAULT 'parchment' CHECK (surface_voice IN ('parchment','arcane','editorial','noir')),
  default_posture_mode TEXT NOT NULL DEFAULT 'solo_play' CHECK (default_posture_mode IN ('solo_play','vtt_table','book_showrun','world_forge')),
  forged_sovereignty JSONB NOT NULL, default_sovereignty JSONB NOT NULL,
  canon_rev BIGINT NOT NULL DEFAULT 1, archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_world_opening (
  world_id TEXT NOT NULL REFERENCES rpe_v5.rpe_world(world_id) ON DELETE CASCADE,
  opening_id TEXT NOT NULL, label TEXT NOT NULL,
  mode_preset TEXT NOT NULL CHECK (mode_preset IN ('solo_play','vtt_table','book_showrun','world_forge')),
  prose_template TEXT NOT NULL, initial_place_id TEXT,
  initial_clock_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  initial_pov_entity_ids TEXT[] NOT NULL DEFAULT '{}',
  initial_cast_placements JSONB NOT NULL DEFAULT '[]'::jsonb,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (world_id, opening_id)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_branch (
  world_id TEXT NOT NULL REFERENCES rpe_v5.rpe_world(world_id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL, parent_branch_id TEXT, fork_state_seq BIGINT, fork_turn_seq BIGINT,
  lineage_path LTREE NOT NULL,
  ancestry JSONB NOT NULL DEFAULT '[]'::jsonb, base_snapshot_id TEXT,
  disposition TEXT NOT NULL CHECK (disposition IN ('live','rehearsal','promoted','archived','discarded')),
  label TEXT NOT NULL, pinned BOOLEAN NOT NULL DEFAULT FALSE,
  head_seq BIGINT NOT NULL DEFAULT 0, head_turn_seq BIGINT NOT NULL DEFAULT 0,
  active_reality_id TEXT NOT NULL DEFAULT 'r1', sovereignty_profile JSONB NOT NULL,
  story_source_mode TEXT NOT NULL DEFAULT 'everyone' CHECK (story_source_mode IN ('everyone','replies')), scene_focalizer_actor_id TEXT,
  vtt_turn_mode TEXT NOT NULL DEFAULT 'free_form' CHECK (vtt_turn_mode IN ('free_form','turn_order','simultaneous_collect')),
  context_horizon_turn_seq BIGINT NOT NULL DEFAULT 0, rph_session_id TEXT NOT NULL,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id)
);
CREATE INDEX IF NOT EXISTS rpe_branch_tree_idx ON rpe_v5.rpe_branch USING GIST (lineage_path);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_reality (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  label TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('world_revision','turn_snapshot_copy','blank_pocket')),
  source_world_id TEXT NOT NULL, source_revision_id TEXT, source_turn_seq BIGINT,
  clock_epoch_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  clock_rate_ratio DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  active_scene BOOLEAN NOT NULL DEFAULT FALSE, linked_world_id TEXT,
  PRIMARY KEY (world_id, branch_id, reality_id)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_branch_snapshot (
  snapshot_id TEXT PRIMARY KEY, world_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  at_state_seq BIGINT NOT NULL, at_turn_seq BIGINT NOT NULL, payload_jsonb JSONB NOT NULL,
  byte_size BIGINT NOT NULL, created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_kernel_receipt (
  receipt_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  state_seq BIGINT NOT NULL, literary_turn_seq BIGINT, take_id TEXT,
  beat_index INTEGER NOT NULL DEFAULT 0, world_clock_ms DOUBLE PRECISION NOT NULL, actor_seat TEXT NOT NULL, op_kind TEXT NOT NULL,
  target_entity_ids TEXT[] NOT NULL DEFAULT '{}', target_place_id TEXT,
  before_slice JSONB NOT NULL, after_slice JSONB NOT NULL, worded_summary TEXT NOT NULL,
  sovereignty_snapshot JSONB NOT NULL, blueprint_id TEXT, blueprint_semver TEXT,
  superseded_by_receipt_id UUID, created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS rpe_receipt_branch_state_idx ON rpe_v5.rpe_kernel_receipt (world_id, branch_id, state_seq DESC);
CREATE INDEX IF NOT EXISTS rpe_wiki_receipt_slug_idx
  ON rpe_v5.rpe_kernel_receipt (world_id, branch_id, state_seq, (after_slice->>'slug'), beat_index DESC, receipt_id DESC)
  WHERE op_kind = 'wiki.article';
CREATE INDEX IF NOT EXISTS rpe_mind_revision_idx ON rpe_v5.rpe_kernel_receipt
  (world_id,branch_id,op_kind,(after_slice->>'id'),state_seq DESC,created_at DESC) WHERE after_slice ? 'id';
CREATE INDEX IF NOT EXISTS rpe_receipt_entities_gin ON rpe_v5.rpe_kernel_receipt USING GIN (target_entity_ids);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_entity_rev (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  entity_id TEXT NOT NULL, state_seq BIGINT NOT NULL, literary_turn_seq BIGINT,
  receipt_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('person','place','item','container','vehicle','collective','parcel','phenomenon')),
  canonical_name TEXT NOT NULL, human_handle TEXT,
  standing TEXT NOT NULL CHECK (standing IN ('provisional','established','canon','retired')),
  speaker_color TEXT, alive_or_intact BOOLEAN NOT NULL DEFAULT TRUE,
  is_public_baseline BOOLEAN NOT NULL DEFAULT FALSE, state_json JSONB NOT NULL,
  physical_parent JSONB, deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, reality_id, entity_id, state_seq)
);

CREATE INDEX IF NOT EXISTS rpe_entity_receipt_idx ON rpe_v5.rpe_entity_rev (receipt_id, reality_id, entity_id);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_relation_rev (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  relation_id TEXT NOT NULL, state_seq BIGINT NOT NULL, literary_turn_seq BIGINT,
  receipt_id UUID NOT NULL, relation_type TEXT NOT NULL, from_entity_id TEXT NOT NULL,
  to_entity_id TEXT NOT NULL, attributes_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  valid_from_clock_ms DOUBLE PRECISION NOT NULL DEFAULT 0,
  valid_until_clock_ms DOUBLE PRECISION,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','restricted','secret')),
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, reality_id, relation_id, state_seq)
);
CREATE INDEX IF NOT EXISTS rpe_rel_from_idx ON rpe_v5.rpe_relation_rev (branch_id, reality_id, from_entity_id, state_seq DESC);
CREATE INDEX IF NOT EXISTS rpe_rel_to_idx   ON rpe_v5.rpe_relation_rev (branch_id, reality_id, to_entity_id, state_seq DESC);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_kernel_head_ptr (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  entity_id TEXT NOT NULL, state_seq BIGINT NOT NULL, literary_turn_seq BIGINT,
  receipt_id UUID NOT NULL, kind TEXT NOT NULL, canonical_name TEXT NOT NULL,
  human_handle TEXT, standing TEXT NOT NULL, place_id TEXT, parent_entity_id TEXT,
  parent_mode TEXT CHECK (parent_mode IN ('at_place','inside','upon','part_of')),
  alive_or_intact BOOLEAN NOT NULL DEFAULT TRUE, deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (branch_id, reality_id, entity_id)
);
CREATE INDEX IF NOT EXISTS rpe_head_ptr_place_idx ON rpe_v5.rpe_kernel_head_ptr (branch_id, reality_id, place_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_head_cast_idx ON rpe_v5.rpe_kernel_head_ptr
  (branch_id,reality_id,place_id,md5(entity_id)) WHERE kind='person' AND NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_head_ptr_kind_idx  ON rpe_v5.rpe_kernel_head_ptr (branch_id, reality_id, kind) WHERE NOT deleted;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_place_floor_plan (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  place_id TEXT NOT NULL, state_seq BIGINT NOT NULL,
  geometry_mode TEXT NOT NULL DEFAULT 'metric_grid' CHECK (geometry_mode IN ('metric_grid','hex_grid','node_route_map')),
  scale_meters DOUBLE PRECISION NOT NULL DEFAULT 1.0, plan_jsonb JSONB NOT NULL,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, reality_id, place_id, state_seq)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_portal (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, portal_id TEXT NOT NULL,
  state_seq BIGINT NOT NULL, from_reality_id TEXT NOT NULL, from_place_id TEXT NOT NULL,
  to_reality_id TEXT NOT NULL, to_place_id TEXT NOT NULL,
  bidirectional BOOLEAN NOT NULL DEFAULT TRUE, traversal_jsonb JSONB NOT NULL,
  visual_jsonb JSONB NOT NULL, attenuation_db DOUBLE PRECISION NOT NULL DEFAULT 0,
  transit_rule_blueprint TEXT,
  CHECK (from_reality_id = to_reality_id OR cross_reality_kind IS NOT NULL),
  cross_reality_kind TEXT CHECK (cross_reality_kind IN ('dimensional','temporal','dream','astral')),
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, portal_id, state_seq)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_chronicle_turn (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, turn_seq BIGINT NOT NULL,
  active_take_id TEXT NOT NULL, committed_state_seq BIGINT, prior_committed_state_seq BIGINT,
  workflow_kind TEXT NOT NULL, situations TEXT[] NOT NULL, player_input_raw TEXT, player_channels JSONB,
  phase_b1_status TEXT NOT NULL CHECK (phase_b1_status IN ('pending','settled','faulted')),
  phase_b2_status TEXT NOT NULL CHECK (phase_b2_status IN ('pending','settled','faulted')),
  bookmarked BOOLEAN NOT NULL DEFAULT FALSE, chapter_title TEXT, created_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, turn_seq)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_chronicle_take (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, turn_seq BIGINT NOT NULL, take_id TEXT NOT NULL,
  swipe_mode TEXT NOT NULL CHECK (swipe_mode IN ('initial','another_telling','afresh','partial_revise','historical_revise')),
  regeneration_feedback TEXT, starred BOOLEAN NOT NULL DEFAULT FALSE,
  pre_turn_state_seq BIGINT NOT NULL DEFAULT 0, post_turn_state_seq BIGINT NOT NULL DEFAULT 0,
  beat_actor_entry_points JSONB NOT NULL DEFAULT '{}'::jsonb, prng_seed NUMERIC(20,0) NOT NULL,
  provenance JSONB NOT NULL, created_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, turn_seq, take_id)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_chronicle_beat (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, turn_seq BIGINT NOT NULL,
  take_id TEXT NOT NULL, beat_index INTEGER NOT NULL, part_name TEXT NOT NULL,
  reality_id TEXT NOT NULL, place_id TEXT, scene_focalizer_actor_id TEXT,
  world_clock_ms DOUBLE PRECISION NOT NULL, prose_literal TEXT NOT NULL,
  speaker_spans JSONB NOT NULL DEFAULT '[]'::jsonb,
  membrane_acl JSONB NOT NULL DEFAULT '{"visibility":"public","knownSeatIds":[]}'::jsonb,
  receipt_ids UUID[] NOT NULL DEFAULT '{}', artifacts_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb,
  beat_actor_entry_points JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (world_id, branch_id, turn_seq, take_id, beat_index)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_cast_seat_config (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, actor_id TEXT NOT NULL, state_seq BIGINT NOT NULL,
  seat_tier TEXT NOT NULL CHECK (seat_tier IN ('principal','supporting','extra','parked')), ensemble_group_id TEXT,
  understudy_mode TEXT NOT NULL DEFAULT 'off' CHECK (understudy_mode IN ('off','mind','spirit','free')), cast_line_trusted BOOLEAN NOT NULL DEFAULT FALSE,
  competence_envelope JSONB NOT NULL DEFAULT '{}'::jsonb, player_persona JSONB,
  geological_self JSONB NOT NULL DEFAULT '{}'::jsonb,
  working_slots JSONB NOT NULL DEFAULT '[]'::jsonb, crystallized_at_state_seq BIGINT, speaker_color_oklch TEXT,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  spirit_hard_halt_triggers TEXT[] NOT NULL DEFAULT ARRAY['irreversible_financial','violence','oath_or_contract','secret_disclosure','relational_rupture'],
  lived_elapsed_ms BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (world_id, branch_id, actor_id, state_seq)
);

ALTER TABLE rpe_v5.rpe_cast_seat_config ADD COLUMN IF NOT EXISTS speaker_color_oklch TEXT;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_cast_episode (
  episode_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  actor_id TEXT NOT NULL, state_seq BIGINT NOT NULL, literary_turn_seq BIGINT,
  undated BOOLEAN NOT NULL DEFAULT FALSE, world_clock_ms DOUBLE PRECISION NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('witnessed','overheard','told_by','rumor','dreamed','ingested')),
  rumor_hops INTEGER NOT NULL DEFAULT 0, source_actor_id TEXT, source_episode_id UUID,
  source_receipt_ids UUID[] NOT NULL DEFAULT '{}', summary_md TEXT NOT NULL,
  agenda_lens TEXT NOT NULL DEFAULT '',
  emotional_charge DOUBLE PRECISION NOT NULL CHECK (emotional_charge BETWEEN 0.0 AND 1.0),
  sensory_fidelity TEXT NOT NULL CHECK (sensory_fidelity IN ('vivid','settled','faded','muffled','visual_only')),
  retention TEXT NOT NULL CHECK (retention IN ('ephemeral','standard','scar','oath','secret')),
  entity_refs TEXT[] NOT NULL DEFAULT '{}', place_id TEXT, struck_at_state_seq BIGINT,
  retcon_fence_id TEXT,
  tsv_en TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', summary_md)) STORED,
  retcon_disposition TEXT CHECK (retcon_disposition IN ('aligned','excised','permitted_character_error')), root_claim_id TEXT,
  inferred_by_understudy BOOLEAN NOT NULL DEFAULT FALSE, source_artifact_id TEXT, enacted_by_self BOOLEAN NOT NULL DEFAULT FALSE,
  portrayal_mode TEXT CHECK (portrayal_mode IS NULL OR portrayal_mode IN ('dedicated_agent','ensemble_group','direct_authorial','post_release_agent'))
);
CREATE INDEX IF NOT EXISTS rpe_episode_receipts_gin ON rpe_v5.rpe_cast_episode USING GIN (source_receipt_ids);
CREATE INDEX IF NOT EXISTS rpe_episode_actor_state_idx ON rpe_v5.rpe_cast_episode (branch_id, actor_id, state_seq DESC);
CREATE INDEX IF NOT EXISTS rpe_episode_source_ep_idx ON rpe_v5.rpe_cast_episode (branch_id, source_episode_id) WHERE source_episode_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS rpe_episode_tsv_gin ON rpe_v5.rpe_cast_episode USING GIN (tsv_en);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_cast_belief (
  belief_rev_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('person','collective','place','item','wiki')),
  subject_id TEXT NOT NULL, claim_facet TEXT NOT NULL DEFAULT 'general',
  state_seq BIGINT NOT NULL, literary_turn_seq BIGINT,
  stance TEXT NOT NULL CHECK (stance IN ('certain','suspects','rationalizing','conflicted','doubts','dismisses','deceived')),
  claim_md TEXT NOT NULL,
  confidence_bps INTEGER NOT NULL CHECK (confidence_bps BETWEEN 0 AND 10000),
  epistemic_mode TEXT NOT NULL CHECK (epistemic_mode IN ('firsthand','hearsay','testimony','authored_stance','inferred','dreamed','rationalized')),
  supporting_episode_ids UUID[] NOT NULL DEFAULT '{}',
  derived_from_belief_rev_ids UUID[] NOT NULL DEFAULT '{}', warped_from_belief_rev_id UUID,
  contradicts_refs TEXT[] NOT NULL DEFAULT '{}', retcon_fence_id TEXT, divergence_note TEXT,
  deleted BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS rpe_belief_lookup_idx ON rpe_v5.rpe_cast_belief (branch_id, reality_id, actor_id, subject_kind, subject_id, claim_facet, state_seq DESC);
CREATE INDEX IF NOT EXISTS rpe_belief_episodes_gin ON rpe_v5.rpe_cast_belief USING GIN (supporting_episode_ids);
CREATE INDEX IF NOT EXISTS rpe_belief_derived_gin  ON rpe_v5.rpe_cast_belief USING GIN (derived_from_belief_rev_ids);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_cast_sensory_inbox (
  sensory_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  actor_id TEXT NOT NULL, state_seq BIGINT NOT NULL, literary_turn_seq BIGINT,
  beat_index INTEGER NOT NULL DEFAULT 0, source_receipt_id UUID,
  clarity TEXT NOT NULL CHECK (clarity IN ('clear','muffled','visual_only','indistinct')),
  perceived_text TEXT NOT NULL,
  encoding_state TEXT NOT NULL CHECK (encoding_state IN ('heard_waiting','alerted_mid_scene','consolidated')),
  tripped_stake_telemetry TEXT
);
CREATE INDEX IF NOT EXISTS rpe_sensory_receipt_idx ON rpe_v5.rpe_cast_sensory_inbox
  (world_id,branch_id,reality_id,actor_id,source_receipt_id);
CREATE INDEX IF NOT EXISTS rpe_sensory_inbox_pending_idx ON rpe_v5.rpe_cast_sensory_inbox (branch_id, actor_id, encoding_state);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_cast_private_desk (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, actor_id TEXT NOT NULL,
  doc_path TEXT NOT NULL, state_seq BIGINT NOT NULL, content_md TEXT NOT NULL,
  retcon_fence_id TEXT, deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, actor_id, doc_path, state_seq)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_blueprint_tick_ledger (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  blueprint_id TEXT NOT NULL, schedule_id TEXT NOT NULL, entity_id TEXT NOT NULL,
  period_key TEXT NOT NULL, state_seq BIGINT NOT NULL, receipt_id UUID NOT NULL,
  settled_at_clock_ms DOUBLE PRECISION NOT NULL, deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, reality_id, blueprint_id, schedule_id, entity_id, period_key, state_seq)
);

-- Existing ledgers hold one live revision per period. Preserve it when enabling Undo.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='rpe_v5.rpe_blueprint_tick_ledger'::regclass
    AND attname='deleted' AND NOT attisdropped) THEN
    ALTER TABLE rpe_v5.rpe_blueprint_tick_ledger
      ADD COLUMN deleted BOOLEAN NOT NULL DEFAULT FALSE,
      DROP CONSTRAINT rpe_blueprint_tick_ledger_pkey,
      ADD PRIMARY KEY (world_id, branch_id, reality_id, blueprint_id, schedule_id, entity_id, period_key, state_seq);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_blueprint_archetype (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, blueprint_id TEXT NOT NULL,
  archetype_id TEXT NOT NULL, state_seq BIGINT NOT NULL, label TEXT NOT NULL,
  entity_kind TEXT NOT NULL, default_records JSONB NOT NULL,
  competence_tags TEXT[] NOT NULL DEFAULT '{}', deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, blueprint_id, archetype_id, state_seq)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_wiki_article (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, slug TEXT NOT NULL,
  state_seq BIGINT NOT NULL, collection_id TEXT,
  epistemic_tier TEXT NOT NULL DEFAULT 'objective_truth' CHECK (epistemic_tier IN ('objective_truth','meta_secret','shared_belief','character_perspective')),
  title TEXT NOT NULL, public_title TEXT, public_slug TEXT, entity_id TEXT,
  human_handle TEXT, markdown_template TEXT NOT NULL, retcon_fence JSONB, tier3_scope JSONB,
  native_activation JSONB NOT NULL, legacy_trigger_facet JSONB,
  needs_public_review BOOLEAN NOT NULL DEFAULT FALSE, deleted BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, slug, state_seq)
);
CREATE INDEX IF NOT EXISTS rpe_wiki_entity_idx ON rpe_v5.rpe_wiki_article (world_id, branch_id, entity_id) WHERE entity_id IS NOT NULL AND NOT deleted;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_wiki_activation_state (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, slug TEXT NOT NULL,
  state_seq BIGINT NOT NULL, literary_turn_seq BIGINT NOT NULL, sticky_until_turn_seq BIGINT,
  cooldown_until_turn_seq BIGINT, last_activated_turn_seq BIGINT,
  PRIMARY KEY (world_id, branch_id, slug, state_seq)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_wiki_backlink (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, from_slug TEXT NOT NULL,
  to_slug TEXT NOT NULL, section_anchor TEXT NOT NULL DEFAULT '', state_seq BIGINT NOT NULL,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, from_slug, to_slug, section_anchor, state_seq)
);
CREATE INDEX IF NOT EXISTS rpe_wiki_backlink_to_idx ON rpe_v5.rpe_wiki_backlink (world_id, branch_id, to_slug) WHERE NOT deleted;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_turn_seat_context_trace (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  state_seq BIGINT NOT NULL, literary_turn_seq BIGINT NOT NULL, take_id TEXT NOT NULL,
  beat_index INTEGER NOT NULL, seat_id TEXT NOT NULL, seat_role TEXT NOT NULL,
  zone_hashes JSONB NOT NULL, zone_tokens JSONB NOT NULL,
  cache_hit_ratio DOUBLE PRECISION NOT NULL DEFAULT 0, cache_break_cause TEXT,
  remembered_slugs TEXT[] NOT NULL DEFAULT '{}',
  entered_or_updated_slugs TEXT[] NOT NULL DEFAULT '{}',
  available_opened_slugs TEXT[] NOT NULL DEFAULT '{}',
  available_unopened_slugs TEXT[] NOT NULL DEFAULT '{}',
  withheld_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (world_id, branch_id, literary_turn_seq, take_id, beat_index, seat_id)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_seat_model_override (
  role TEXT PRIMARY KEY, config JSONB NOT NULL, profile_id TEXT, updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_guidance_artifact (
  artifact_id UUID PRIMARY KEY,
  layer TEXT NOT NULL CHECK (layer IN ('global','world','branch')),
  world_id TEXT NOT NULL DEFAULT '', branch_id TEXT NOT NULL DEFAULT '',
  rel_path TEXT NOT NULL, state_seq BIGINT NOT NULL DEFAULT 0,
  mode TEXT NOT NULL DEFAULT 'append' CHECK (mode IN ('replace','append')),
  off_flag BOOLEAN NOT NULL DEFAULT FALSE, content TEXT NOT NULL, base_shipped_sha256 TEXT,
  deleted BOOLEAN NOT NULL DEFAULT FALSE, updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS rpe_guidance_lookup_idx ON rpe_v5.rpe_guidance_artifact (layer, world_id, branch_id, rel_path, state_seq DESC);

CREATE INDEX IF NOT EXISTS rpe_guidance_search_idx ON rpe_v5.rpe_guidance_artifact USING gin ((rel_path||' '||content) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS rpe_guidance_state_idx ON rpe_v5.rpe_guidance_artifact (world_id,branch_id,state_seq);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_imported_reference (
  ref_id TEXT NOT NULL, world_id TEXT NOT NULL REFERENCES rpe_v5.rpe_world(world_id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('preset','loom_item','lumia_item','imported_codex','legacy_regex_pcre','legacy_regex_prompt')),
  title TEXT NOT NULL, category TEXT NOT NULL DEFAULT '', content_md TEXT NOT NULL,
  metadata_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb, created_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, ref_id)
);

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='rpe_v5.rpe_imported_reference'::regclass
    AND conname='rpe_imported_reference_source_kind_check' AND position('legacy_regex_prompt' in pg_get_constraintdef(oid))=0) THEN
    ALTER TABLE rpe_v5.rpe_imported_reference DROP CONSTRAINT rpe_imported_reference_source_kind_check,
      ADD CONSTRAINT rpe_imported_reference_source_kind_check CHECK
        (source_kind IN ('preset','loom_item','lumia_item','imported_codex','legacy_regex_pcre','legacy_regex_prompt'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_display_style_rule (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL DEFAULT '', rule_id TEXT NOT NULL,
  state_seq BIGINT NOT NULL DEFAULT 0, label TEXT NOT NULL, pattern TEXT NOT NULL,
  flags TEXT NOT NULL DEFAULT 'g', replacement_template TEXT NOT NULL,
  placement TEXT[] NOT NULL DEFAULT '{prose}', min_depth INTEGER, max_depth INTEGER,
  trim_strings TEXT[] NOT NULL DEFAULT '{}', enabled BOOLEAN NOT NULL DEFAULT TRUE,
  engine_status TEXT NOT NULL DEFAULT 'active_re2' CHECK (engine_status IN ('active_re2','needs_re2_rewrite','needs_craft_migration','retired_tag_stripper')),
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, rule_id, state_seq)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_branch_staged_adjustment (
  adjustment_id UUID PRIMARY KEY, world_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  state_seq BIGINT NOT NULL, receipt_id UUID NOT NULL, worded_summary TEXT NOT NULL,
  include_in_next_turn BOOLEAN NOT NULL DEFAULT TRUE, consumed_by_turn_seq BIGINT,
  undone BOOLEAN NOT NULL DEFAULT FALSE, created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS rpe_staged_adj_open_idx ON rpe_v5.rpe_branch_staged_adjustment (world_id, branch_id, state_seq) WHERE consumed_by_turn_seq IS NULL AND NOT undone;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_table_turn_staging (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, round_seq BIGINT NOT NULL,
  seat_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('free_form','turn_order','simultaneous_collect')),
  raw_input TEXT NOT NULL DEFAULT '', parsed_channels JSONB NOT NULL DEFAULT '{}'::jsonb,
  ready BOOLEAN NOT NULL DEFAULT FALSE, submitted_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, round_seq, seat_id)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_secret_twin_hash (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, norm_sha256 TEXT NOT NULL,
  state_seq BIGINT NOT NULL DEFAULT 0, known_seat_ids TEXT[] NOT NULL,
  hidden_from_seat_ids TEXT[] NOT NULL, source_ref TEXT NOT NULL,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, norm_sha256, source_ref, state_seq)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_media_asset (
  media_sha256 TEXT PRIMARY KEY, mime_type TEXT NOT NULL, width INTEGER NOT NULL,
  height INTEGER NOT NULL, byte_size BIGINT NOT NULL, thumb_sha256 TEXT,
  storage_rel_path TEXT NOT NULL, created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_media_binding (
  binding_id UUID NOT NULL, world_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  state_seq BIGINT NOT NULL,
  media_sha256 TEXT NOT NULL REFERENCES rpe_v5.rpe_media_asset(media_sha256),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('entity_portrait','entity_expression','place_map','wiki_plate','turn_picture','chat_attachment')),
  target_id TEXT NOT NULL, expression_tag TEXT,
  picture_ledger_state TEXT CHECK (picture_ledger_state IN ('kept','lost')),
  membrane_visibility JSONB NOT NULL, deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, binding_id, state_seq)
);

-- Preserve existing bindings when upgrading the original single-column key.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_constraint k JOIN pg_attribute a ON a.attrelid=k.conrelid
    WHERE k.conrelid='rpe_v5.rpe_media_binding'::regclass AND k.contype='p'
      AND a.attname='binding_id' AND k.conkey=ARRAY[a.attnum]) THEN
    ALTER TABLE rpe_v5.rpe_media_binding
      DROP CONSTRAINT rpe_media_binding_pkey,
      ADD PRIMARY KEY (world_id, branch_id, binding_id, state_seq);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_seat_grant (
  grant_id TEXT PRIMARY KEY, token_sha256 TEXT NOT NULL UNIQUE,
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, seat_id TEXT NOT NULL,
  allowed_posture TEXT NOT NULL DEFAULT 'table_player' CHECK (allowed_posture IN ('table_player','consumer_reader')),
  label TEXT NOT NULL, expires_at BIGINT, revoked_at BIGINT, created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_protected_unknown (
  lock_id TEXT NOT NULL, world_id TEXT NOT NULL, branch_id TEXT NOT NULL DEFAULT '',
  state_seq BIGINT NOT NULL DEFAULT 0, subject TEXT NOT NULL,
  lock_tier TEXT NOT NULL DEFAULT 'hard_mystery_lock' CHECK (lock_tier IN ('cast_improv_lock','hard_mystery_lock')),
  scope_tags TEXT[] NOT NULL DEFAULT '{}',
  forbidden_resolution_claims TEXT[] NOT NULL DEFAULT '{}',
  locked_by TEXT NOT NULL CHECK (locked_by IN ('owner','ingestion','author_ruling')),
  status TEXT NOT NULL DEFAULT 'locked' CHECK (status IN ('locked','released')),
  released_at_state_seq BIGINT, released_at_turn_seq BIGINT, created_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, lock_id, state_seq)
);

ALTER TABLE rpe_v5.rpe_protected_unknown ADD COLUMN IF NOT EXISTS lock_tier TEXT NOT NULL
  DEFAULT 'hard_mystery_lock' CHECK (lock_tier IN ('cast_improv_lock','hard_mystery_lock'));
CREATE INDEX IF NOT EXISTS rpe_unknown_cut_idx ON rpe_v5.rpe_protected_unknown (world_id,lock_id,branch_id,state_seq DESC);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_growth_proposal (
  proposal_id UUID PRIMARY KEY, world_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  actor_id TEXT NOT NULL, state_seq BIGINT NOT NULL, literary_turn_seq BIGINT,
  target_pillar TEXT NOT NULL, proposed_text TEXT NOT NULL, justification TEXT NOT NULL,
  source_receipt_ids UUID[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','edited','struck')),
  resolved_text TEXT, resolved_at BIGINT
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_cast_objection (
  objection_id UUID PRIMARY KEY, world_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  actor_id TEXT NOT NULL, state_seq BIGINT NOT NULL, literary_turn_seq BIGINT NOT NULL,
  beat_index INTEGER NOT NULL DEFAULT 0, reason_text TEXT NOT NULL,
  disposition TEXT NOT NULL DEFAULT 'pending' CHECK (disposition IN ('pending','kept','ask','revise')),
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_engine_friction (
  friction_id UUID PRIMARY KEY, world_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  state_seq BIGINT NOT NULL, literary_turn_seq BIGINT, actor_seat TEXT NOT NULL,
  blueprint_id TEXT, summary TEXT NOT NULL, details_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  seeded_blueprint_draft_id TEXT, created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_pending_external_request (
  request_id UUID PRIMARY KEY, world_id TEXT, branch_id TEXT,
  source_protocol TEXT NOT NULL CHECK (source_protocol IN ('mcp','acp','blueprint_verb')),
  source_label TEXT NOT NULL, action_name TEXT NOT NULL, args_preview JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','expired')),
  created_at BIGINT NOT NULL, resolved_at BIGINT
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_migration_report (
  migration_id TEXT PRIMARY KEY, from_schema_version INTEGER NOT NULL,
  to_schema_version INTEGER NOT NULL, pre_upgrade_backup_id TEXT NOT NULL,
  summary_jsonb JSONB NOT NULL, created_at BIGINT NOT NULL,
  schema_pointer_flipped BOOLEAN NOT NULL DEFAULT FALSE
);
-- The offline migration reporter also runs on installations with no source
-- to migrate. Its reads must work before the first run has created a row.
ALTER TABLE rpe_v5.rpe_migration_report
  ADD COLUMN IF NOT EXISTS schema_pointer_flipped BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS status TEXT,
  ADD COLUMN IF NOT EXISTS started_at BIGINT,
  ADD COLUMN IF NOT EXISTS source_kind TEXT,
  ADD COLUMN IF NOT EXISTS completed_at BIGINT,
  ADD COLUMN IF NOT EXISTS error_message TEXT,
  ADD COLUMN IF NOT EXISTS peak_rss_bytes BIGINT,
  ADD COLUMN IF NOT EXISTS table_digests_jsonb JSONB;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_search_chunk (
  chunk_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  state_seq BIGINT NOT NULL, literary_turn_seq BIGINT,
  world_clock_ms DOUBLE PRECISION NOT NULL,
  layer SMALLINT NOT NULL CHECK (layer BETWEEN 1 AND 4),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('prose','dialogue','interiority','beat','receipt','wiki','blueprint','episode')),
  source_id TEXT NOT NULL, place_id TEXT, speaker_id TEXT,
  entity_ids TEXT[] NOT NULL DEFAULT '{}', blueprint_id TEXT, membrane_acl JSONB NOT NULL,
  title_or_handle TEXT NOT NULL DEFAULT '', body_text TEXT NOT NULL,
  tsv_en TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', title_or_handle || ' ' || body_text)) STORED,
  tsv_simple TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', title_or_handle || ' ' || body_text)) STORED
);
CREATE INDEX IF NOT EXISTS rpe_search_tsv_en_gin ON rpe_v5.rpe_search_chunk USING GIN (tsv_en);
CREATE INDEX IF NOT EXISTS rpe_search_tsv_simple_gin ON rpe_v5.rpe_search_chunk USING GIN (tsv_simple);
CREATE INDEX IF NOT EXISTS rpe_search_trgm_gin ON rpe_v5.rpe_search_chunk USING GIN (title_or_handle gin_trgm_ops);
CREATE INDEX IF NOT EXISTS rpe_search_entities_gin ON rpe_v5.rpe_search_chunk USING GIN (entity_ids);
CREATE INDEX IF NOT EXISTS rpe_search_branch_state_idx ON rpe_v5.rpe_search_chunk (branch_id, reality_id, state_seq);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_blueprint_record_rev (
  rev_id UUID PRIMARY KEY,
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  blueprint_id TEXT NOT NULL, table_id TEXT NOT NULL, record_id TEXT NOT NULL,
  state_seq BIGINT NOT NULL, literary_turn_seq BIGINT,
  deleted BOOLEAN NOT NULL DEFAULT FALSE, owner_entity_id TEXT, target_entity_id TEXT,
  parent_record_id TEXT, place_id TEXT, status_key TEXT, num_a BIGINT, num_b BIGINT,
  text_a TEXT, tags TEXT[] NOT NULL DEFAULT '{}', unique_key TEXT,
  refs_jsonb JSONB NOT NULL DEFAULT '[]'::jsonb, data_jsonb JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_blueprint_head_ptr (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  blueprint_id TEXT NOT NULL, table_id TEXT NOT NULL, record_id TEXT NOT NULL,
  rev_id UUID NOT NULL, state_seq BIGINT NOT NULL, deleted BOOLEAN NOT NULL DEFAULT FALSE,
  owner_entity_id TEXT, target_entity_id TEXT, parent_record_id TEXT, place_id TEXT,
  status_key TEXT, num_a BIGINT, num_b BIGINT, text_a TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}', unique_key TEXT,
  PRIMARY KEY (branch_id, reality_id, blueprint_id, table_id, record_id)
);
CREATE INDEX IF NOT EXISTS rpe_bp_head_sched_idx  ON rpe_v5.rpe_blueprint_head_ptr (branch_id, reality_id, blueprint_id, table_id, status_key, num_b, record_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_bp_head_owner_idx  ON rpe_v5.rpe_blueprint_head_ptr (branch_id, reality_id, blueprint_id, table_id, owner_entity_id, num_a DESC, record_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_bp_head_text_idx   ON rpe_v5.rpe_blueprint_head_ptr (branch_id, reality_id, blueprint_id, table_id, text_a, record_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_bp_head_parent_idx ON rpe_v5.rpe_blueprint_head_ptr (branch_id, reality_id, blueprint_id, table_id, parent_record_id, record_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_bp_head_target_idx ON rpe_v5.rpe_blueprint_head_ptr (branch_id, reality_id, blueprint_id, table_id, target_entity_id, record_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_bp_head_place_idx  ON rpe_v5.rpe_blueprint_head_ptr (branch_id, reality_id, blueprint_id, table_id, place_id, record_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_bp_head_tags_gin   ON rpe_v5.rpe_blueprint_head_ptr USING GIN (tags) WHERE NOT deleted;
CREATE UNIQUE INDEX IF NOT EXISTS rpe_bp_head_unique_key_idx
  ON rpe_v5.rpe_blueprint_head_ptr (branch_id, reality_id, blueprint_id, table_id, unique_key)
  WHERE unique_key IS NOT NULL AND NOT deleted;

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_blueprint_ref_edge (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL,
  from_bp TEXT NOT NULL, from_table TEXT NOT NULL, from_id TEXT NOT NULL,
  field_name TEXT NOT NULL, to_ns TEXT NOT NULL, to_id TEXT NOT NULL,
  on_delete TEXT NOT NULL CHECK (on_delete IN ('restrict','cascade','set_null')),
  rev_id UUID NOT NULL, state_seq BIGINT NOT NULL, deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (branch_id, reality_id, from_bp, from_table, from_id, field_name)
);
CREATE INDEX IF NOT EXISTS rpe_bp_ref_target_idx ON rpe_v5.rpe_blueprint_ref_edge (branch_id, reality_id, to_ns, to_id) WHERE NOT deleted;
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_auth_session (
  session_id TEXT PRIMARY KEY, token_sha256 TEXT NOT NULL UNIQUE, csrf_sha256 TEXT NOT NULL,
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

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_mcp_grant (
  grant_id UUID PRIMARY KEY, token_sha256 TEXT NOT NULL UNIQUE,
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, seat_role TEXT NOT NULL, seat_id TEXT,
  write_policy TEXT NOT NULL, label TEXT NOT NULL, created_at BIGINT NOT NULL,
  revoked_at BIGINT,
  FOREIGN KEY (world_id, branch_id) REFERENCES rpe_v5.rpe_branch(world_id, branch_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_blueprint_mount (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, blueprint_id TEXT NOT NULL,
  state_seq BIGINT NOT NULL, literary_turn_seq BIGINT, deleted BOOLEAN NOT NULL DEFAULT FALSE,
  semver TEXT NOT NULL,
  granularity TEXT NOT NULL CHECK (granularity IN ('off','narrative','detailed','simulation')),
  rule_binding_policy TEXT NOT NULL DEFAULT 'log_and_reconcile' CHECK (rule_binding_policy IN ('log_and_reconcile','hard_stop_before_release')),
  verb_approval_policies JSONB NOT NULL DEFAULT '{}'::jsonb,
  paused_hooks TEXT[] NOT NULL DEFAULT '{}', enabled BOOLEAN NOT NULL DEFAULT TRUE,
  bundle_jsonb JSONB, updated_at BIGINT NOT NULL,
  PRIMARY KEY (world_id, branch_id, blueprint_id, state_seq)
);

CREATE TABLE IF NOT EXISTS rpe_v5.rpe_wiki_collection (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, collection_id TEXT NOT NULL,
  title TEXT NOT NULL, enabled BOOLEAN NOT NULL, activation_rule JSONB NOT NULL, updated_at BIGINT NOT NULL,
  state_seq BIGINT NOT NULL DEFAULT 0, deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, collection_id, state_seq)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_wiki_template (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, template_id TEXT NOT NULL,
  title TEXT NOT NULL, articles JSONB NOT NULL, updated_at BIGINT NOT NULL,
  state_seq BIGINT NOT NULL DEFAULT 0, deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, template_id, state_seq)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_branch_module (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, module_id TEXT NOT NULL,
  label TEXT NOT NULL, enabled BOOLEAN NOT NULL, collection_id TEXT NOT NULL,
  tone_overlay JSONB NOT NULL, blueprint_activation JSONB, sovereignty_preset JSONB, updated_at BIGINT NOT NULL,
  state_seq BIGINT NOT NULL DEFAULT 0, deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, module_id, state_seq)
);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_canon_proposal (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, proposal_id UUID NOT NULL, state_seq BIGINT NOT NULL, literary_turn_seq BIGINT,
  expected_canon_rev BIGINT NOT NULL, before_slice JSONB NOT NULL, after_slice JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_at BIGINT NOT NULL, resolved_at BIGINT,
  PRIMARY KEY (world_id, branch_id, proposal_id)
);
CREATE INDEX IF NOT EXISTS rpe_proposal_queue_idx ON rpe_v5.rpe_canon_proposal (world_id, branch_id, status, created_at, proposal_id);
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_story_horizon (
  world_id TEXT NOT NULL, branch_id TEXT NOT NULL, reality_id TEXT NOT NULL, horizon_id TEXT NOT NULL,
  state_seq BIGINT NOT NULL, literary_turn_seq BIGINT, kind TEXT NOT NULL CHECK (kind IN ('arc','thread','horizon','quest','mystery','motif','seed')),
  title TEXT NOT NULL, payload_jsonb JSONB NOT NULL, due_clock_ms DOUBLE PRECISION,
  discovered_by_seat_ids TEXT[] NOT NULL DEFAULT '{}', deleted BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, branch_id, reality_id, horizon_id, state_seq)
);
CREATE INDEX IF NOT EXISTS rpe_horizon_kind_idx ON rpe_v5.rpe_story_horizon (world_id, branch_id, reality_id, kind, due_clock_ms);

CREATE INDEX IF NOT EXISTS rpe_receipt_branch_reality_state_idx ON rpe_v5.rpe_kernel_receipt
  (world_id, branch_id, reality_id, state_seq DESC, created_at DESC) WHERE superseded_by_receipt_id IS NULL;
CREATE INDEX IF NOT EXISTS rpe_receipt_branch_op_idx ON rpe_v5.rpe_kernel_receipt (world_id, branch_id, op_kind);
CREATE INDEX IF NOT EXISTS rpe_head_parent_idx ON rpe_v5.rpe_kernel_head_ptr (branch_id,reality_id,parent_entity_id,entity_id) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_head_name_gin ON rpe_v5.rpe_kernel_head_ptr USING GIN (canonical_name gin_trgm_ops) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_head_handle_gin ON rpe_v5.rpe_kernel_head_ptr USING GIN (human_handle gin_trgm_ops) WHERE NOT deleted;
CREATE INDEX IF NOT EXISTS rpe_portal_from_idx ON rpe_v5.rpe_portal (world_id, branch_id, from_reality_id, from_place_id, state_seq DESC);
CREATE INDEX IF NOT EXISTS rpe_portal_to_idx ON rpe_v5.rpe_portal (world_id, branch_id, to_reality_id, to_place_id, state_seq DESC);
CREATE INDEX IF NOT EXISTS rpe_take_world_turn_idx ON rpe_v5.rpe_chronicle_take (world_id, turn_seq);
-- CORE §17.2. Bound the last state seek and the distinct steward suffix by branch.
CREATE INDEX IF NOT EXISTS rpe_turn_commit_cut_idx ON rpe_v5.rpe_chronicle_turn (world_id,branch_id,committed_state_seq DESC,turn_seq);
CREATE INDEX IF NOT EXISTS rpe_take_post_cut_idx ON rpe_v5.rpe_chronicle_take (world_id,branch_id,post_turn_state_seq DESC,turn_seq);
CREATE INDEX IF NOT EXISTS rpe_take_settled_cut_idx ON rpe_v5.rpe_chronicle_take (world_id,branch_id,((provenance->>'settledStateSeq')::bigint) DESC,turn_seq);
CREATE INDEX IF NOT EXISTS rpe_receipt_turn_cut_idx ON rpe_v5.rpe_kernel_receipt (world_id,branch_id,state_seq DESC,literary_turn_seq) WHERE literary_turn_seq IS NOT NULL;
CREATE INDEX IF NOT EXISTS rpe_beat_world_turn_idx ON rpe_v5.rpe_chronicle_beat (world_id, turn_seq);
CREATE INDEX IF NOT EXISTS rpe_snapshot_cut_idx ON rpe_v5.rpe_branch_snapshot (world_id,branch_id,at_state_seq DESC,created_at DESC);
CREATE INDEX IF NOT EXISTS rpe_media_turn_picture_idx ON rpe_v5.rpe_media_binding (target_id, world_id, branch_id, binding_id) WHERE target_kind='turn_picture';
CREATE INDEX IF NOT EXISTS rpe_wiki_public_slug_idx ON rpe_v5.rpe_wiki_article (world_id,branch_id,public_slug) WHERE public_slug IS NOT NULL;
CREATE INDEX IF NOT EXISTS rpe_wiki_handle_idx ON rpe_v5.rpe_wiki_article (world_id, branch_id, human_handle);
CREATE INDEX IF NOT EXISTS rpe_world_list_idx ON rpe_v5.rpe_world (archived, updated_at DESC, world_id);
CREATE INDEX IF NOT EXISTS rpe_bp_rev_cut_idx ON rpe_v5.rpe_blueprint_record_rev
  (branch_id,reality_id,blueprint_id,table_id,record_id,state_seq DESC);
CREATE INDEX IF NOT EXISTS rpe_bp_head_state_idx ON rpe_v5.rpe_blueprint_head_ptr (world_id,branch_id,state_seq);
CREATE INDEX IF NOT EXISTS rpe_bp_edge_state_idx ON rpe_v5.rpe_blueprint_ref_edge (world_id,branch_id,state_seq);
CREATE INDEX IF NOT EXISTS rpe_bp_rev_state_idx ON rpe_v5.rpe_blueprint_record_rev (world_id,branch_id,state_seq);
CREATE INDEX IF NOT EXISTS rpe_custody_item_idx ON rpe_v5.rpe_cast_belief
  (branch_id,reality_id,subject_id,actor_id,state_seq DESC) WHERE subject_kind='item' AND claim_facet='custody';
-- CORE §10, API §9. A job owns its staging rows. Branch deletion cascades even
-- when the corpus or a half-completed excavation was never committed.
CREATE TABLE IF NOT EXISTS rpe_v5.rpe_ingestion_job (
  job_id TEXT PRIMARY KEY, world_id TEXT NOT NULL, branch_id TEXT NOT NULL,
  reality_id TEXT NOT NULL, base_seq BIGINT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('preflight','running','staging','extracting','committing','paused','cancelled','review','committed')),
  stage INTEGER NOT NULL CHECK(stage BETWEEN 1 AND 5),
  preflight JSONB NOT NULL, spend_cap_usd NUMERIC, spent_usd NUMERIC NOT NULL DEFAULT 0,
  checkpoint INTEGER NOT NULL DEFAULT 0, actor_cursor TEXT NOT NULL DEFAULT '',
  generation INTEGER NOT NULL DEFAULT 0, pause_reason TEXT, scorecard JSONB,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
  FOREIGN KEY (world_id,branch_id) REFERENCES rpe_v5.rpe_branch ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS rpe_ingestion_active_idx ON rpe_v5.rpe_ingestion_job (world_id,branch_id)
  WHERE status IN ('running','staging','extracting','committing');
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

export async function ensureRpeV5Schema(sql: Sql | TransactionSql, options: { allowPendingV50Drop?: boolean; onSupportingMigration?: (count: number) => void } = {}): Promise<PgVectorProbeResult> {
  return locked(sql, async tx => {
    // v50 is rebuilt from the verified spool. A live v51 installation
    // migrates its persisted roles in the very same transaction as its DDL.
    const [old]=await tx`select to_regclass('rpe_v5.rpe_chronicle_turn') is not null
      and to_regclass('rpe_v5.rpe_system_setting') is not null
      and to_regclass('rpe_v5.rpe_system_profile') is null
      and to_regclass('rpe_v5.rpe_promise_ledger') is null as v51 limit 1`;
    for (const migration of [ddl,v52Ddl,v53Ddl,v54Ddl]) await tx.unsafe(migration).simple();
    for (const table of ["wiki_article","entity_rev","cast_seat_config","cast_belief","cast_private_desk","cast_episode",
      "workspace_artifact","diegetic_artifact","relation_rev","growth_proposal","blueprint_mount","branch_staged_adjustment"])
      await tx`CREATE INDEX IF NOT EXISTS ${tx("rpe_"+table+"_state_idx")} ON ${tx.identifier("rpe_v5","rpe_"+table)} (world_id,branch_id,state_seq)`;
    if (options.onSupportingMigration) {
      const [r] = await tx`select current_setting('rpe.migrated_supporting_seats') as migrated limit 1`;
      options.onSupportingMigration(Number(r.migrated));
    }
    if (old.v51) await upgradeCampaignRoles(tx);
    await verifyTableLifecycleRegistry(tx,options);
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
