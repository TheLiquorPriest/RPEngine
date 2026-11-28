---
description: session_compact as the model is told it - what the tool does, and what each of its arguments is.
doing: asking for a session to be compacted
arguments:
  session: "The id of the open session to compact, as sessions_list gives it."
---
Asks for the open session to be compacted, as the Sessions page does: the compaction runs at the session's next turn, the Author first given its chance to save what it wants kept. RPH marks the session only when it finds turns to summarize, all but the newest `compaction.keepTurns` it holds without a summary; where there is nothing to compact yet, the answer says so with how many turns the session has played and how many are always kept, and nothing is changed. Once a compaction has run, session_uncompact undoes it.
