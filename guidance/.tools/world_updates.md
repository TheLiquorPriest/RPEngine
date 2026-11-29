---
description: world_updates as the model is told it - what the tool does, and what each of its arguments is.
doing: listing the data tables this build ships newer
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  revision: "A revision of the world; its draft by default."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Lists the data tables this build ships newer than the world's copies, for its draft or one of its revisions, as Build's Data updates does. world_shipped_take takes one into the draft. It changes nothing.
