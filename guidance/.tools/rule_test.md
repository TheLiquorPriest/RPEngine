---
description: rule_test as the model is told it - what the tool does, and what each of its arguments is.
doing: trying a rule on a past turn
arguments:
  rule: "The rule's name, as rules_list gives it."
  turn: "The past turn of the chat to run it against, by its id."
---
Runs a rule, as its file reads now, against a turn the chat already played, with that turn's facts, as the Rules page's Test does, and writes nothing. The answer says whether the rule would have fired and, for each firing, what it matched. Show the user the result. A turn that was joined to another is answered with the turn it joined, which is the one to test against; a turn that a migration carried, played in no session of RPE's, cannot be tested against.
