---
description: rule_switch as the model is told it - what the tool does, and what each of its arguments is.
doing: switching a rule on or off
arguments:
  rule: "The rule's name, as rules_list gives it."
  on: "true to switch the rule on, false to switch it off."
---
Switches a rule on or off, as the Rules page does: its name goes into, or out of, the `stack.off` list of the config at the level, which is the one list the Files page's switch writes. `level` chat is for this chat alone and global for every chat; a rule is not switched at the character or the shipped level. A rule switched off at a farther level stays off, and the answer says whether the rule is now in force and, if not, why. An example is never in force and is not switched. Switching it the other way, at the same level, puts it back. Change it only on the user's word.
