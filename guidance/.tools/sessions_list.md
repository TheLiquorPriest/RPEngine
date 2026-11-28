---
description: sessions_list as the model is told it - what the tool does, and what each of its arguments is.
doing: listing a chat's sessions
arguments:
  after: "The id of the last session read: the answer's `next`, to read the sessions that follow it."
  limit: "How many sessions to give; RPH's setting `sessions.page` when left out."
---
Lists a chat's sessions in the order they were opened, a page at a time, as the Sessions page does: the scenes, and the sessions of its sub-agents, jobs and talks. Each comes with its id, its kind, whether it is open or closed and, for a closed one, what closed it and when, how many turns it has played, and, for a scene's session, the scene it was opened for. It is listed from the chat's index: no session file is read. Where there are more, the answer gives `next`, the id to give as `after`. Nothing is changed.
