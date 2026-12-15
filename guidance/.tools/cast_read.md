---
description: cast_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading the cast
arguments:
  who: "A character by name or id, to read its whole record; left out, the cast: every character the chat knows, with what each holds."
  turn: "A turn's id: the cast as it stood at that turn; left out, at the chat's newest."
  part: "With a character: read this list further back (growth, mind, memories, relationships, knowledge, history, perceptions or files); left out, every list, each bounded by the setting cast.queryItems."
  skip: "How many of a list's newest entries to pass over; 0 when left out."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads the Cast page as the user sees it: with no character, who is in the cast and what each holds (counts of what each keeps, how large a part each plays, who it is in the world, what waits for its own agent); with one, everything on its record by kind, the base as it stands with the accepted growth laid over it, each bound source read live and marked against the base, its casting and its game side, and for every entry the turn that wrote it, who wrote it, and whether it is struck. This is the user's page, not an agent's view: nothing is cut by what a character knows or by its casting. What is longer than one answer holds comes as an outline, to read further into with `at`, `part` and `skip`, or in pieces with `offset`. An entry's id here is what cast_strike takes. On the current record, a mind entry or memory you can reword also carries a rev. Use the character's id, the entry's id and that rev together for cast_reword.
