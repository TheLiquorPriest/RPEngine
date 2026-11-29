---
description: lore_writes as the model is told it - what the tool does, and what each of its arguments is.
doing: listing the writes RPE made to the user's lore
arguments:
  after: "The number of the last write of the page before; left out, the first page."
  limit: "How many writes the page holds; 20 when left out."
---
Lists every write RPE made to the user's lore, newest first, a page at a time: each with the entry before and after, so that lore_put_back can put it back. The answer gives `next`, the write to name as `after` to read on, until it is null. It changes nothing.
