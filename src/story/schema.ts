// The story record's table (plan §8.1, Appendix B "Story"), the application's `story` area. Every
// write the story lane takes is one row, tied to the turn that wrote it. A reading takes the rows of
// the turns on its path, so a swipe or a delete takes a turn's writes off the path with the turn,
// and showing that swipe again brings them back. A later write never changes a row: an item's
// history is its rows, in the order of the path. Then the record of the messages RPE hid in
// Lumiverse (plan 3.2.1 item 11, `hide/record.ts`), added by a step of its own: forward only, in one
// transaction, after the copy the runner takes before a new build's first migration.

import type { Migration } from "../app";

export const STORY_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "the story record",
    sql: `
CREATE TABLE story_entry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user TEXT NOT NULL,
  turn TEXT NOT NULL,
  ord INTEGER NOT NULL,
  part TEXT NOT NULL,
  item TEXT NOT NULL,
  value TEXT NOT NULL,
  by TEXT,
  agent TEXT,
  job TEXT,
  created INTEGER NOT NULL
);
CREATE INDEX story_entry_turn ON story_entry (user, turn, ord);
`,
  },
  {
    version: 2,
    name: "the messages RPE hid in Lumiverse",
    sql: `
CREATE TABLE story_hidden (
  user TEXT NOT NULL,
  chat TEXT NOT NULL,
  message TEXT NOT NULL,
  hidden_at INTEGER NOT NULL,
  turn TEXT,
  landed_at INTEGER,
  released_at INTEGER,
  PRIMARY KEY (user, chat, message)
);
`,
  },
];
