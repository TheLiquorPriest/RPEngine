---
description: world_draft_discard as the model is told it - what the tool does, and what each of its arguments is.
doing: discarding a world's draft
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  version: "The draft version you last read, from world_draft_read: a discard on any other version is not made."
---
Throws the stored draft away, as Build's Discard does: the world goes back to its head, and every change in the draft, the user's own and yours, is lost for good. The user is asked first: say what the draft holds that the head does not (world_changes) and that it cannot be got back; call this only on their yes.
