---
description: story_timeline as the model is told it - what the tool does, and what each of its arguments is.
doing: reading the story's timeline
arguments:
  after: "The id of the last item of the page before; left out, the first page."
  limit: "How many items the page holds; left out, the setting story.queryItems, and at most ten times that."
---
Reads the Story page's timeline: the chat's chapters, scenes and beats as one list in the chat's order, oldest first, a page at a time. Each row says the chapter and the scene it lies in, and a beat the messages it stands for, by number and id. The answer gives `next`, the item to name as `after` to read on, until it is null.
