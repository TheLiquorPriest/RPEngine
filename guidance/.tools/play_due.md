---
description: play_due as the model is told it - what the tool does, and what each of its arguments is.
doing: reading what a turn's time brought due
arguments:
  turn: "A turn's id; left out, the chat's newest turn."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads what a turn's time brought due, each thing with what the turn recorded for it, as the Play page's due list shows it. It looks back at a turn; what falls due ahead is read with world_query's `due`. It changes nothing.
