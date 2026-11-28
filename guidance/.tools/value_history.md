---
description: value_history as the model is told it - what the tool does, and what each of its arguments is.
doing: reading the history of one value
arguments:
  ref: "The level, by its tree ref (`entity:<id>`, `place:<id>`, `world`, `track:<id>`, an area's own ref)."
  part: "The part of it: a field's or relation's name, `posted` for a balance, `stage` for a quest's stage, a fact's key, a world value's key, an area item's part."
  turn: "Read the path up to this turn; the chat's head when left out."
  limit: "The most changes on the page; all of them when left out."
  cursor: "Where the page starts: the `next` of the page before."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads the World page's history of one value by turn: every change along the chat's path, at its head or up to a turn, that wrote the part asked for of the level asked for, newest first, a page at a time; each with its turn, lane, who made it, its marks and reports, and for a fact the later exact record that settled it. It holds everything, secrets included, so keep to what the player's character knows while the spoiler gate is shut. It changes nothing.
