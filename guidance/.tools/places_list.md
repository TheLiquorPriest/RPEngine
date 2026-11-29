---
description: places_list as the model is told it - what the tool does, and what each of its arguments is.
doing: listing the chat's places
arguments:
  turn: "A turn's id: the places as they stood at that turn; left out, at the chat's newest."
  after: "The id of the last place of the page before; left out, the first page."
  limit: "How many places the page holds; left out, the setting places.page, and at most ten times that."
---
Lists the Places page's places: the chat's places as it plays them, the world's own and those made in play, a page at a time, each with the place it is in, what kind of place it is and whether it draws a grid of its own. The answer gives `next`, the place to name as `after` to read on, until it is null. place_read gives one place in full.
