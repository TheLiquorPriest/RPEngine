// The turn lane's tables, as steps for the application's migration runner. Every table carries the
// user.
//
// Area `prompt` (plan Appendix B, "Prompt"): what each turn's request carried (its raw layout, the lore
// that activated for it, the history window's cut), the prompt map of each preset, and where RPH found
// each slice in a turn's prompt.
//
// Area `harness` (Appendix B, "Harness"): RPH's small durable state (`kv`, and its job records, `job`), each turn's run as the Turn
// page shows it (`turn_run`: where it stands, its timings, what went to the chat), what each run spent (`usage`: its calls, its
// tokens and its lore lookups, a row per run), the consents, gap checks and rules that fired (`consent`, `gap_check`,
// `rule_firing`: each of a turn's, or of a job the user started, which belongs to no turn), what else RPH told RPE about the run
// (`turn_told`: suggestions, attachments asked for, drops, the release and the end), what the player asked for beside his words,
// kept with the turn that answered it (`request`), what a comparison of a chat's path found (`since_found`), which of these a turn
// was told (`since_told`), the marks each turn carries (`turn_mark`), each model call as a row of its own (`call`) and what each
// agent was handed as it started (`agent_sent`), the Assistant's threads with the chat each is of (`talk`), the store's changes
// the tool calls of a thread or of a job of his made, by its session (`talk_change`), each job he started
// himself (`own_job`), the turns that stopped before they finished and can be gone on with (`turn_halted`), and the revisions of past
// turns he asked for (`turn_revision`). A job's whole record is one row of the store area's `job`.

import { EVIDENCE_STEP } from "./evidence-tables";
import { DEPENDENCY_STEP } from "./dependency-tables";
import { TRACE_STEP } from "./trace-tables";

export type TableStep = { readonly version: number; readonly name: string; readonly sql: string };

export const PROMPT_MIGRATIONS: readonly TableStep[] = [
  {
    version: 1,
    name: "turn prompts, prompt maps and located slices",
    sql: `
CREATE TABLE turn_prompt (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  chat TEXT NOT NULL,
  preset TEXT,
  layout TEXT NOT NULL,
  lore TEXT NOT NULL,
  cut TEXT NOT NULL,
  received INTEGER NOT NULL,
  summarized TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (user, turn)
);
CREATE INDEX turn_prompt_chat ON turn_prompt (user, chat, received);
CREATE TABLE prompt_map (
  user TEXT NOT NULL,
  preset TEXT NOT NULL,
  map TEXT NOT NULL,
  by TEXT NOT NULL,
  saved INTEGER NOT NULL,
  PRIMARY KEY (user, preset)
);
CREATE TABLE prompt_located (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  located TEXT NOT NULL,
  saved INTEGER NOT NULL,
  PRIMARY KEY (user, turn)
);
`,
  },
  {
    version: 2,
    name: "the speaker and the persona each turn's generation named",
    // For the lore, whose books follow them (`LoreTurns.generation`). A turn kept before has neither, and its lore reads the chat's own books.
    sql: `
ALTER TABLE turn_prompt ADD COLUMN speaker TEXT;
ALTER TABLE turn_prompt ADD COLUMN persona TEXT;
`,
  },
  {
    version: 3,
    name: "your message each turn answered, as it was sent it",
    // Kept with the turn's request record and let go with it (plan §4.2, §5.5): an edit of his message is told with this text.
    sql: `
ALTER TABLE turn_prompt ADD COLUMN answered TEXT;
ALTER TABLE turn_prompt ADD COLUMN answered_hash TEXT;
ALTER TABLE turn_prompt ADD COLUMN answered_text TEXT;
CREATE INDEX turn_prompt_answered ON turn_prompt (user, chat, answered) WHERE answered IS NOT NULL;
`,
  },
  {
    version: 4,
    name: "the prompt each turn's request carried, as RPE passed it on",
    // Kept with the turn's request record and let go with it: a regenerate or a swipe of its reply tells his feedback apart against it (READINGS R-198).
    sql: `
ALTER TABLE turn_prompt ADD COLUMN prompt TEXT;
`,
  },
  {
    version: 5,
    name: "the lore each scene's prompts have held, as each turn found it",
    // Kept with the turn's request record and let go with it (plan 3.2 §6.1): each entry with the hash and the size of its text as the prompt
    // carried it, how it stood against the turn before, and what the lead did with it. A turn kept before has none, and is compared with nothing.
    sql: `
ALTER TABLE turn_prompt ADD COLUMN scene TEXT;
`,
  },
];

export const HARNESS_MIGRATIONS: readonly TableStep[] = [
  {
    version: 1,
    name: "harness state, turn runs and what RPH told",
    sql: `
CREATE TABLE kv (
  user TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (user, key)
);
CREATE TABLE turn_run (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  chat TEXT NOT NULL,
  session TEXT NOT NULL,
  generation TEXT,
  target TEXT,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  received INTEGER NOT NULL,
  started INTEGER,
  first_word INTEGER,
  released INTEGER,
  ended INTEGER,
  usage TEXT,
  reply TEXT NOT NULL DEFAULT '',
  progress TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  base TEXT NOT NULL DEFAULT '',
  saved TEXT,
  PRIMARY KEY (user, turn)
);
CREATE INDEX turn_run_chat ON turn_run (user, chat, received);
CREATE INDEX turn_run_generation ON turn_run (user, generation);
CREATE TABLE turn_told (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX turn_told_turn ON turn_told (user, turn);
`,
  },
  {
    version: 2,
    name: "a run of its own for each continue of a turn",
    sql: `
CREATE TABLE turn_run_by_id (
  user TEXT NOT NULL,
  id TEXT NOT NULL,
  turn TEXT NOT NULL,
  chat TEXT NOT NULL,
  session TEXT NOT NULL,
  generation TEXT,
  target TEXT,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  received INTEGER NOT NULL,
  started INTEGER,
  first_word INTEGER,
  released INTEGER,
  ended INTEGER,
  usage TEXT,
  reply TEXT NOT NULL DEFAULT '',
  progress TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  base TEXT NOT NULL DEFAULT '',
  saved TEXT,
  PRIMARY KEY (user, id)
);
INSERT INTO turn_run_by_id (user, id, turn, chat, session, generation, target, kind, status, received, started, first_word, released, ended, usage, reply, progress, error, base, saved)
  SELECT user, turn, turn, chat, session, generation, target, kind, status, received, started, first_word, released, ended, usage, reply, progress, error, base, saved FROM turn_run ORDER BY rowid;
DROP TABLE turn_run;
ALTER TABLE turn_run_by_id RENAME TO turn_run;
CREATE INDEX turn_run_chat ON turn_run (user, chat, received);
CREATE INDEX turn_run_generation ON turn_run (user, generation);
CREATE INDEX turn_run_turn ON turn_run (user, turn, received);
`,
  },
  {
    version: 3,
    name: "the swipe each run's generation writes, when its end was recorded, and where a continue's changes begin",
    // A run kept before: a new reply's swipe is its message's first; its end counts as recorded once it is over and its turn is no
    // longer open (the store's `turn`, an earlier area's table).
    sql: `
ALTER TABLE turn_run ADD COLUMN swipe INTEGER;
ALTER TABLE turn_run ADD COLUMN settled INTEGER;
ALTER TABLE turn_run ADD COLUMN mark INTEGER;
UPDATE turn_run SET swipe = 0 WHERE kind = 'new' AND target IS NOT NULL;
UPDATE turn_run SET settled = COALESCE(ended, received)
  WHERE status <> 'running' AND NOT EXISTS (SELECT 1 FROM turn t WHERE t.user = turn_run.user AND t.id = turn_run.turn AND t.status = 'open');
CREATE INDEX turn_run_unsettled ON turn_run (user, chat) WHERE settled IS NULL AND generation IS NOT NULL;
`,
  },
  {
    version: 4,
    name: "where a continue's cast and story rows begin",
    // A continue kept before has no such mark: should it save nothing, its store changes are taken back and its cast and story rows stay.
    sql: `
ALTER TABLE turn_run ADD COLUMN cast_mark INTEGER;
ALTER TABLE turn_run ADD COLUMN story_mark INTEGER;
`,
  },
  {
    version: 5,
    name: "your messages as RPE read them, and what you asked for through a panel",
    // `player_text`: a message's text by the hash it had, so an edit of it can be told with the text it had before.
    // `panel_request`: a tap that is part of the player's next message (plan §10.10 "A panel action"), held for every turn that
    // follows the turn whose reply was the chat's newest when it was made (`after`; null before the chat's first turn).
    sql: `
CREATE TABLE player_text (
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  message TEXT NOT NULL,
  hash TEXT NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (user, chat, message, hash)
);
CREATE TABLE panel_request (
  user TEXT NOT NULL,
  id TEXT NOT NULL,
  chat TEXT NOT NULL,
  after TEXT,
  what TEXT NOT NULL,
  "on" TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (user, id)
);
CREATE INDEX panel_request_after ON panel_request (user, chat, after);
`,
  },
  {
    version: 6,
    name: "what a comparison of a chat's path found, which turn was told what, and panel requests told by who was told them",
    // `since_found`: one thing a comparison found, as data (`since.ts`), filed under the turn at the head of the chat's path when it
    // was found (`after`; null while no turn is on it). `since_told`: a found thing or a panel request, and a turn it was told to. A
    // panel request is told by who was told it, no longer by the turn noted when it was made, so `panel_request.after` goes.
    sql: `
CREATE TABLE since_found (
  user TEXT NOT NULL,
  id TEXT NOT NULL,
  chat TEXT NOT NULL,
  after TEXT,
  at INTEGER NOT NULL,
  item TEXT NOT NULL,
  PRIMARY KEY (user, id)
);
CREATE INDEX since_found_after ON since_found (user, chat, after);
CREATE TABLE since_told (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  item TEXT NOT NULL,
  PRIMARY KEY (user, turn, item)
);
CREATE INDEX since_told_item ON since_told (user, item);
DROP INDEX panel_request_after;
ALTER TABLE panel_request DROP COLUMN after;
CREATE INDEX panel_request_chat ON panel_request (user, chat, at);
`,
  },
  {
    version: 7,
    name: "each job as RPH last told of it",
    // `turn_job`: a job's view as the harness last told it (`TurnEvents.job`), with its chat and the turn that started it (null for one
    // the user started). When it ended is the store's record of it (`job_end`, an earlier area's table).
    sql: `
CREATE TABLE turn_job (
  user TEXT NOT NULL,
  job TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT,
  view TEXT NOT NULL,
  PRIMARY KEY (user, job)
);
CREATE INDEX turn_job_chat ON turn_job (user, chat);
`,
  },
  {
    version: 8,
    name: "each run's intake by step, its waits for the turn before, and how its turn's folder was written",
    // JSON, as `runs.ts` reads them: `intake` the steps in order, each `{ step, from, to }`; `wait` the waits, each `{ from, to }`;
    // `folder` `{ from, to, error }`. A run kept before has none of them, and each reads as null.
    sql: `
ALTER TABLE turn_run ADD COLUMN intake TEXT;
ALTER TABLE turn_run ADD COLUMN wait TEXT;
ALTER TABLE turn_run ADD COLUMN folder TEXT;
`,
  },
  {
    version: 9,
    name: "RPH's own id for each run",
    // The `run` its trace records and streaming text carry (`runs.ts` `traceRun`). A run kept before has none, and reads as null.
    sql: `
ALTER TABLE turn_run ADD COLUMN trace_run TEXT;
`,
  },
  {
    version: 10,
    name: "the intent record's own time and the thinking of each run, and whether its reply went out before its record",
    // JSON, as `runs.ts` reads them: `intent_time` `{ from, to }`, `thinking` a list of them. A run kept before has neither, and no mark.
    sql: `
ALTER TABLE turn_run ADD COLUMN intent_time TEXT;
ALTER TABLE turn_run ADD COLUMN thinking TEXT;
ALTER TABLE turn_run ADD COLUMN without_intent INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    version: 11,
    name: "what stopped each run where it stood, and whether its reply was the Author's last plain text",
    // `stopped_by` JSON, as `runs.ts` reads it: `{ limit }` or `{ hold }`. A run kept before has neither, and no mark.
    sql: `
ALTER TABLE turn_run ADD COLUMN stopped_by TEXT;
ALTER TABLE turn_run ADD COLUMN last_text INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    version: 12,
    name: "when each run's reply went out whole",
    // `runs.ts` `finished`. A run kept before has none, and reads as one whose reply did not go out whole.
    sql: `
ALTER TABLE turn_run ADD COLUMN finished INTEGER;
`,
  },
  {
    version: 13,
    name: "RPH's job records in a table of their own",
    // `kv.ts` `jobRecords`: each record whole as JSON in `value`, with the columns a page is chosen and ordered by. The records RPH kept
    // before as plain keys (`jobs/all/<id>`) are moved here, so the jobs listed before are listed still. On a new install the store
    // area made `job` already (its migration 16), so this makes nothing and moves what there is.
    sql: `
CREATE TABLE IF NOT EXISTS job (
  user TEXT NOT NULL,
  id TEXT NOT NULL,
  started INTEGER NOT NULL,
  chat TEXT NOT NULL,
  state TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (user, id)
);
CREATE INDEX IF NOT EXISTS job_by_start ON job (user, started DESC, id DESC);
INSERT OR REPLACE INTO job (user, id, started, chat, state, value)
  SELECT user, json_extract(value, '$.id'), json_extract(value, '$.started'), json_extract(value, '$.scope.chat'), json_extract(value, '$.state'), value
  FROM kv
  WHERE substr(key, 1, 9) = 'jobs/all/' AND json_valid(value)
    AND json_type(value, '$.id') = 'text' AND json_type(value, '$.started') IN ('integer', 'real')
    AND json_type(value, '$.scope.chat') = 'text' AND json_type(value, '$.state') = 'text';
DELETE FROM kv WHERE substr(key, 1, 9) = 'jobs/all/' AND EXISTS (SELECT 1 FROM job WHERE job.user = kv.user AND job.id = substr(kv.key, 10));
`,
  },
  {
    version: 14,
    name: "what each run's lead was not given of its prompt and its briefing",
    // JSON, as `runs.ts` reads it: a list of `NotGiven`. A run kept before has none, and reads as one given all.
    sql: `
ALTER TABLE turn_run ADD COLUMN not_given TEXT;
`,
  },
  {
    version: 15,
    name: "the turn a continue's run held what it changed on",
    // A continue's own turn, kept after the run joins the turn Lumiverse's end decided; null for any other run, and for one kept before.
    sql: `
ALTER TABLE turn_run ADD COLUMN held TEXT;
CREATE INDEX turn_run_by_held ON turn_run (user, held) WHERE held IS NOT NULL;
`,
  },
  {
    version: 16,
    name: "what each run spent as a row of its own, and the consents, gap checks and rules fired in tables of their own",
    // `usage`: a run's calls and tokens (RPH's `Usage`) and its `lore_search` and `lore_read` calls, written when the run ends, carried
    // over from `turn_run.usage` (a run kept before counted no lookups). `consent`, `gap_check`, `rule_firing`: each told item whole as
    // RPH gave it (`body`), with its turn, or for a job the user started (no turn), its job; today's `turn_told` rows of those kinds are
    // moved, each with its chat as the store's turn holds it.
    sql: `
CREATE TABLE usage (
  user TEXT NOT NULL,
  run TEXT NOT NULL,
  turn TEXT NOT NULL,
  chat TEXT NOT NULL,
  at INTEGER NOT NULL,
  calls INTEGER NOT NULL,
  input INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  output INTEGER NOT NULL,
  reasoning INTEGER,
  lore_searches INTEGER NOT NULL DEFAULT 0,
  lore_reads INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user, run)
);
CREATE INDEX usage_at ON usage (user, at);
INSERT OR REPLACE INTO usage (user, run, turn, chat, at, calls, input, cache_read, cache_write, output, reasoning)
  SELECT user, id, turn, chat, COALESCE(ended, received), COALESCE(json_extract(usage, '$.calls'), 0), COALESCE(json_extract(usage, '$.input'), 0),
    COALESCE(json_extract(usage, '$.cacheRead'), 0), COALESCE(json_extract(usage, '$.cacheWrite'), 0), COALESCE(json_extract(usage, '$.output'), 0), json_extract(usage, '$.reasoning')
  FROM turn_run WHERE usage IS NOT NULL AND json_valid(usage);
ALTER TABLE turn_run DROP COLUMN usage;
CREATE TABLE consent (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT,
  job TEXT,
  id TEXT NOT NULL,
  topic TEXT NOT NULL,
  body TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX consent_turn ON consent (user, turn);
CREATE INDEX consent_job ON consent (user, job) WHERE job IS NOT NULL;
CREATE TABLE gap_check (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT,
  job TEXT,
  id TEXT NOT NULL,
  topic TEXT NOT NULL,
  body TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX gap_check_turn ON gap_check (user, turn);
CREATE INDEX gap_check_job ON gap_check (user, job) WHERE job IS NOT NULL;
CREATE TABLE rule_firing (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT,
  job TEXT,
  rule TEXT NOT NULL,
  body TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX rule_firing_turn ON rule_firing (user, turn);
CREATE INDEX rule_firing_job ON rule_firing (user, job) WHERE job IS NOT NULL;
INSERT INTO consent (user, chat, turn, job, id, topic, body, at)
  SELECT t.user, COALESCE((SELECT chat FROM turn s WHERE s.user = t.user AND s.id = t.turn), ''), t.turn, json_extract(t.body, '$.by.job'),
    COALESCE(json_extract(t.body, '$.id'), ''), COALESCE(json_extract(t.body, '$.topic'), ''), t.body, t.at
  FROM turn_told t WHERE t.kind = 'consent' AND json_valid(t.body) ORDER BY t.id;
INSERT INTO gap_check (user, chat, turn, job, id, topic, body, at)
  SELECT t.user, COALESCE((SELECT chat FROM turn s WHERE s.user = t.user AND s.id = t.turn), ''), t.turn, json_extract(t.body, '$.by.job'),
    COALESCE(json_extract(t.body, '$.id'), ''), COALESCE(json_extract(t.body, '$.topic'), ''), t.body, t.at
  FROM turn_told t WHERE t.kind = 'gap-check' AND json_valid(t.body) ORDER BY t.id;
INSERT INTO rule_firing (user, chat, turn, job, rule, body, at)
  SELECT t.user, COALESCE((SELECT chat FROM turn s WHERE s.user = t.user AND s.id = t.turn), ''), t.turn, json_extract(t.body, '$.agent.job'),
    COALESCE(json_extract(t.body, '$.rule'), ''), t.body, t.at
  FROM turn_told t WHERE t.kind = 'rule' AND json_valid(t.body) ORDER BY t.id;
DELETE FROM turn_told WHERE kind IN ('consent', 'gap-check', 'rule') AND json_valid(body);
`,
  },
  {
    version: 17,
    name: "what you ask for beside your words, kept with the turn that answered it",
    // `request` (App. B, `requests.ts`): what was asked as JSON (`asked`), whether it was played now and as which message, the turn it
    // is kept with (null while it waits). Today's panel requests come over as panel taps for the next message: one some turn was told,
    // kept with the first turn still standing that was told it; the rest wait. The old table, and the request rows of `since_told`, go.
    sql: `
CREATE TABLE request (
  user TEXT NOT NULL,
  id TEXT NOT NULL,
  chat TEXT NOT NULL,
  kind TEXT NOT NULL,
  asked TEXT NOT NULL,
  played INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  turn TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (user, id)
);
CREATE INDEX request_chat ON request (user, chat, at);
CREATE INDEX request_turn ON request (user, turn) WHERE turn IS NOT NULL;
INSERT INTO request (user, id, chat, kind, asked, played, message, turn, at)
  SELECT p.user, p.id, p.chat, 'panel', json_object('action', NULL, 'values', json_object(), 'from', 'panel', 'what', p.what, 'on', p."on"), 0, NULL,
    (SELECT s.turn FROM since_told s JOIN turn t ON t.user = s.user AND t.id = s.turn WHERE s.user = p.user AND s.item = p.id AND t.status <> 'dropped' ORDER BY t.rowid LIMIT 1),
    p.at
  FROM panel_request p ORDER BY p.at, p.rowid;
DELETE FROM since_told WHERE EXISTS (SELECT 1 FROM panel_request p WHERE p.user = since_told.user AND p.id = since_told.item);
DROP TABLE panel_request;
`,
  },
  {
    version: 18,
    name: "the marks a turn carries apart from its run's status",
    // `turn_mark` (`marks.ts`): interrupted, saved otherwise, standing on an edited or inserted message of the player's (`message`, ''
    // for a mark that names none). The saved-otherwise mark is set for each turn whose latest reply run kept a saved text.
    sql: `
CREATE TABLE turn_mark (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  kind TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL,
  PRIMARY KEY (user, turn, kind, message)
);
INSERT OR IGNORE INTO turn_mark (user, turn, kind, message, at)
  SELECT user, turn, 'saved-otherwise', '', COALESCE(settled, ended, received) FROM turn_run WHERE saved IS NOT NULL;
`,
  },
  {
    version: 19,
    name: "no copy of your messages",
    // `player_text` goes (plan §4.2, Y15): the text of a message he edits is the one kept with the request of the turn that answered it.
    sql: `
DROP TABLE player_text;
`,
  },
  {
    version: 20,
    name: "a job's whole record in one table",
    // `turn_job` goes: the turn that started each job, and its view where RPE held no record of it, are carried into `job` (the store
    // area's, which holds when each ended too), so the Jobs page, the briefing and the placement of a job's changes read one record.
    sql: `
INSERT INTO job (user, id, started, chat, turn, state, value)
  SELECT user, job, json_extract(view, '$.started'), chat, turn, json_extract(view, '$.state'), view FROM turn_job WHERE true
  ON CONFLICT (user, id) DO UPDATE SET turn = excluded.turn, started = COALESCE(job.started, excluded.started), chat = COALESCE(job.chat, excluded.chat),
    state = COALESCE(job.state, excluded.state), value = COALESCE(job.value, excluded.value);
DROP TABLE turn_job;
`,
  },
  {
    version: 21,
    name: "the questions you are asked before a write goes ahead, and the cards of the turns carried in",
    // `approval`: a call held for his word under a lane set to Confirm (plan §6.8): who asked, which call of which tool, the lane and its
    // arguments, when it was asked, and where it stands (`waiting`, `answered`, or `taken_down` when the turn stopped or RPE restarted);
    // his answer is kept as he gave it. Of a turn or of a job (one of the two is set).
    // `chip`: a card, a chip or an approval of the turns carried in from the earlier engine (marked `import`), as it was, for the card
    // route to show beside the changes the store holds.
    sql: `
CREATE TABLE approval (
  user TEXT NOT NULL,
  id TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT,
  job TEXT,
  agent TEXT NOT NULL,
  call TEXT NOT NULL,
  tool TEXT NOT NULL,
  lane TEXT NOT NULL,
  args TEXT NOT NULL,
  asked INTEGER NOT NULL,
  state TEXT NOT NULL,
  answer TEXT,
  answered INTEGER,
  PRIMARY KEY (user, id)
);
CREATE INDEX approval_turn ON approval (user, chat, turn);
CREATE TABLE chip (
  user TEXT NOT NULL,
  id TEXT NOT NULL,
  chat TEXT NOT NULL,
  turn TEXT,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  at INTEGER NOT NULL,
  source TEXT NOT NULL,
  PRIMARY KEY (user, id)
);
CREATE INDEX chip_turn ON chip (user, chat, turn);
`,
  },
  {
    version: 22,
    name: "the session measurement's reports",
    // `measurement`: one report of the session measurement (`session-routes.ts`), as one JSON text, by its id and when it was made.
    sql: `
CREATE TABLE measurement (user TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, report TEXT NOT NULL, PRIMARY KEY (user, id));
CREATE INDEX measurement_at ON measurement (user, at);
`,
  },
  {
    version: 23,
    name: "a continue's own intent record",
    // `turn_run.intent_record`: the intent record a continue's run made, kept with the run (R-192 (e)): one that comes after its held
    // turn joined the turn it extended is kept too, and never over that turn's own.
    sql: `
ALTER TABLE turn_run ADD COLUMN intent_record TEXT;
`,
  },
  {
    version: 24,
    name: "whether a press a turn was told was carried out, and whether you dropped it",
    // `request.answered`: an `act` of the request's action reached the engine in the turn it is kept with (carried out, or refused with
    // the world's reason); `request.dropped`: he dropped one his turn did not carry out, so it is no longer shown as waiting on him.
    sql: `
ALTER TABLE request ADD COLUMN answered INTEGER NOT NULL DEFAULT 0;
ALTER TABLE request ADD COLUMN dropped INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    version: 25,
    name: "each turn a request was told, and whether that turn answered it",
    // A request is told to the turn that answers its message and to each swipe of it, and each attempt plays the world afresh: whether
    // an `act` answered it is kept for each turn told it (`request_told`), not once on the request (24's `answered`, dropped here).
    sql: `
CREATE TABLE request_told (
  user TEXT NOT NULL,
  request TEXT NOT NULL,
  turn TEXT NOT NULL,
  answered INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user, request, turn)
);
CREATE INDEX request_told_turn ON request_told (user, turn);
ALTER TABLE request DROP COLUMN answered;
`,
  },
  {
    version: 26,
    name: "each model call as a row of its own, and what each agent was handed",
    // `call` (`usage.ts`): one row for each model call, written as its end comes down RPH's trace. Whose it was: its run, by RPH's own
    // id for it (a job's run is the job's id), its agent's handle and definition, whom it plays, the job it worked for. Where its run
    // played, as its records' scope named it: its chat (none for a job of no chat) and its turn (a continue's own held turn; none for a
    // job of no turn). What it was for (`operation`, `purpose`) and on what (model, connection, the provider's API, effort). When its
    // request went out and its answer ended, and the milliseconds since its agent's last request ended. Its tokens as RPH counts them
    // (`input` holds what was read from and written to the cache). Its request by part and what it asked of the provider's cache, as
    // JSON as the trace gives them, null where its record gave none. How it stopped, and its failure. Keyed by its run, its agent, its
    // number and when it went out: a save before a compaction numbers its calls from 1 again under the agent's own handle.
    // `agent_sent`: one row for each item an agent was handed as it started, in the order given: its name, its size in tokens, and who
    // chose it. Neither table is tied to a turn the store holds: a row stays when its turn is swiped away or deleted. The run's own
    // `usage` row stays as it is. Nothing kept before is changed: these two tables are made, and no row of any other is touched.
    sql: `
CREATE TABLE call (
  user TEXT NOT NULL,
  run TEXT NOT NULL,
  agent TEXT NOT NULL,
  n INTEGER NOT NULL,
  started INTEGER NOT NULL,
  ended INTEGER NOT NULL,
  chat TEXT,
  turn TEXT,
  job TEXT,
  definition TEXT NOT NULL,
  plays TEXT,
  operation TEXT,
  purpose TEXT,
  model TEXT NOT NULL,
  connection TEXT NOT NULL,
  api TEXT,
  effort TEXT,
  since_last INTEGER,
  input INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  output INTEGER NOT NULL,
  reasoning INTEGER,
  parts TEXT,
  cache TEXT,
  stop TEXT NOT NULL,
  error TEXT,
  PRIMARY KEY (user, run, agent, n, started)
);
CREATE INDEX call_started ON call (user, started);
CREATE INDEX call_chat ON call (user, chat, started);
CREATE INDEX call_turn ON call (user, turn) WHERE turn IS NOT NULL;
CREATE TABLE agent_sent (
  user TEXT NOT NULL,
  run TEXT NOT NULL,
  agent TEXT NOT NULL,
  started INTEGER NOT NULL,
  ord INTEGER NOT NULL,
  chat TEXT,
  turn TEXT,
  job TEXT,
  definition TEXT NOT NULL,
  name TEXT NOT NULL,
  tokens INTEGER NOT NULL,
  chosen TEXT NOT NULL,
  PRIMARY KEY (user, run, agent, started, ord)
);
CREATE INDEX agent_sent_started ON agent_sent (user, started);
CREATE INDEX agent_sent_turn ON agent_sent (user, turn) WHERE turn IS NOT NULL;
`,
  },
  {
    version: 27,
    name: "the Assistant's threads and what their tools changed",
    // `talk` (`talk.ts`): each thread RPE opened for the Assistant, by the session id it minted, with the chat it is of (null for one
    // of no chat, kept at the user's level) and when it opened: RPH keeps the thread itself by its chat and session, and a page names
    // a thread by its id alone. `talk_change`: each change of the store a tool call in a thread made (its receipt's ids), with the tool
    // and the call, so the thread's Undo undoes what that thread made and nothing else.
    sql: `
CREATE TABLE talk (
  user TEXT NOT NULL,
  id TEXT NOT NULL,
  chat TEXT,
  opened INTEGER NOT NULL,
  PRIMARY KEY (user, id)
);
CREATE TABLE talk_change (
  user TEXT NOT NULL,
  talk TEXT NOT NULL,
  change INTEGER NOT NULL,
  tool TEXT NOT NULL,
  call TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user, talk, change)
);
`,
  },
  {
    version: 28,
    name: "the spoiler gate of each job of his own",
    // `own_job` (`own-jobs.ts`): each job he started himself, by its session, with its id, the spoiler gate its start chose (1 open, 0
    // shut) and when RPE kept it, so the Assistant's gated reads and the view `talk:gate` answer the job by its own gate, after a
    // restart too. What such a job's tools changed is kept in `talk_change` by the job's session, as a thread's is by its own.
    sql: `
CREATE TABLE own_job (
  user TEXT NOT NULL,
  session TEXT NOT NULL,
  job TEXT NOT NULL,
  gate INTEGER NOT NULL,
  started INTEGER NOT NULL,
  PRIMARY KEY (user, session)
);
CREATE INDEX own_job_job ON own_job (user, job);
`,
  },
  {
    version: 29,
    name: "the turns that stopped before they finished and can be gone on with",
    // `turn_halted` (`resume.ts`): a turn that stopped before it finished and that RPH answers can be gone on with, one row by turn
    // while it stands: the run that stopped, its session, the message its generation wrote, the cause, when, and the Assistant's job
    // that tried it first. `turn_run.lv_connection`: the Lumiverse connection a run's generation came on, which a resume asks again.
    // A run kept before has none, and its turn is gone on with on the chat's own connection.
    sql: `
ALTER TABLE turn_run ADD COLUMN lv_connection TEXT;
CREATE TABLE turn_halted (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  chat TEXT NOT NULL,
  run TEXT NOT NULL,
  session TEXT NOT NULL,
  message TEXT,
  cause TEXT NOT NULL,
  at INTEGER NOT NULL,
  tried TEXT,
  PRIMARY KEY (user, turn)
);
CREATE INDEX turn_halted_chat ON turn_halted (user, chat, at);
`,
  },
  {
    version: 30,
    name: "the revisions of past turns he asked for",
    // `turn_revision` (`revisions.ts`): each revision of a past turn he asked for through the Assistant, by its id: its chat, the attempt
    // begun for it (`turn`, of kind `revise`), the turn it revises, what he asked, where it stands (`running`, then `applied`, `paste`,
    // `failed` or `discarded`), the text the attempt wrote, and its report as one JSON text (what no longer applies, the turns after it
    // applied again, the sessions told, the swipe, the error), with when it began and when it last came to an end. A table is made and no
    // row of any other is touched.
    sql: `
CREATE TABLE turn_revision (
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  id TEXT NOT NULL,
  turn TEXT NOT NULL,
  revises TEXT NOT NULL,
  asked TEXT NOT NULL,
  status TEXT NOT NULL,
  text TEXT,
  report TEXT,
  created INTEGER NOT NULL,
  ended INTEGER,
  PRIMARY KEY (user, id)
);
CREATE INDEX turn_revision_chat ON turn_revision (user, chat, created);
CREATE INDEX turn_revision_turn ON turn_revision (user, turn);
`,
  },
  {
    version: 31,
    name: "each turn's ledger: its message, pieces, calls, speech, reply parts, hours, spots and work owed",
    // `turn_ledger` (`ledger.ts`, patch 4.01 §4.1, §5.1, task 4.56): one header row per turn holding the message and how the host sent
    // it, and when its reply went out. `turn_ledger_piece`: every piece of work tagged with the turn, keyed by `(user, run, agent)`, so
    // a run ended by a kill keeps its own id beside later runs of the turn. `turn_ledger_call`: each model call's end counted once by
    // `(user, run, agent, call)` across kills, keeping reported cost apart from estimates. `turn_ledger_speech`: what was said between
    // sessions. `turn_ledger_part`: each part of the reply, its beats, writer, release time, ending words and user-character play.
    // `turn_ledger_meta`: per-beat hours and per-beat/table spots (seams for 4.65 and 4.68). `turn_ledger_owed` and
    // `turn_ledger_owed_close`: what is owed after a reply goes out, and each closure tagged with the closing piece's turn so that a
    // closing turn leaving the chat's path opens the item again. Promises are read from the store record and held nowhere here.
    sql: `
CREATE TABLE turn_ledger (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  chat TEXT NOT NULL,
  session TEXT NOT NULL,
  message TEXT NOT NULL,
  released_at INTEGER,
  created INTEGER NOT NULL,
  PRIMARY KEY (user, turn)
);
CREATE INDEX turn_ledger_chat ON turn_ledger (user, chat, created);
CREATE TABLE turn_ledger_piece (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  id TEXT NOT NULL,
  run TEXT NOT NULL,
  agent TEXT NOT NULL,
  definition TEXT NOT NULL,
  key TEXT,
  plays TEXT,
  operation TEXT,
  purpose TEXT,
  job TEXT,
  owed INTEGER NOT NULL DEFAULT 0,
  woken_by TEXT,
  window TEXT,
  state TEXT NOT NULL,
  waiting_on TEXT NOT NULL DEFAULT '[]',
  started INTEGER NOT NULL,
  ended INTEGER,
  error TEXT,
  listed_turns TEXT,
  PRIMARY KEY (user, run, agent)
);
CREATE INDEX turn_ledger_piece_turn ON turn_ledger_piece (user, turn, started);
CREATE INDEX turn_ledger_piece_id ON turn_ledger_piece (user, turn, id);
CREATE TABLE turn_ledger_call (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  run TEXT NOT NULL,
  agent TEXT NOT NULL,
  call INTEGER NOT NULL,
  calls INTEGER NOT NULL DEFAULT 1,
  input INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  reasoning INTEGER,
  image_output INTEGER,
  cost TEXT,
  estimated TEXT,
  cut_short INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL,
  PRIMARY KEY (user, run, agent, call)
);
CREATE INDEX turn_ledger_call_turn ON turn_ledger_call (user, turn);
CREATE TABLE turn_ledger_speech (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  run TEXT NOT NULL,
  "from" TEXT NOT NULL,
  "to" TEXT NOT NULL,
  is_window INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL,
  wait INTEGER NOT NULL DEFAULT 0,
  wake INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL
);
CREATE INDEX turn_ledger_speech_turn ON turn_ledger_speech (user, turn, seq);
CREATE TABLE turn_ledger_part (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  part TEXT NOT NULL,
  ord INTEGER NOT NULL,
  by_ref TEXT,
  beats TEXT NOT NULL DEFAULT '[]',
  released_at INTEGER,
  length INTEGER NOT NULL DEFAULT 0,
  writer_words TEXT,
  played_for_user TEXT,
  PRIMARY KEY (user, turn, part)
);
CREATE INDEX turn_ledger_part_turn ON turn_ledger_part (user, turn, ord);
CREATE TABLE turn_ledger_meta (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  extra TEXT,
  PRIMARY KEY (user, turn, kind, key)
);
CREATE TABLE turn_ledger_owed (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  chat TEXT NOT NULL,
  item TEXT NOT NULL,
  lane TEXT NOT NULL,
  person TEXT,
  created INTEGER NOT NULL,
  PRIMARY KEY (user, turn, item)
);
CREATE INDEX turn_ledger_owed_chat ON turn_ledger_owed (user, chat, lane);
CREATE TABLE turn_ledger_owed_close (
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  item TEXT NOT NULL,
  closing_turn TEXT NOT NULL,
  closing_piece TEXT NOT NULL,
  closing_run TEXT NOT NULL,
  closing_agent TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (user, turn, item, closing_turn)
);
CREATE INDEX turn_ledger_owed_close_by ON turn_ledger_owed_close (user, closing_turn);
`,
  },
  {
    version: 32,
    name: "call-and-usage-money",
    // Adds call and usage money/breakdown fields and deduplicates calls by (user, run, agent, n, is_save).
    sql: `
ALTER TABLE call ADD COLUMN image_output INTEGER NOT NULL DEFAULT 0;
ALTER TABLE call ADD COLUMN cost TEXT;
ALTER TABLE call ADD COLUMN cost_known INTEGER NOT NULL DEFAULT 0;
ALTER TABLE call ADD COLUMN parts_spent TEXT;
ALTER TABLE call ADD COLUMN answer_cost REAL;
ALTER TABLE call ADD COLUMN cut_short INTEGER NOT NULL DEFAULT 0;
ALTER TABLE call ADD COLUMN estimated TEXT;
ALTER TABLE call ADD COLUMN is_save INTEGER NOT NULL DEFAULT 0;

DELETE FROM call
WHERE rowid NOT IN (
  SELECT MIN(rowid)
  FROM call
  GROUP BY user, run, agent, n, is_save
);

CREATE UNIQUE INDEX call_dedup ON call (user, run, agent, n, is_save);

ALTER TABLE usage ADD COLUMN image_output INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage ADD COLUMN cost TEXT;
ALTER TABLE usage ADD COLUMN estimated TEXT;
ALTER TABLE usage ADD COLUMN cost_known INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    version: 33,
    name: "places built further, left, or held for an active turn",
    // `world_build_further` (`build-further.ts`, patch 4.01 §8.2, task 4.70 (b), (d)): tracks each place's
    // build-further state per chat (`held` waiting for an active turn's reply, `running`, `built`, or `left`).
    sql: `
CREATE TABLE world_build_further (
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  place_ref TEXT NOT NULL,
  place_id TEXT NOT NULL,
  place_name TEXT NOT NULL,
  status TEXT NOT NULL,
  job TEXT,
  held_for_turn TEXT,
  pressed INTEGER NOT NULL DEFAULT 0,
  why TEXT,
  updated INTEGER NOT NULL,
  PRIMARY KEY (user, chat, place_ref)
);
CREATE INDEX world_build_further_chat ON world_build_further (user, chat, status);
`,
  },
  {
    version: 34,
    name: "Assistant change invocation links",
    sql: `
ALTER TABLE talk_change ADD COLUMN invocation TEXT;
ALTER TABLE talk_change ADD COLUMN target TEXT;
CREATE INDEX talk_change_call ON talk_change (user, talk, call, invocation, at, change);
CREATE INDEX talk_change_origin ON talk_change (user, change, talk);
`,
  },
  EVIDENCE_STEP,
  { version: 36, name: "Retired migration", sql: "SELECT 1;" },
  DEPENDENCY_STEP,
  {
    version: 38,
    name: "job_by_state",
    sql: "CREATE INDEX job_by_state ON job(user,state);",
  },
  TRACE_STEP,
  { version: 40, name: "Retired migration", sql: "SELECT 1;" },
  {
    version: 41,
    name: "job_by_chat",
    sql: "CREATE INDEX job_by_chat ON job(user,chat);",
  },
  {
    version: 42,
    name: "approval_by_job",
    sql: "CREATE INDEX approval_by_job ON approval(user,chat,turn,job,state);",
  },
  { version: 43, name: "Retired migration", sql: "SELECT 1;" },
  {
    version: 44,
    name: "talk_by_opening",
    sql: "CREATE INDEX talk_by_opening ON talk(user,chat,opened DESC,id);",
  },
];
