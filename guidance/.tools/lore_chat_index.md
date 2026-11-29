---
description: lore_chat_index as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a chat's lore index
arguments:
  after: "The id of the last entry of the page before; left out, the first page."
  limit: "How many entries the page holds; left out, the setting lore.index.page, and at most ten times that."
---
Reads a chat's lore index a page at a time in the order of the lore map's catalog: each entry of its books and its world with its id, keys, size, how it activates and revision, and the lines the index holds of it (the user's own, else the indexing run's), what it defines and what it is related to, and whether it is stale. The answer gives `next`, the entry to name as `after` to read on, until it is null. It changes nothing.
