---
description: level_systems as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a level's typed systems
arguments:
  ref: "The level, by its tree ref (`world`, `place:<id>`, `entity:<id>`) or a bare id."
  turn: "A turn's id: the systems as they stood at that turn; left out, at the chat's head."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads the World page's systems of a level: each game system that keeps something there as that system keeps it (accounts with their postings and balance, a thing's facts, a group's members, the calendar, the weather, vehicles, fights, sheets), each row with how exact and how sure it is where a change recorded it, and whether it is out of the player's sight. It holds everything, secrets included, so keep to what the player's character knows while the spoiler gate is shut. It changes nothing.
