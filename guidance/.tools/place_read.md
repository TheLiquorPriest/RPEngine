---
description: place_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a place
arguments:
  place: "The place, by its id or its name."
  turn: "A turn's id: the place as it stood at that turn; left out, at the chat's newest."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads one place as the Places page shows it, in its nine parts: its sources (the lore entries bound to it, read live in Lumiverse) and its base, what the story changed there since, its features, who and what is here, its ways to other places, its access and state, its history, and who knows of it. What is longer than one answer holds comes as an outline, to read further into with `at`, or in pieces with `offset`. The map of a place and its squares are the world tools' (map_view and the rest, found with tool_search).
