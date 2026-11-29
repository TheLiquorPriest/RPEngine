---
description: migration_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading the Migration page
arguments:
  what: "What to read: summary (the last real run and the rehearsal in brief, the folders a rehearsal reads, the backup, what waits on the user, the swap's steps), going_back (its steps, the permissions, what the previous build put in Lumiverse and the books of it that can be removed), rows, chats, items and differences (a page of a report's), chat (one chat of a report in full), text (a report's printed text), file (a report whole), failure (why a run could not carry a chat), carried (a migrated chat's carried turns) or carried_turn (what the old engine recorded on one carried reply)."
  report: "Which report: run (the last real run's, the default) or rehearsal (the page's own, held in memory since RPE started). For rows, chats, chat, differences, items, text and file."
  chat: "The chat's id, for chat, differences, failure, carried and carried_turn."
  turn: "The turn's id, for carried_turn."
  row: "One row's id (`none` for what was found and not classified), to keep only its things; for items."
  q: "Words to keep only the chats whose name or id holds them (chats), or the things whose place, path, row or note holds them (items)."
  after: "For a list: the key of the last item of the page before, as the answer's `next` gave it; left out, the first page."
  limit: "For a list: how many items the page holds; the setting migration.page when left out, and at most migration.maxPage."
  from: "For carried: how many carried turns to pass over; none when left out."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads the Migration page, the account of the move from the previous build to RPE, as the page reads it: the summary, going back as it stands, and, for the last real run's report or the rehearsal's, its rows, chats, things found, a chat's differences from today's fold, its printed text and the report whole; a chat's failure record; and a migrated chat's carried turns with what the old engine recorded of each reply. Lists come a page at a time: the answer gives `next`, to name as `after` to read on. It changes nothing; migration_rehearse makes a rehearsal to read, and the page's presses are the other tools of this family.
