// Native PostgreSQL DDL for RPE world/content areas (`cast`, `story`, `lore`, `prompt`,
// `files`, `migrate`, `build`) (plan 4.1.1.3 W2).
export const PG_DDL_WORLD: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS cast_binding (
  "user" TEXT NOT NULL,
  "character" TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  defines TEXT,
  created BIGINT NOT NULL,
  PRIMARY KEY ("user", "character", kind, ref)
)`,
  `CREATE TABLE IF NOT EXISTS "character" (
  n BIGSERIAL PRIMARY KEY,
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  chat TEXT NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  created BIGINT NOT NULL,
  person TEXT
)`,
  `CREATE TABLE IF NOT EXISTS character_doc (
  id BIGSERIAL PRIMARY KEY,
  "user" TEXT NOT NULL,
  "character" TEXT NOT NULL,
  part TEXT NOT NULL,
  version BIGINT NOT NULL,
  text TEXT NOT NULL,
  seen TEXT NOT NULL,
  turn TEXT,
  by TEXT,
  agent TEXT,
  created BIGINT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'base',
  chat TEXT
)`,
  `CREATE TABLE IF NOT EXISTS character_pin (
  n BIGSERIAL PRIMARY KEY,
  "user" TEXT NOT NULL,
  "character" TEXT NOT NULL,
  chat TEXT NOT NULL,
  casting TEXT,
  created BIGINT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS character_setting (
  n BIGSERIAL PRIMARY KEY,
  "user" TEXT NOT NULL,
  "character" TEXT NOT NULL,
  chat TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT,
  created BIGINT NOT NULL
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS cast_character_id ON "character" ("user", id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS cast_character_name ON "character" ("user", chat, name_key)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS cast_doc_version ON character_doc ("user", "character", part, version)`,
  `CREATE INDEX IF NOT EXISTS character_pin_character ON character_pin ("user", "character", n)`,
  `CREATE INDEX IF NOT EXISTS character_setting_key ON character_setting ("user", "character", key, n)`,
  `CREATE TABLE IF NOT EXISTS story_hidden (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  message TEXT NOT NULL,
  hidden_at BIGINT NOT NULL,
  turn TEXT,
  landed_at BIGINT,
  released_at BIGINT,
  PRIMARY KEY ("user", chat, message)
)`,
  `CREATE TABLE IF NOT EXISTS lore_binding (
  "user" TEXT NOT NULL,
  entry TEXT NOT NULL,
  record TEXT NOT NULL,
  linked BIGINT NOT NULL,
  aspect TEXT NOT NULL DEFAULT '',
  by TEXT NOT NULL,
  revision TEXT,
  created BIGINT NOT NULL,
  PRIMARY KEY ("user", entry, record, by)
)`,
  `CREATE TABLE IF NOT EXISTS lore_entry_number (
  "user" TEXT NOT NULL,
  n BIGINT NOT NULL,
  entry TEXT NOT NULL,
  PRIMARY KEY ("user", n),
  UNIQUE ("user", entry)
)`,
  `CREATE TABLE IF NOT EXISTS lore_index (
  "user" TEXT NOT NULL,
  world TEXT NOT NULL,
  entry TEXT NOT NULL,
  revision TEXT NOT NULL,
  kind TEXT,
  line TEXT,
  related TEXT,
  fields TEXT,
  by TEXT,
  written BIGINT,
  PRIMARY KEY ("user", world, entry, revision)
)`,
  `CREATE TABLE IF NOT EXISTS lore_index_own (
  "user" TEXT NOT NULL,
  world TEXT NOT NULL,
  entry TEXT NOT NULL,
  own_kind TEXT,
  own_line TEXT,
  own_related TEXT,
  edited BIGINT,
  PRIMARY KEY ("user", world, entry)
)`,
  `CREATE TABLE IF NOT EXISTS lore_old_id (
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  book TEXT NOT NULL,
  entry TEXT NOT NULL,
  PRIMARY KEY ("user", id)
)`,
  `CREATE TABLE IF NOT EXISTS lore_projection (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  book TEXT NOT NULL,
  signature TEXT,
  written BIGINT,
  PRIMARY KEY ("user", chat)
)`,
  `CREATE TABLE IF NOT EXISTS lore_proposal (
  id BIGSERIAL PRIMARY KEY,
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT,
  agent TEXT NOT NULL,
  target TEXT,
  entry TEXT,
  revision BIGINT,
  text TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  said TEXT,
  created BIGINT NOT NULL,
  decided BIGINT,
  write BIGINT,
  book TEXT,
  title TEXT,
  keys TEXT,
  was TEXT,
  world TEXT,
  stamp TEXT
)`,
  `CREATE TABLE IF NOT EXISTS lore_world_number (
  "user" TEXT NOT NULL,
  n BIGINT NOT NULL,
  world TEXT NOT NULL,
  key TEXT NOT NULL,
  PRIMARY KEY ("user", n),
  UNIQUE ("user", world, key)
)`,
  `CREATE TABLE IF NOT EXISTS lore_write_log (
  id BIGSERIAL PRIMARY KEY,
  "user" TEXT NOT NULL,
  proposal BIGINT,
  kind TEXT NOT NULL,
  entry TEXT NOT NULL,
  book TEXT NOT NULL,
  before TEXT,
  after TEXT,
  revision BIGINT,
  of BIGINT,
  put_back BIGINT,
  at BIGINT NOT NULL,
  world TEXT,
  stamp TEXT
)`,
  `CREATE INDEX IF NOT EXISTS lore_binding_record ON lore_binding ("user", record)`,
  `CREATE INDEX IF NOT EXISTS lore_old_id_entry ON lore_old_id ("user", entry)`,
  `CREATE INDEX IF NOT EXISTS lore_proposal_user ON lore_proposal ("user", status)`,
  `CREATE INDEX IF NOT EXISTS lore_write_user ON lore_write_log ("user", id)`,
  `CREATE TABLE IF NOT EXISTS prompt_located (
  "user" TEXT NOT NULL,
  turn TEXT NOT NULL,
  located TEXT NOT NULL,
  saved BIGINT NOT NULL,
  PRIMARY KEY ("user", turn)
)`,
  `CREATE TABLE IF NOT EXISTS prompt_map (
  "user" TEXT NOT NULL,
  preset TEXT NOT NULL,
  map TEXT NOT NULL,
  by TEXT NOT NULL,
  saved BIGINT NOT NULL,
  PRIMARY KEY ("user", preset)
)`,
  `CREATE TABLE IF NOT EXISTS turn_prompt (
  "user" TEXT NOT NULL,
  turn TEXT NOT NULL,
  chat TEXT NOT NULL,
  preset TEXT,
  layout TEXT NOT NULL,
  lore TEXT NOT NULL,
  cut TEXT NOT NULL,
  received BIGINT NOT NULL,
  summarized TEXT NOT NULL DEFAULT '[]',
  speaker TEXT,
  persona TEXT,
  answered TEXT,
  answered_hash TEXT,
  answered_text TEXT,
  prompt TEXT,
  scene TEXT,
  PRIMARY KEY ("user", turn)
)`,
  `CREATE INDEX IF NOT EXISTS turn_prompt_answered ON turn_prompt ("user", chat, answered) WHERE answered IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS turn_prompt_chat ON turn_prompt ("user", chat, received)`,
  `CREATE TABLE IF NOT EXISTS file_version (
  "user" TEXT NOT NULL,
  file TEXT NOT NULL,
  at BIGINT NOT NULL,
  hash TEXT NOT NULL,
  bytes BIGINT NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY ("user", file, at)
)`,
  `CREATE TABLE IF NOT EXISTS note_version (
  id BIGSERIAL PRIMARY KEY,
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT NOT NULL,
  agent TEXT NOT NULL,
  path TEXT NOT NULL,
  before TEXT,
  after TEXT,
  at BIGINT NOT NULL,
  text TEXT,
  dropped BIGINT NOT NULL DEFAULT 0,
  before_b64 BIGINT NOT NULL DEFAULT 0,
  text_b64 BIGINT NOT NULL DEFAULT 0
)`,
  `CREATE TABLE IF NOT EXISTS suggestion (
  id BIGSERIAL PRIMARY KEY,
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT,
  agent TEXT NOT NULL,
  path TEXT NOT NULL,
  text TEXT NOT NULL,
  reason TEXT NOT NULL,
  at BIGINT NOT NULL,
  state TEXT NOT NULL,
  decided BIGINT
)`,
  `CREATE TABLE IF NOT EXISTS tree_applied (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  write_id BIGINT NOT NULL,
  PRIMARY KEY ("user", chat, write_id)
)`,
  `CREATE TABLE IF NOT EXISTS tree_carried (
  "user" TEXT NOT NULL,
  level TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  key_json TEXT NOT NULL,
  value_json TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY ("user", level, scope_key, key_json)
)`,
  `CREATE TABLE IF NOT EXISTS tree_carry_report (
  id BIGSERIAL PRIMARY KEY,
  "user" TEXT NOT NULL,
  chat TEXT,
  at BIGINT NOT NULL,
  compared BIGINT NOT NULL,
  agent TEXT NOT NULL,
  scenario TEXT NOT NULL,
  key TEXT NOT NULL,
  before_json TEXT NOT NULL,
  now_json TEXT NOT NULL,
  seen BIGINT NOT NULL DEFAULT 0
)`,
  `CREATE TABLE IF NOT EXISTS tree_carry_run (
  "user" TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY ("user", scope_key)
)`,
  `CREATE TABLE IF NOT EXISTS tree_chat (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  "character" TEXT NOT NULL,
  folder TEXT NOT NULL,
  owner TEXT,
  deleted BIGINT,
  PRIMARY KEY ("user", chat),
  UNIQUE ("user", "character", folder)
)`,
  `CREATE TABLE IF NOT EXISTS tree_default (
  seq BIGSERIAL PRIMARY KEY,
  "user" TEXT NOT NULL,
  path TEXT NOT NULL,
  before TEXT NOT NULL,
  removed BIGINT NOT NULL DEFAULT 0,
  at BIGINT NOT NULL,
  added BIGINT NOT NULL DEFAULT 0
)`,
  `CREATE TABLE IF NOT EXISTS tree_notes (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT,
  PRIMARY KEY ("user", chat)
)`,
  `CREATE TABLE IF NOT EXISTS tree_prune (
  "user" TEXT PRIMARY KEY,
  at BIGINT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS tree_settled (
  "user" TEXT NOT NULL,
  file TEXT NOT NULL,
  seq BIGINT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY ("user", file)
)`,
  `CREATE TABLE IF NOT EXISTS tree_size (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  notes BIGINT NOT NULL,
  turns BIGINT NOT NULL,
  sessions BIGINT NOT NULL,
  files BIGINT NOT NULL,
  checked BIGINT NOT NULL,
  workspace BIGINT NOT NULL DEFAULT 0,
  standing BIGINT NOT NULL DEFAULT 0,
  windows BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY ("user", chat)
)`,
  `CREATE TABLE IF NOT EXISTS tree_tidy (
  "user" TEXT PRIMARY KEY,
  at BIGINT NOT NULL,
  files BIGINT NOT NULL,
  bytes BIGINT NOT NULL,
  took TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS tree_written (
  "user" TEXT NOT NULL,
  file TEXT NOT NULL,
  seen BIGINT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY ("user", file)
)`,
  `CREATE INDEX IF NOT EXISTS note_version_path ON note_version ("user", path)`,
  `CREATE INDEX IF NOT EXISTS note_version_turn ON note_version ("user", turn)`,
  `CREATE INDEX IF NOT EXISTS suggestion_chat ON suggestion ("user", chat, state)`,
  `CREATE INDEX IF NOT EXISTS tree_carried_scope ON tree_carried ("user", level, scope_key)`,
  `CREATE INDEX IF NOT EXISTS tree_carry_report_user ON tree_carry_report ("user", chat, seen)`,
  `CREATE INDEX IF NOT EXISTS tree_chat_owner ON tree_chat ("user", owner)`,
  `CREATE INDEX IF NOT EXISTS tree_default_path ON tree_default ("user", path)`,
  `CREATE TABLE IF NOT EXISTS imported_record (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT NOT NULL,
  message TEXT NOT NULL,
  swipe BIGINT NOT NULL,
  record TEXT NOT NULL,
  PRIMARY KEY ("user", turn)
)`,
  `CREATE TABLE IF NOT EXISTS migration_answer (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  message TEXT NOT NULL,
  choice TEXT NOT NULL,
  at BIGINT NOT NULL,
  PRIMARY KEY ("user", chat, message)
)`,
  `CREATE TABLE IF NOT EXISTS migration_chat (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  run TEXT NOT NULL,
  source TEXT,
  outcome TEXT NOT NULL,
  marked BIGINT NOT NULL,
  carried TEXT,
  PRIMARY KEY ("user", chat)
)`,
  `CREATE TABLE IF NOT EXISTS migration_file (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  base TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  PRIMARY KEY ("user", base, path)
)`,
  `CREATE TABLE IF NOT EXISTS migration_item (
  "user" TEXT NOT NULL,
  run TEXT NOT NULL,
  store TEXT NOT NULL,
  found BIGINT NOT NULL,
  carried BIGINT NOT NULL,
  attached BIGINT NOT NULL,
  archived BIGINT NOT NULL,
  bytes BIGINT NOT NULL,
  checksum TEXT NOT NULL,
  landed TEXT NOT NULL,
  backup BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY ("user", run, store)
)`,
  `CREATE TABLE IF NOT EXISTS migration_no_going_back (
  "user" TEXT PRIMARY KEY,
  at TEXT NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS migration_person (
  "user" TEXT NOT NULL,
  chat TEXT NOT NULL,
  entity TEXT NOT NULL,
  "character" TEXT NOT NULL,
  PRIMARY KEY ("user", chat, entity)
)`,
  `CREATE TABLE IF NOT EXISTS migration_put (
  "user" TEXT NOT NULL,
  what TEXT NOT NULL,
  print TEXT NOT NULL,
  PRIMARY KEY ("user", what)
)`,
  `CREATE TABLE IF NOT EXISTS migration_run (
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  at TEXT NOT NULL,
  report TEXT NOT NULL,
  PRIMARY KEY ("user", id)
)`,
  `CREATE TABLE IF NOT EXISTS migration_swap (
  "user" TEXT NOT NULL,
  at TEXT NOT NULL,
  record TEXT NOT NULL,
  PRIMARY KEY ("user", at)
)`,
  `CREATE TABLE IF NOT EXISTS world_file (
  "user" TEXT NOT NULL,
  world TEXT NOT NULL,
  file TEXT NOT NULL,
  bytes BYTEA NOT NULL,
  sha256 TEXT NOT NULL,
  run TEXT NOT NULL,
  PRIMARY KEY ("user", world, file)
)`,
  // Parse once on import or update, including rows already carried by an earlier build.
  `CREATE OR REPLACE FUNCTION public.rpe_record_summary(raw TEXT) RETURNS JSONB
   LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
   DECLARE doc JSONB := public.rpe_try_jsonb(raw);
   BEGIN
     RETURN jsonb_build_object(
       'unplayed', CASE WHEN jsonb_typeof(doc #> '{harness,unplayed}') = 'string' THEN doc #>> '{harness,unplayed}' END,
       'departures', CASE WHEN jsonb_typeof(doc #> '{harness,departures}') = 'array'
         THEN jsonb_array_length(jsonb_path_query_array(doc, '$.harness.departures[*] ? (@.type() == "string")')) ELSE 0 END,
       'texts', CASE WHEN jsonb_typeof(doc->'texts') = 'array' THEN jsonb_array_length(doc->'texts') ELSE 0 END);
   END; $$`,
  `ALTER TABLE imported_record ADD COLUMN IF NOT EXISTS summary JSONB GENERATED ALWAYS AS (public.rpe_record_summary(record)) STORED`,
  `CREATE INDEX IF NOT EXISTS imported_record_page ON imported_record ("user", chat, message, swipe, turn)`,
  `CREATE INDEX IF NOT EXISTS migration_person_character ON migration_person ("user", "character")`,
  `CREATE TABLE IF NOT EXISTS build_job (
  "user" TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  world TEXT NOT NULL,
  status TEXT NOT NULL,
  progress DOUBLE PRECISION NOT NULL,
  message TEXT,
  input TEXT NOT NULL,
  result TEXT,
  at BIGINT NOT NULL,
  rph_job TEXT,
  PRIMARY KEY ("user", id)
)`,
  `CREATE TABLE IF NOT EXISTS build_lore_index (
  "user" TEXT NOT NULL,
  world TEXT NOT NULL,
  book TEXT NOT NULL,
  entry TEXT NOT NULL,
  revision BIGINT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY ("user", world)
)`,
  `CREATE TABLE IF NOT EXISTS build_secrecy (
  "user" TEXT NOT NULL,
  book TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY ("user", book)
)`,
  `CREATE INDEX IF NOT EXISTS build_job_world ON build_job ("user", world, at)`,
];
