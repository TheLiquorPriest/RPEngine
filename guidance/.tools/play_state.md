---
description: play_state as the model is told it - what the tool does, and what each of its arguments is.
doing: reading the chat's play state
arguments:
  turn: "A turn's id: the state as it stood at that turn; left out, at the chat's head."
  at: "A JSON pointer into the state view: \"\" for an outline of the whole, \"/hud\" for one part; a token on a list is an index. In a key, ~1 stands for / and ~0 for ~."
  offset: "For a value longer than one answer holds: where in its JSON text to read from, as the outline says."
---
Reads the chat's state view as the Play page is sent it, at a JSON pointer, as an outline where a part is long: /hud (the clock, the place, the weather, the cash, and its ✎ fixes at /hud/fixes), /scene (who is present), /chips, /palette (the actions at /palette/entries, each with its options and their params, and the timelapse at /palette/timelapse), /controls (the realism, the time controls and the checks the chat plays by), /panels (each pack's panel, by key), /currency and /status. It is only what the player can know: it never shows what is kept from them. Nothing is changed.
