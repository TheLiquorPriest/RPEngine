import type { TableStep } from "./tables";

// Preserve historical rowids (including the ordering of simultaneous pieces).
// The empty scope is reserved for rows from before protected delivery.
export const TRACE_STEP: TableStep = {
  version: 39,
  name: "scoped trace accounting and terminal projections",
  sql: `
ALTER TABLE call RENAME TO call_before_scope;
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
  image_output INTEGER NOT NULL DEFAULT 0,
  cost TEXT,
  cost_known INTEGER NOT NULL DEFAULT 0,
  parts_spent TEXT,
  answer_cost REAL,
  cut_short INTEGER NOT NULL DEFAULT 0,
  estimated TEXT,
  is_save INTEGER NOT NULL DEFAULT 0,
  trace_scope TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user, run, agent, n, started, trace_scope)
);
INSERT INTO call (rowid, user, run, agent, n, started, ended, chat, turn, job, definition, plays, operation, purpose, model, connection, api, effort, since_last, input, cache_read, cache_write, output, reasoning, parts, cache, stop, error, image_output, cost, cost_known, parts_spent, answer_cost, cut_short, estimated, is_save)
  SELECT rowid, user, run, agent, n, started, ended, chat, turn, job, definition, plays, operation, purpose, model, connection, api, effort, since_last, input, cache_read, cache_write, output, reasoning, parts, cache, stop, error, image_output, cost, cost_known, parts_spent, answer_cost, cut_short, estimated, is_save FROM call_before_scope;
DROP TABLE call_before_scope;
CREATE INDEX call_started ON call (user, started);
CREATE INDEX call_chat ON call (user, chat, started);
CREATE INDEX call_turn ON call (user, turn) WHERE turn IS NOT NULL;
CREATE UNIQUE INDEX call_dedup ON call (user, run, agent, n, is_save, trace_scope);

ALTER TABLE agent_sent RENAME TO agent_sent_before_scope;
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
  trace_scope TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user, run, agent, started, ord, trace_scope)
);
INSERT INTO agent_sent (rowid, user, run, agent, started, ord, chat, turn, job, definition, name, tokens, chosen)
  SELECT rowid, user, run, agent, started, ord, chat, turn, job, definition, name, tokens, chosen FROM agent_sent_before_scope;
DROP TABLE agent_sent_before_scope;
CREATE INDEX agent_sent_started ON agent_sent (user, started);
CREATE INDEX agent_sent_turn ON agent_sent (user, turn) WHERE turn IS NOT NULL;

ALTER TABLE turn_ledger_piece RENAME TO turn_ledger_piece_before_scope;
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
  trace_scope TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user, run, agent, trace_scope)
);
INSERT INTO turn_ledger_piece (rowid, user, turn, id, run, agent, definition, key, plays, operation, purpose, job, owed, woken_by, window, state, waiting_on, started, ended, error, listed_turns)
  SELECT rowid, user, turn, id, run, agent, definition, key, plays, operation, purpose, job, owed, woken_by, window, state, waiting_on, started, ended, error, listed_turns FROM turn_ledger_piece_before_scope;
DROP TABLE turn_ledger_piece_before_scope;
CREATE INDEX turn_ledger_piece_turn ON turn_ledger_piece (user, turn, started);
CREATE INDEX turn_ledger_piece_id ON turn_ledger_piece (user, turn, id);

ALTER TABLE turn_ledger_call RENAME TO turn_ledger_call_before_scope;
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
  trace_scope TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user, run, agent, call, trace_scope)
);
INSERT INTO turn_ledger_call (rowid, user, turn, run, agent, call, calls, input, cache_read, cache_write, output, reasoning, image_output, cost, estimated, cut_short, ms, at)
  SELECT rowid, user, turn, run, agent, call, calls, input, cache_read, cache_write, output, reasoning, image_output, cost, estimated, cut_short, ms, at FROM turn_ledger_call_before_scope;
DROP TABLE turn_ledger_call_before_scope;
CREATE INDEX turn_ledger_call_turn ON turn_ledger_call (user, turn);

ALTER TABLE turn_ledger_speech ADD COLUMN trace_scope TEXT NOT NULL DEFAULT '';
ALTER TABLE turn_ledger_speech ADD COLUMN source_seq INTEGER;
CREATE UNIQUE INDEX turn_ledger_speech_source ON turn_ledger_speech (user, run, trace_scope, source_seq)
  WHERE trace_scope <> '';

CREATE TABLE trace_projection (
  user TEXT NOT NULL,
  trace_scope TEXT NOT NULL,
  run TEXT NOT NULL,
  through INTEGER NOT NULL,
  PRIMARY KEY (user, trace_scope, run)
);
`,
};
