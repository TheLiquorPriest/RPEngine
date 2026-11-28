---
description: approval_answer as the model is told it - what the tool does, and what each of its arguments is.
doing: answering a question waiting for the user's word
arguments:
  approval: "The id of the question, as runs_list or turn_read gives it."
  go: "True to let the write go ahead; false to refuse it."
  reason: "With false, a reason the agent that asked is given."
---
Gives the user's word on a write a lane set to Confirm is held on, as the Confirm card's buttons do: yes, and the agent's write goes ahead; no, and the agent is told it was refused, with the reason given. It says whether it reached a question that was waiting: one already answered, or no question of that id, is told as it is. This is answered only on the user's own word: read the question to them whole (who asks, what it asks to do), and answer as they say, never on your own judgment. Nothing it settles is taken back.
