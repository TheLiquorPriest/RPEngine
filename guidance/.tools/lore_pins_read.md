---
description: lore_pins_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading lore pins
arguments:
  world: "A world's id: the pins of its draft."
  chat: "A chat's id: the pins of the revision it plays. Left out with no world, this thread's chat."
---
Reads every pin of a world's draft (with `world`) or of the revision a chat plays (with `chat`), as they stand now: by character, by place and by step, each with its entry's or book's title, where it comes from, and whether it reads. Nothing is changed.
