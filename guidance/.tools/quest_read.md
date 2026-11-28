---
description: quest_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a quest
arguments:
  quest: "The quest, by its id or its name."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads one quest in full as the Quests page shows it: its record, and every write made to it in the order made (who moved it, on which turn, and what the world's tracks did). What is longer than one answer holds comes as an outline, to read further into with `at`, or in pieces with `offset`.
