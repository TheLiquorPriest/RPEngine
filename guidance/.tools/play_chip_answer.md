---
description: play_chip_answer as the model is told it - what the tool does, and what each of its arguments is.
doing: answering a chip
arguments:
  chip: "The chip's id, from play_chips: `approval:` and the question's id for a question waiting on the user's word; or, for an Undo, the id an answer of play_action or play_fix gave."
  choice: "For a question, `go` or `no`; for an Undo, `undo`."
  reason: "With `no`, a reason the agent that asked is given."
---
Answers a chip as the user taps it. For a question a lane set to Confirm waits on, `go` lets the agent's write go ahead and `no` refuses it, with the reason given; the answer is kept as the user gave it and reaches the agent that waits. For an Undo, `undo` takes back a change the user's own tap recorded (a ✎ fix, an action done at once) by the id its answer gave, whole, as the page's Undo does: what a later change wrote since stays, and the answer says why where it cannot be taken back. It writes no message and starts no reply. Answer only on the user's own word: read them the question first, who asks and what it asks to do.
