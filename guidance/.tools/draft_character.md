---
description: draft_character as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a character of a world's draft
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  entity: "The character's id."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads a character of the world's draft as its own model, as Build's Character page does. It changes nothing; the character is edited with world_draft_edit.
