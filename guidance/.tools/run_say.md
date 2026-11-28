---
description: run_say as the model is told it - what the tool does, and what each of its arguments is.
doing: saying a word to a turn's run
arguments:
  turn: "The id of the turn whose run is to hear it, as runs_list or turns_list gives it."
  text: "What to say, in the user's own words as they gave them."
---
Says something to the lead of a turn's run while it works, as the user's own words: it reaches the lead at its next model call, and the turn's trace shows it. It says whether it was said: a turn that is not running, or empty words, are told as they are. Say only what the user asked to be said, in their words.
