---
description: lore_proposals_list as the model is told it - what the tool does, and what each of its arguments is.
doing: listing the proposals for the user's lore
arguments:
  chat: "Only the proposals drafted in this chat, by its id. Left out, this thread's chat, or every chat's in a thread of no chat."
  status: "Only the proposals in this state: open, approved, rejected, or refused (the entry changed meanwhile)."
  after: "Where the last page ended (the `next` it gave): the proposals after that."
  limit: "How many to give. Left out, the page size the user set in Settings."
---
Lists what the turn's agents proposed for the user's lore books, newest first, a page at a time, as the Lore page does: each with the agent that drafted it, the entry it edits or the book, title and keys of a new one, the text proposed, the passage it replaces, why, and where it stands. Nothing is changed; an agent proposes and never decides.
