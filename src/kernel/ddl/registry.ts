// CORE §§2.3, 6.4, 8.1, 10.2, 13.2. One inventory for branch lifecycle and portable exports.
// Credentials, private minds, working sessions and import staging only travel in full backups.
import type { Sql, TransactionSql } from "postgres";

export const RPE_SCHEMA_VERSION = 54;
export const SUPERSEDED_V50_TABLES = [
  "rpe_blueprint_component",
  "rpe_cast_tier1_slot",
  "rpe_cast_tier2_memory",
  "rpe_cast_tier3_self",
  "rpe_system_prompt_config",
  "rpe_system_file_pin",
  "rpe_system_agent_config",
  "rpe_system_file",
  "rpe_system_profile",
] as const;

export interface TableLifecycle {
  readonly tableName: string;
  readonly scope: "global" | "world" | "branch_cow" | "branch_head_ptr" | "branch_ephemeral";
  readonly hasWorldId: boolean;
  readonly pkCols: readonly string[];
  readonly stateSeqCol?: string;
  readonly turnSeqCol?: string;
  readonly hnswVectorCleanup?: boolean;
  readonly worldExportIncluded: boolean;
  readonly external?: boolean; // Installed by API system or connection setup.
}

function table(tableName: string, scope: TableLifecycle["scope"], hasWorldId: boolean, keys: string,
  worldExportIncluded: boolean, options?: Pick<TableLifecycle, "stateSeqCol" | "turnSeqCol" | "hnswVectorCleanup" | "external">): TableLifecycle {
  return { tableName, scope, hasWorldId, pkCols: keys.split(","), worldExportIncluded, ...options };
}

export const RPE_TABLE_LIFECYCLE_REGISTRY: readonly TableLifecycle[] = [
  table("rpe_world", "world", true, "world_id", true),
  table("rpe_world_opening", "world", true, "world_id,opening_id", true),
  table("rpe_branch", "world", true, "world_id,branch_id", true, { stateSeqCol: "head_seq", turnSeqCol: "head_turn_seq" }),
  table("rpe_reality", "branch_head_ptr", true, "world_id,branch_id,reality_id", true),
  table("rpe_branch_snapshot", "branch_ephemeral", true, "snapshot_id", true, { stateSeqCol: "at_state_seq", turnSeqCol: "at_turn_seq" }),
  table("rpe_kernel_receipt", "branch_cow", true, "receipt_id", false, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_entity_rev", "branch_cow", true, "world_id,branch_id,reality_id,entity_id,state_seq", true, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_relation_rev", "branch_cow", true, "world_id,branch_id,reality_id,relation_id,state_seq", true, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_kernel_head_ptr", "branch_head_ptr", true, "branch_id,reality_id,entity_id", true, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_place_floor_plan", "branch_cow", true, "world_id,branch_id,reality_id,place_id,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_portal", "branch_cow", true, "world_id,branch_id,portal_id,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_chronicle_turn", "branch_cow", true, "world_id,branch_id,turn_seq", true, { turnSeqCol: "turn_seq" }),
  table("rpe_chronicle_take", "branch_cow", true, "world_id,branch_id,turn_seq,take_id", true, { turnSeqCol: "turn_seq" }),
  table("rpe_chronicle_beat", "branch_cow", true, "world_id,branch_id,turn_seq,take_id,beat_index", true, { turnSeqCol: "turn_seq" }),
  table("rpe_caseboard_pin_shortcut", "branch_cow", true, "world_id,branch_id,pin_id,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_diegetic_artifact", "branch_cow", true, "world_id,branch_id,reality_id,artifact_id,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_diegetic_artifact_head_ptr", "branch_head_ptr", true, "world_id,branch_id,reality_id,artifact_id", false, { stateSeqCol: "head_state_seq" }),
  table("rpe_promise_ledger", "branch_cow", true, "world_id,branch_id,promise_id,state_seq", false, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_workspace_artifact", "branch_cow", true, "world_id,branch_id,scope_kind,rel_path,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_window_cold_chunk", "world", true, "world_id,content_sha256,chunk_index", false),
  table("rpe_structural_claim_lease", "branch_ephemeral", true, "world_id,branch_id,claim_key", false),
  table("rpe_command_idempotency", "branch_ephemeral", true, "world_id,branch_id,op_id", false),
  table("rpe_cast_seat_config", "branch_cow", true, "world_id,branch_id,actor_id,state_seq", false, { stateSeqCol: "state_seq" }),
  table("rpe_cast_episode", "branch_cow", true, "episode_id", false, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_cast_belief", "branch_cow", true, "belief_rev_id", false, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_cast_sensory_inbox", "branch_cow", true, "sensory_id", false, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_cast_private_desk", "branch_cow", true, "world_id,branch_id,actor_id,doc_path,state_seq", false, { stateSeqCol: "state_seq" }),
  table("rpe_blueprint_tick_ledger", "branch_cow", true, "world_id,branch_id,reality_id,blueprint_id,schedule_id,entity_id,period_key,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_blueprint_archetype", "branch_cow", true, "world_id,branch_id,blueprint_id,archetype_id,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_wiki_article", "branch_cow", true, "world_id,branch_id,slug,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_wiki_activation_state", "branch_cow", true, "world_id,branch_id,slug,state_seq", false, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_wiki_backlink", "branch_cow", true, "world_id,branch_id,from_slug,to_slug,section_anchor,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_turn_seat_context_trace", "branch_cow", true, "world_id,branch_id,literary_turn_seq,take_id,beat_index,seat_id", false, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_guidance_artifact", "branch_cow", true, "artifact_id", true, { stateSeqCol: "state_seq" }),
  table("rpe_imported_reference", "world", true, "world_id,ref_id", true),
  table("rpe_display_style_rule", "branch_cow", true, "world_id,branch_id,rule_id,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_branch_staged_adjustment", "branch_cow", true, "adjustment_id", false, { stateSeqCol: "state_seq" }),
  table("rpe_table_turn_staging", "branch_ephemeral", true, "world_id,branch_id,round_seq,seat_id", false, { turnSeqCol: "round_seq" }),
  table("rpe_secret_twin_hash", "branch_cow", true, "world_id,branch_id,norm_sha256,source_ref,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_media_asset", "global", false, "media_sha256", true),
  table("rpe_media_binding", "branch_cow", true, "world_id,branch_id,binding_id,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_seat_grant", "branch_ephemeral", true, "grant_id", false),
  table("rpe_protected_unknown", "branch_cow", true, "world_id,branch_id,lock_id,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_growth_proposal", "branch_cow", true, "proposal_id", false, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_cast_objection", "branch_cow", true, "objection_id", false, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_engine_friction", "branch_cow", true, "friction_id", false, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_pending_external_request", "branch_ephemeral", true, "request_id", false),
  table("rpe_migration_report", "global", false, "migration_id", false),
  table("rpe_search_chunk", "branch_cow", true, "chunk_id", true, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq", hnswVectorCleanup: true }),
  table("rpe_blueprint_record_rev", "branch_cow", true, "rev_id", true, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_blueprint_head_ptr", "branch_head_ptr", true, "branch_id,reality_id,blueprint_id,table_id,record_id", true, { stateSeqCol: "state_seq" }),
  table("rpe_blueprint_ref_edge", "branch_head_ptr", true, "branch_id,reality_id,from_bp,from_table,from_id,field_name", true, { stateSeqCol: "state_seq" }),
  table("rpe_auth_session", "branch_ephemeral", true, "session_id", false),
  table("rpe_mcp_grant", "branch_ephemeral", true, "grant_id", false),
  table("rpe_blueprint_mount", "branch_cow", true, "world_id,branch_id,blueprint_id,state_seq", true, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_wiki_collection", "branch_cow", true, "world_id,branch_id,collection_id,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_wiki_template", "branch_cow", true, "world_id,branch_id,template_id,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_branch_module", "branch_cow", true, "world_id,branch_id,module_id,state_seq", true, { stateSeqCol: "state_seq" }),
  table("rpe_canon_proposal", "branch_cow", true, "world_id,branch_id,proposal_id", false, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_story_horizon", "branch_cow", true, "world_id,branch_id,reality_id,horizon_id,state_seq", true, { stateSeqCol: "state_seq", turnSeqCol: "literary_turn_seq" }),
  table("rpe_ingestion_job", "branch_ephemeral", true, "job_id", false, { stateSeqCol: "base_seq" }),
  table("rpe_ingestion_charge", "global", false, "job_id,request_id", false),
  table("rpe_ingestion_upload", "world", true, "world_id,upload_id,part", false),
  table("rpe_ingestion_source", "global", false, "job_id,ordinal", false),
  table("rpe_ingestion_candidate", "global", false, "job_id,candidate_id", false),
  table("rpe_ingestion_tray", "global", false, "job_id,category", false),
  table("rpe_ingestion_domain_pref", "world", true, "world_id,category", false),
  table("rpe_ingestion_actor", "global", false, "job_id,actor_id", false),
  table("rpe_ingestion_edge", "global", false, "job_id,scene_id,actor_id,mode,source_actor_id", false),
  table("rpe_epoch_run", "branch_ephemeral", true, "run_id", false, { stateSeqCol: "head_seq" }),
  table("rpe_seat_model_override", "global", false, "role", false),
  table("rpe_system_setting", "branch_ephemeral", true, "scope,world_id,branch_id,key", false, { external: true }),
  table("rpe_system_job", "branch_ephemeral", true, "job_id", false, { external: true }),
  table("rpe_system_rule", "branch_ephemeral", true, "rule_id", false, { external: true }),
  table("rpe_system_firing_log", "branch_ephemeral", true, "firing_id", false, { external: true, turnSeqCol: "turn_seq" }),
  table("rpe_system_assistant_thread", "branch_ephemeral", true, "thread_id", false, { external: true }),
  table("rpe_system_consent", "global", false, "kind,fingerprint", false, { external: true }),
  table("rpe_system_audio", "global", false, "request_hash", false, { external: true }),
  table("rpe_connection", "global", false, "id", false, { external: true }),
  table("rpe_connection_refusal", "global", false, "request_id", false, { external: true }),
  table("rpe_connection_probe", "global", false, "connection_id,harness_version,model_id", false, { external: true }),
  table("rpe_connection_mcp", "global", false, "name", false, { external: true }),
];

export const RPE_V5_CORE_TABLES = RPE_TABLE_LIFECYCLE_REGISTRY.filter(t => !t.external).map(t => t.tableName);

export async function dropSupersededV50Tables(tx: TransactionSql) {
  for (const name of SUPERSEDED_V50_TABLES) {
    await tx`DROP TABLE IF EXISTS ${tx.identifier("rpe_v5", name)} CASCADE`;
  }
}

export async function verifyTableLifecycleRegistry(sql: Sql | TransactionSql, options: { allowPendingV50Drop?: boolean } = {}) {
  const registered = new Set(RPE_TABLE_LIFECYCLE_REGISTRY.map(t => t.tableName));
  if (options.allowPendingV50Drop === true) for (const name of SUPERSEDED_V50_TABLES) registered.add(name);
  const live = new Set<string>(), vectors: string[] = [], missing: string[] = [];
  let cursor: string | null = null;
  for (;;) {
    const rows: { tablename: string }[] = await sql`SELECT c.relname AS tablename FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname = 'rpe_v5' AND c.relkind IN ('r','p')
        ${cursor == null ? sql`` : sql`AND c.relname > ${cursor}::name`}
      ORDER BY c.relname LIMIT 200`;
    for (const { tablename } of rows) {
      if (/^rpe_search_vec_[a-z0-9_-]+$/.test(tablename)) vectors.push(tablename);
      else if (!registered.has(tablename)) missing.push("rpe_v5." + tablename);
      live.add(tablename);
      cursor = tablename;
    }
    if (rows.length < 200) break;
  }
  if (missing.length) throw new Error("Unregistered tables in RPE_TABLE_LIFECYCLE_REGISTRY for schema v" + RPE_SCHEMA_VERSION + ": " + missing.join(", "));
  return { live, vectors };
}

export async function branchTables(tx: TransactionSql) {
  const { live, vectors } = await verifyTableLifecycleRegistry(tx);
  const tables = RPE_TABLE_LIFECYCLE_REGISTRY.filter(t => t.scope.startsWith("branch_") && (!t.external || live.has(t.tableName)));
  return { tables, vectors };
}

// Run before the branch key changes. ON DELETE CASCADE alone cannot clean archived chunks.
export async function pruneSearchVectors(tx: TransactionSql, vectors: readonly string[], world: string, branch: string, after?: number) {
  for (const name of vectors) {
    await tx`DELETE FROM ${tx.identifier("rpe_v5", name)} v USING rpe_v5.rpe_search_chunk c
      WHERE c.world_id=${world} AND c.branch_id=${branch} AND v.chunk_id=c.chunk_id
        ${after == null ? tx`` : tx`AND c.state_seq>${after}`}`;
  }
}
