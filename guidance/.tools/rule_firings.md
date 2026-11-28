---
description: rule_firings as the model is told it - what the tool does, and what each of its arguments is.
doing: reading the log of rules that fired
arguments:
  rule: "Only this rule's firings, by its name."
  limit: "How many firings to give. Left out, the setting `turns.page` says; the setting `turns.maxPage` is the most."
  cursor: "The id of the last firing read: the answer's `next`, to read the older ones that follow it."
---
Reads the log of the rules that fired in a chat, as the Rules page does: newest first, a page at a time, a job's firings among them. Each firing is given whole, with its id, when it fired, the turn or the job it was told in, which rule fired and on what it matched, and what the agent did next. Its entries show what the agents saw. Where there are more, the answer gives `next`, the cursor of the older ones. Nothing is changed.
