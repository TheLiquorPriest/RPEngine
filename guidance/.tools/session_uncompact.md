---
description: session_uncompact as the model is told it - what the tool does, and what each of its arguments is.
doing: undoing a compaction
arguments:
  session: "The id of the session, as sessions_list gives it."
  compaction: "The compaction to undo, by its id (session_read gives a session's compactions)."
---
Undoes one compaction of a session, as the Sessions page does: from its next turn the turns the summary stood for are carried whole again, until a later compaction. The session's file keeps both. The answer is the session's compactions as they now stand, each with whether it still stands or was undone.
