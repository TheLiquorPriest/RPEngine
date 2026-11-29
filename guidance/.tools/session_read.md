---
description: session_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a session
arguments:
  session: "The session's id, as sessions_list gives it."
  carry: "Which carry mode to show: continuing (what the Author did in the scene's earlier turns), records (its record of each turn) or nothing (only the summary the scene opened with); continuing when left out."
---
Reads one session as the Sessions page does: the session as sessions_list gives it, what its next turn would carry in the carry mode asked for, and each of its compactions, whether it still stands or was undone. Where the user asks what a session costs or what it carries, this is the text it carries. Nothing is changed.
