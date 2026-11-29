---
description: chat_between as the model is told it - what the tool does, and what each of its arguments is.
doing: reading what changed between two turns
arguments:
  from: "One turn on the chat's path."
  to: "The other turn on the chat's path; the chat's head when left out."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads the World page's Between: every change after the earlier of two turns, through the later (with no `to`, through the chat's head, the user's edits since the newest turn and the jobs ended since among them), the turns' own and what was placed before each, grouped by the level of the world each is about, with whether it applies at the later and the parts it wrote. It holds everything, secrets included, so keep to what the player's character knows while the spoiler gate is shut. It changes nothing.
