---
description: migration_rehearse as the model is told it - what the tool does, and what each of its arguments is.
doing: starting a rehearsal of the migration
arguments:
  lumiverse: "Lumiverse's data folder (the one holding lumiverse.db); left out, the folder the page's summary gives."
  runtime: "The previous build's two folders as {configDir, dataDir}, or null where this server runs none; left out, the folders the page's summary gives."
---
Starts a rehearsal over the previous build's data, read-only, as `rpe migrate --rehearse` reads it, and answers its report in brief once read; the running RPE holds the report in memory beside the last real run's (migration_read reads it a page at a time), and nothing of it is written, RPE's database included. A rehearsal under way is refused. It writes nothing and calls no model.
