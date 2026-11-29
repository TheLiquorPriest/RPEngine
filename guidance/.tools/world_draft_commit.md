---
description: world_draft_commit as the model is told it - what the tool does, and what each of its arguments is.
doing: committing a world's draft
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  note: "One line on what changed, which the world's history keeps with the revision."
  version: "The draft version you last read, from world_draft_read: a commit on any other version is not made."
  base: "The revision the draft began from, as you read it; left out, the one the draft has now."
---
Keeps the draft as the world's next revision, as Build's Commit does, with a note of one line: the revision is its head from then, and a chat plays it only when it is moved on (chat_upgrade). A commit takes the whole draft, the user's own changes with yours: say so when the draft holds both. Where the world's errors block it, nothing is committed and the answer says what blocks, with the issues. A draft or a head that has moved on is refused. Commit when a piece of work is whole and the user agrees, not after every edit, and read them what changed first (world_changes).
