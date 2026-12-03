---
description: turn_revise as the model is told it - what the tool does, and what each of its arguments is.
doing: starting a revision of a past turn
arguments:
  turn: "The id of the turn to revise, as turns_list gives it."
  change: "What the user asks changed in it, in their own words."
---
Starts a revision of a past turn: the Author writes that turn again with the change asked, on a copy of it and its prompt as it was then, and its reply is added to the chat as a new swipe of that turn's message; nothing is edited or deleted. It runs as a turn does and costs a turn's work; the answer comes at once and the run goes on after it, so read it with turn_revision_read. A refusal is given whole. Call it only on the user's word, once they have said which turn and what changes.
