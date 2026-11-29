---
description: turn_change_undo as the model is told it - what the tool does, and what each of its arguments is.
doing: undoing a change of a turn
arguments:
  turn: "The turn's id, as turns_list gives it."
  change: "The id of the change to undo, as turn_read gives it among what the turn changed."
---
Undoes one change of a turn as the user's own, as the turn's card does: the changes that reverse it are recorded at the chat's head, citing it, and nothing recorded is taken away. The answer gives the ids of the changes it recorded, and what is left that could not be reversed (a part a later change wrote since, or a change with no reversal), each in a sentence. A turn dropped with nothing saved has no change that stands, and a turn that was joined to another is answered with the turn it joined. Say exactly which change you would undo and what it reverses before you do it, and do it on the user's word.
