// Native PostgreSQL DDL for RPE core areas (`app`, `store`), immutable JSON helpers,
// import receipts and checkpoints, and contentless `TSVECTOR` + `GIN` FTS tables (plan 4.1.1.3 W2, D173).
export const PG_MIGRATION_TABLE_DDL = `CREATE TABLE IF NOT EXISTS rpe_pg_migration_table (
  source_path TEXT NOT NULL,
  source_sha256 TEXT NOT NULL,
  table_name TEXT NOT NULL,
  row_count BIGINT NOT NULL,
  imported_at BIGINT NOT NULL,
  PRIMARY KEY (source_path, source_sha256, table_name)
)`;

export const PG_DDL_CORE: readonly string[] = [
  `CREATE OR REPLACE FUNCTION public.rpe_try_jsonb(raw TEXT) RETURNS JSONB
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
BEGIN
  RETURN raw::jsonb;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpe_json_text(raw TEXT, key TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT public.rpe_try_jsonb(raw) ->> key;
$$;

CREATE OR REPLACE FUNCTION public.rpe_json_type(raw TEXT, key TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(public.rpe_try_jsonb(raw) -> key);
$$;

CREATE OR REPLACE FUNCTION public.rpe_change_undoes(cite TEXT) RETURNS BIGINT
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  j JSONB;
  v JSONB;
  n NUMERIC;
BEGIN
  j := public.rpe_try_jsonb(cite);
  IF j IS NULL OR NOT (j ? 'undoes') THEN RETURN NULL; END IF;
  v := j -> 'undoes';
  IF jsonb_typeof(v) = 'number' THEN
    n := (v #>> '{}')::numeric;
    IF trunc(n) = n AND n >= -9007199254740991 AND n <= 9007199254740991 THEN
      RETURN n::bigint;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpe_change_invalid_undo(cite TEXT) RETURNS BIGINT
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  j JSONB;
  v JSONB;
  t TEXT;
  n NUMERIC;
BEGIN
  j := public.rpe_try_jsonb(cite);
  IF j IS NULL OR NOT (j ? 'undoes') THEN RETURN NULL; END IF;
  v := j -> 'undoes';
  t := jsonb_typeof(v);
  IF t = 'null' THEN RETURN NULL; END IF;
  IF t = 'number' THEN
    n := (v #>> '{}')::numeric;
    IF trunc(n) = n THEN RETURN NULL; END IF;
    RETURN trunc(n)::bigint;
  END IF;
  IF t = 'string' THEN
    BEGIN
      RETURN trunc((v #>> '{}')::numeric)::bigint;
    EXCEPTION WHEN OTHERS THEN
      RETURN 0;
    END;
  END IF;
  RETURN 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.rpe_change_broken_unit(val TEXT, cite TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  jv JSONB;
  jc JSONB;
  tap_val JSONB;
  grp_val JSONB;
BEGIN
  jv := public.rpe_try_jsonb(val);
  IF jv IS NULL THEN RETURN TRUE; END IF;
  IF cite IS NOT NULL THEN
    jc := public.rpe_try_jsonb(cite);
    IF jc IS NULL THEN RETURN TRUE; END IF;
    IF jc ? 'tap' THEN
      tap_val := jc -> 'tap';
      IF jsonb_typeof(tap_val) <> 'null' THEN
        IF jsonb_typeof(tap_val) <> 'string' OR (tap_val #>> '{}') = '' THEN
          RETURN TRUE;
        END IF;
      END IF;
    END IF;
  END IF;
  IF jv ? 'group' THEN
    grp_val := jv -> 'group';
    IF jsonb_typeof(grp_val) <> 'null' THEN
      IF jsonb_typeof(grp_val) <> 'string' OR (grp_val #>> '{}') = '' THEN
        RETURN TRUE;
      END IF;
    END IF;
  END IF;
  RETURN FALSE;
END;
$$;`,
  `CREATE TABLE IF NOT EXISTS meta (
  "user" TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY ("user", key)
)`,
  `CREATE TABLE IF NOT EXISTS migration (
  "user" TEXT NOT NULL,
  area TEXT NOT NULL,
  version BIGINT NOT NULL,
  name TEXT,
  build TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY ("user", area, version)
)`,
  `CREATE TABLE IF NOT EXISTS page_token (
  hash TEXT PRIMARY KEY,
  "user" TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('page', 'web', 'extension')),
  made_by TEXT NOT NULL,
  made BIGINT NOT NULL,
  expires BIGINT
)`,
  `CREATE TABLE IF NOT EXISTS provider_key (
  "user" TEXT NOT NULL,
  hash TEXT PRIMARY KEY,
  last4 TEXT NOT NULL,
  made BIGINT NOT NULL,
  taken BIGINT NOT NULL DEFAULT 0 CHECK (taken IN (0, 1)),
  models TEXT
)`,
  `CREATE TABLE IF NOT EXISTS switch (
  "user" TEXT NOT NULL,
  name TEXT NOT NULL,
  digest TEXT NOT NULL,
  kind TEXT NOT NULL,
  what TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('waiting', 'on', 'off')),
  listed BIGINT NOT NULL,
  changed BIGINT,
  PRIMARY KEY ("user", name, digest)
)`,
  `CREATE INDEX IF NOT EXISTS page_token_expires ON page_token (expires)`,
  `CREATE INDEX IF NOT EXISTS page_token_user_kind ON page_token ("user", kind)`,
  `CREATE INDEX IF NOT EXISTS provider_key_user ON provider_key ("user")`,
  `CREATE TABLE IF NOT EXISTS change (
  id BIGSERIAL PRIMARY KEY,
  "user" TEXT NOT NULL,
  turn TEXT NOT NULL,
  ord BIGINT NOT NULL,
  lane TEXT NOT NULL,
  op TEXT NOT NULL,
  value TEXT NOT NULL,
  by TEXT,
  standing TEXT,
  precision TEXT,
  source TEXT,
  cite TEXT,
  job TEXT,
  applied BIGINT NOT NULL,
  reports TEXT,
  created BIGINT NOT NULL,
  handle TEXT,
  chat TEXT,
  told TEXT,
  placed TEXT,
  moment BIGINT,
  reality TEXT
)`,
  `CREATE TABLE IF NOT EXISTS chat (
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  world TEXT,
  revision TEXT,
  source_chat TEXT,
  source_message TEXT,
  head TEXT,
  path TEXT NOT NULL DEFAULT '[]',
  created BIGINT NOT NULL,
  deleted BIGINT,
  heard TEXT NOT NULL DEFAULT '{}',
  heard_count BIGINT NOT NULL DEFAULT 0,
  compared BIGINT,
  seed TEXT,
  started BIGINT,
  was_on BIGINT,
  engine TEXT,
  kept TEXT,
  PRIMARY KEY ("user", id)
)`,
  `CREATE TABLE IF NOT EXISTS fold_mark (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  mark TEXT NOT NULL,
  PRIMARY KEY ("user", chat)
)`,
  `CREATE TABLE IF NOT EXISTS job (
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  started BIGINT,
  chat TEXT,
  turn TEXT,
  state TEXT,
  value TEXT,
  ended BIGINT,
  PRIMARY KEY ("user", id)
)`,
  `CREATE TABLE IF NOT EXISTS message_link (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  message TEXT NOT NULL,
  source_chat TEXT NOT NULL,
  source_message TEXT NOT NULL,
  PRIMARY KEY ("user", chat, message)
)`,
  `CREATE TABLE IF NOT EXISTS path_node (
  "user" TEXT NOT NULL,
  key TEXT NOT NULL,
  prev TEXT,
  turn TEXT NOT NULL,
  depth BIGINT NOT NULL,
  PRIMARY KEY ("user", key)
)`,
  `CREATE TABLE IF NOT EXISTS reply_reason (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  message TEXT NOT NULL,
  why TEXT NOT NULL,
  PRIMARY KEY ("user", chat, message)
)`,
  `CREATE TABLE IF NOT EXISTS session (
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  chat TEXT NOT NULL,
  scene TEXT NOT NULL,
  opened_by TEXT NOT NULL,
  closed_by TEXT,
  PRIMARY KEY ("user", id)
)`,
  `CREATE TABLE IF NOT EXISTS snapshot (
  "user" TEXT NOT NULL,
  node TEXT NOT NULL,
  kind TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  upto BIGINT NOT NULL,
  state TEXT NOT NULL,
  created BIGINT NOT NULL,
  PRIMARY KEY ("user", node, kind)
)`,
  `CREATE TABLE IF NOT EXISTS snapshot_part (
  "user" TEXT NOT NULL,
  hash TEXT NOT NULL,
  body TEXT NOT NULL,
  refs BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY ("user", hash)
)`,
  `CREATE TABLE IF NOT EXISTS store_proj_cast (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  node TEXT NOT NULL,
  reality TEXT NOT NULL,
  character_id TEXT NOT NULL,
  name TEXT NOT NULL,
  person_id TEXT,
  standing TEXT,
  location TEXT,
  doc_json TEXT NOT NULL,
  PRIMARY KEY ("user", chat, node, reality, character_id)
)`,
  `CREATE TABLE IF NOT EXISTS store_proj_due (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  node TEXT NOT NULL,
  reality TEXT NOT NULL,
  due_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  at_time DOUBLE PRECISION NOT NULL,
  label TEXT,
  entity_id TEXT,
  phase TEXT NOT NULL,
  doc_json TEXT NOT NULL,
  PRIMARY KEY ("user", chat, node, reality, due_id)
)`,
  `CREATE TABLE IF NOT EXISTS store_proj_entity (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  node TEXT NOT NULL,
  reality TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  holder TEXT,
  place TEXT,
  standing TEXT,
  summary TEXT,
  search_text TEXT NOT NULL,
  category TEXT NOT NULL,
  name_rank BIGINT NOT NULL,
  ord BIGINT NOT NULL,
  level TEXT,
  provenance TEXT,
  doc_json TEXT NOT NULL,
  PRIMARY KEY ("user", chat, node, reality, id)
)`,
  `CREATE TABLE IF NOT EXISTS store_proj_mark (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  node TEXT NOT NULL,
  reality TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  fold_mark BIGINT NOT NULL,
  source_mark TEXT NOT NULL,
  scene BIGINT NOT NULL,
  clock DOUBLE PRECISION NOT NULL,
  revision TEXT NOT NULL,
  context TEXT NOT NULL,
  tree TEXT NOT NULL,
  missed TEXT NOT NULL,
  span TEXT,
  story_meta TEXT,
  native_turn TEXT,
  other_refs TEXT NOT NULL,
  entity_count BIGINT NOT NULL DEFAULT 0,
  relation_count BIGINT NOT NULL DEFAULT 0,
  cast_count BIGINT NOT NULL DEFAULT 0,
  story_count BIGINT NOT NULL DEFAULT 0,
  due_count BIGINT NOT NULL DEFAULT 0,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY ("user", chat, node, reality)
)`,
  `CREATE TABLE IF NOT EXISTS store_proj_relation (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  node TEXT NOT NULL,
  reality TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  label TEXT,
  doc_json TEXT NOT NULL,
  PRIMARY KEY ("user", chat, node, reality, id)
)`,
  `CREATE TABLE IF NOT EXISTS store_proj_story (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  node TEXT NOT NULL,
  reality TEXT NOT NULL,
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  scene_id TEXT,
  status TEXT,
  ord BIGINT NOT NULL,
  desk_ord BIGINT NOT NULL,
  desk TEXT,
  doc_json TEXT NOT NULL,
  PRIMARY KEY ("user", chat, node, reality, item_id)
)`,
  `CREATE TABLE IF NOT EXISTS store_proj_turn (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  ord BIGINT NOT NULL,
  turn TEXT NOT NULL,
  reply BIGINT NOT NULL,
  message TEXT,
  n BIGINT,
  PRIMARY KEY ("user", chat, ord)
)`,
  `CREATE TABLE IF NOT EXISTS store_search_word (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  reality TEXT NOT NULL,
  word TEXT NOT NULL,
  entity TEXT NOT NULL,
  score BIGINT NOT NULL,
  name_rank BIGINT NOT NULL,
  matched TEXT NOT NULL,
  PRIMARY KEY("user", chat, reality, word, entity)
)`,
  `CREATE TABLE IF NOT EXISTS trial (
  id BIGSERIAL PRIMARY KEY,
  "user" TEXT NOT NULL,
  turn TEXT NOT NULL,
  chat TEXT NOT NULL,
  name TEXT NOT NULL,
  owner TEXT NOT NULL,
  who TEXT NOT NULL,
  status TEXT NOT NULL,
  seed TEXT NOT NULL,
  base_upto BIGINT NOT NULL,
  open_state TEXT NOT NULL,
  base_state TEXT NOT NULL,
  at_clock DOUBLE PRECISION,
  at_label TEXT,
  beat TEXT,
  purpose TEXT,
  is_table BIGINT NOT NULL DEFAULT 0,
  calls TEXT NOT NULL DEFAULT '[]',
  changes TEXT NOT NULL DEFAULT '[]',
  draws TEXT NOT NULL DEFAULT '[]',
  kept_until BIGINT,
  created BIGINT NOT NULL,
  updated BIGINT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS turn (
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  chat TEXT NOT NULL,
  parent TEXT,
  node TEXT NOT NULL,
  depth BIGINT NOT NULL,
  kind TEXT NOT NULL,
  imported BIGINT NOT NULL DEFAULT 0,
  generation TEXT,
  message TEXT,
  hash TEXT,
  swipe_date BIGINT,
  status TEXT NOT NULL,
  edited TEXT,
  intent TEXT,
  story_time DOUBLE PRECISION,
  timings TEXT,
  tokens_in BIGINT,
  tokens_out BIGINT,
  created BIGINT NOT NULL,
  joined TEXT,
  text TEXT,
  PRIMARY KEY ("user", id)
)`,
  `CREATE TABLE IF NOT EXISTS turn_read (
  "user" TEXT NOT NULL,
  node TEXT NOT NULL,
  kind TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY ("user", node, kind)
)`,
  // World clocks count minutes down to the second. Only older BIGINT columns need a
  // rewrite, so subsequent schema checks never take ALTER locks on these tables.
  `DO $$
DECLARE
  target RECORD;
BEGIN
  FOR target IN
    SELECT attrelid::regclass AS tbl, attname AS col FROM pg_attribute
    WHERE atttypid = 'bigint'::regtype AND (attrelid, attname) IN (
      ('store_proj_due'::regclass, 'at_time'),
      ('store_proj_mark'::regclass, 'clock'),
      ('trial'::regclass, 'at_clock'),
      ('turn'::regclass, 'story_time')
    )
  LOOP
    EXECUTE format('ALTER TABLE %s ALTER COLUMN %I TYPE DOUBLE PRECISION USING %I::double precision',
                   target.tbl, target.col, target.col);
  END LOOP;
END;
$$`,
  // Build's world list reads these small projections, never the revision or draft bytes. PostgreSQL
  // computes them on writes, on SQLite import, and once for existing rows when the column is added.
  `CREATE OR REPLACE FUNCTION public.rpe_world_counts(part TEXT, body BYTEA) RETURNS BIGINT[]
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
  doc JSONB;
BEGIN
  IF part <> 'draft.json' AND part <> 'history.json' AND part NOT LIKE 'rev/%' THEN RETURN NULL; END IF;
  doc := public.rpe_try_jsonb(convert_from(body, 'UTF8'));
  IF part = 'history.json' THEN RETURN ARRAY[NULL, NULL, (doc->'notes'->-1->>'at')::bigint]; END IF;
  IF part = 'draft.json' THEN doc := doc->'doc'; END IF;
  IF jsonb_typeof(doc->'entities') = 'object' AND jsonb_typeof(doc->'places') = 'object' THEN
    RETURN ARRAY[(SELECT count(*) FROM jsonb_object_keys(doc->'entities')),
                 (SELECT count(*) FROM jsonb_object_keys(doc->'places'))];
  END IF;
  RETURN NULL;
EXCEPTION WHEN data_exception THEN
  RETURN NULL;
END;
$$`,
  `CREATE TABLE IF NOT EXISTS world_part (
  "user" TEXT NOT NULL,
  world TEXT NOT NULL,
  file TEXT NOT NULL,
  bytes BYTEA NOT NULL,
  sha256 TEXT NOT NULL,
  version BIGINT NOT NULL DEFAULT 0,
  created BIGINT NOT NULL,
  PRIMARY KEY ("user", world, file)
)`,
  `CREATE INDEX IF NOT EXISTS change_broken_unit ON change ("user", chat, turn) WHERE rpe_change_broken_unit(value, cite)`,
  `CREATE INDEX IF NOT EXISTS change_group ON change ("user", turn, rpe_json_text(value, 'group'), chat, id) WHERE rpe_json_text(value, 'group') IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS change_invalid_undo ON change ("user", rpe_change_invalid_undo(cite)) WHERE rpe_change_invalid_undo(cite) IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS change_job ON change ("user", job) WHERE job IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS change_owner ON change ("user", chat) WHERE chat IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS change_owner_ord ON change ("user", chat, ord) WHERE chat IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS change_tap ON change ("user", chat, rpe_json_text(cite, 'tap'), id) WHERE rpe_json_text(cite, 'tap') IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS change_turn ON change ("user", turn, ord)`,
  `CREATE INDEX IF NOT EXISTS change_undo ON change ("user", rpe_change_undoes(cite), id) WHERE rpe_change_undoes(cite) IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS chat_created ON chat ("user", created)`,
  `CREATE INDEX IF NOT EXISTS job_by_start ON job ("user", started DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS message_link_source ON message_link ("user", source_chat)`,
  `CREATE INDEX IF NOT EXISTS path_node_prev ON path_node ("user", prev)`,
  `CREATE INDEX IF NOT EXISTS path_node_turn ON path_node ("user", turn)`,
  `CREATE INDEX IF NOT EXISTS session_chat ON session ("user", chat)`,
  `CREATE INDEX IF NOT EXISTS store_proj_browse ON store_proj_entity ("user", chat, node, reality, rpe_json_text(level, 'sort'), rpe_json_text(level, 'walk'), rpe_json_text(level, 'gone'))`,
  `CREATE INDEX IF NOT EXISTS store_proj_cast_name ON store_proj_cast ("user", chat, node, reality, LOWER(name))`,
  `CREATE INDEX IF NOT EXISTS store_proj_cast_person_id ON store_proj_cast ("user", chat, node, reality, person_id)`,
  `CREATE INDEX IF NOT EXISTS store_proj_current ON store_proj_mark ("user", chat, fingerprint)`,
  `CREATE INDEX IF NOT EXISTS store_proj_due_at_time ON store_proj_due ("user", chat, node, reality, at_time)`,
  `CREATE INDEX IF NOT EXISTS store_proj_due_phase_at_time ON store_proj_due ("user", chat, node, reality, phase, at_time)`,
  `CREATE INDEX IF NOT EXISTS store_proj_entity_category_ord ON store_proj_entity ("user", chat, node, reality, category, ord)`,
  `CREATE INDEX IF NOT EXISTS store_proj_entity_holder ON store_proj_entity ("user", chat, node, reality, holder)`,
  `CREATE INDEX IF NOT EXISTS store_proj_entity_kind ON store_proj_entity ("user", chat, node, reality, kind)`,
  `CREATE INDEX IF NOT EXISTS store_proj_entity_name ON store_proj_entity ("user", chat, node, reality, LOWER(name))`,
  `CREATE INDEX IF NOT EXISTS store_proj_entity_ord ON store_proj_entity ("user", chat, node, reality, ord)`,
  `CREATE INDEX IF NOT EXISTS store_proj_entity_place ON store_proj_entity ("user", chat, node, reality, place)`,
  `CREATE INDEX IF NOT EXISTS store_proj_entity_standing ON store_proj_entity ("user", chat, node, reality, standing)`,
  `CREATE INDEX IF NOT EXISTS store_proj_places ON store_proj_entity ("user", chat, node, reality, rpe_json_text(level, 'placeOrder')) WHERE rpe_json_text(level, 'placeOrder') IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS store_proj_relation_from_id ON store_proj_relation ("user", chat, node, reality, from_id)`,
  `CREATE INDEX IF NOT EXISTS store_proj_relation_kind ON store_proj_relation ("user", chat, node, reality, kind)`,
  `CREATE INDEX IF NOT EXISTS store_proj_relation_to_id ON store_proj_relation ("user", chat, node, reality, to_id)`,
  `CREATE INDEX IF NOT EXISTS store_proj_replies ON store_proj_turn ("user",chat,n) WHERE n IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS store_proj_story_desk ON store_proj_story ("user", chat, node, reality, kind, desk_ord)`,
  `CREATE INDEX IF NOT EXISTS store_proj_story_kind_ord ON store_proj_story ("user", chat, node, reality, kind, ord)`,
  `CREATE INDEX IF NOT EXISTS store_proj_story_kind_status ON store_proj_story ("user", chat, node, reality, kind, status)`,
  `CREATE INDEX IF NOT EXISTS store_proj_story_ord ON store_proj_story ("user", chat, node, reality, ord)`,
  `CREATE INDEX IF NOT EXISTS store_proj_story_scene_id ON store_proj_story ("user", chat, node, reality, scene_id)`,
  `CREATE INDEX IF NOT EXISTS store_proj_timeline ON store_proj_story ("user",chat,node,reality,desk_ord) WHERE kind IN ('chapter','scene','beat')`,
  `CREATE INDEX IF NOT EXISTS store_proj_turn_id ON store_proj_turn ("user",chat,turn)`,
  `CREATE INDEX IF NOT EXISTS store_search_hits ON store_search_word ("user", chat, reality, word, score DESC, name_rank)`,
  `CREATE INDEX IF NOT EXISTS store_search_row ON store_search_word ("user",chat,reality,entity)`,
  `CREATE INDEX IF NOT EXISTS trial_chat ON trial ("user", chat, turn)`,
  `CREATE INDEX IF NOT EXISTS trial_turn ON trial ("user", turn, name, status)`,
  `CREATE INDEX IF NOT EXISTS turn_created ON turn ("user", created)`,
  `CREATE INDEX IF NOT EXISTS turn_message ON turn ("user", chat, message)`,
  `CREATE INDEX IF NOT EXISTS turn_parent ON turn ("user", parent)`,
  `ALTER TABLE world_part ADD COLUMN IF NOT EXISTS edited BIGINT,
    ADD COLUMN IF NOT EXISTS summary BIGINT[] GENERATED ALWAYS AS (public.rpe_world_counts(file, bytes)) STORED`,
  `CREATE INDEX IF NOT EXISTS chat_active_world ON chat ("user", world) WHERE deleted IS NULL AND world IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS world_list ON world_part ("user", world) WHERE file = 'index.json'`,
  `CREATE INDEX IF NOT EXISTS world_part_file ON world_part (file)`,
  PG_MIGRATION_TABLE_DDL,
  `CREATE TABLE IF NOT EXISTS rpe_pg_migration_import (
  source_kind TEXT NOT NULL,
  source_path TEXT NOT NULL,
  source_sha256 TEXT NOT NULL,
  source_bytes BIGINT NOT NULL,
  imported_at BIGINT NOT NULL,
  elapsed_ms BIGINT NOT NULL,
  status TEXT NOT NULL,
  counts TEXT NOT NULL DEFAULT '{}',
  warnings TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (source_kind, source_path)
);
CREATE TABLE IF NOT EXISTS rpe_fts_messages (
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  revision TEXT NOT NULL,
  scope TEXT NOT NULL,
  tokens TSVECTOR NOT NULL,
  PRIMARY KEY ("user", id)
);
CREATE INDEX IF NOT EXISTS rpe_fts_messages_scope ON rpe_fts_messages ("user", scope);
CREATE INDEX IF NOT EXISTS rpe_fts_messages_gin ON rpe_fts_messages USING GIN (tokens);
CREATE TABLE IF NOT EXISTS rpe_fts_entries (
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  revision TEXT NOT NULL,
  scope TEXT NOT NULL,
  tokens TSVECTOR NOT NULL,
  PRIMARY KEY ("user", id)
);
CREATE INDEX IF NOT EXISTS rpe_fts_entries_scope ON rpe_fts_entries ("user", scope);
CREATE INDEX IF NOT EXISTS rpe_fts_entries_gin ON rpe_fts_entries USING GIN (tokens);
CREATE TABLE IF NOT EXISTS rpe_fts_facts (
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  revision TEXT NOT NULL,
  scope TEXT NOT NULL,
  tokens TSVECTOR NOT NULL,
  PRIMARY KEY ("user", id)
);
CREATE INDEX IF NOT EXISTS rpe_fts_facts_scope ON rpe_fts_facts ("user", scope);
CREATE INDEX IF NOT EXISTS rpe_fts_facts_gin ON rpe_fts_facts USING GIN (tokens);
CREATE TABLE IF NOT EXISTS rpe_fts_beats (
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  revision TEXT NOT NULL,
  scope TEXT NOT NULL,
  tokens TSVECTOR NOT NULL,
  PRIMARY KEY ("user", id)
);
CREATE INDEX IF NOT EXISTS rpe_fts_beats_scope ON rpe_fts_beats ("user", scope);
CREATE INDEX IF NOT EXISTS rpe_fts_beats_gin ON rpe_fts_beats USING GIN (tokens);
CREATE TABLE IF NOT EXISTS rpe_fts_memories (
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  revision TEXT NOT NULL,
  scope TEXT NOT NULL,
  tokens TSVECTOR NOT NULL,
  PRIMARY KEY ("user", id)
);
CREATE INDEX IF NOT EXISTS rpe_fts_memories_scope ON rpe_fts_memories ("user", scope);
CREATE INDEX IF NOT EXISTS rpe_fts_memories_gin ON rpe_fts_memories USING GIN (tokens);`,
];
