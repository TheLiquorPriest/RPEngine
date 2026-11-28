---
description: prompt_map_history as the model is told it - what the tool does, and what each of its arguments is.
doing: reading each turn's prompt notices
arguments:
  limit: "How many turns to give: the setting `turns.page` when left out, and at most `turns.maxPage`."
  after: "The `next` of the page before, to read the older turns that follow it."
---
Reads each turn's prompt notices and front, newest first, as the Prompt page's history does, for the turns whose prompt RPE still keeps: the turn, its number on the chat's path, when it was received, what the prompt map noticed of its prompt (a slice changed or gone since the turn before, text no slice claims, slices in another order, another preset, a prompt that is not mapped or not complete), where the front of the prompt stops, and Lumiverse's own clipping inside the window. Where there are older turns the answer gives `next`, to pass as `after`. Nothing is changed.
