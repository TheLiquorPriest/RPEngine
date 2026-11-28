---
description: world_draft_restore as the model is told it - what the tool does, and what each of its arguments is.
doing: restoring a revision into the draft
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  revision: "The revision to restore, from the world's history (world_history)."
  version: "The draft version you last read, from world_draft_read: a restore on any other version is not made."
  base: "The revision the draft began from, as you read it; left out, none."
---
Puts a copy of one of the world's revisions into the draft, replacing it, as Build's Restore does; committing it then makes that revision's content the head again. Where the draft holds changes they are replaced and lost. The user is asked first when it does: say what would be lost; call this only on their yes.
