---
description: quests_list as the model is told it - what the tool does, and what each of its arguments is.
doing: listing the chat's quests
arguments:
  after: "The id of the last quest of the page before; left out, the first page."
  limit: "How many quests the page holds; left out, the setting quests.page, and at most ten times that."
---
Lists the Quests page's quests in brief, the world's and those opened in play, a page at a time: each with what it is, its stages and what was called on them, who and where, its stakes, how it was shown to the player and whether it is open. These are the records, with what the player may not know in them: they are the user's to read, not the story's to be told in. The answer gives `next`, the quest to name as `after` to read on, until it is null.
