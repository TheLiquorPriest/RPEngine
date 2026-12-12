---
description: sessions_list as the model is told it - what the tool does, and what each of its arguments is.
doing: listing a chat's sessions
arguments:
  after: "The id of the last session read: the answer's `next`, to read the sessions that follow it."
  limit: "How many sessions to give; RPH's setting `sessions.page` when left out."
---
Lists a chat's sessions, a page at a time, as the Sessions page does: each session of the company that stands, named by whom it plays or the lane it leads, and the sessions of helpers, jobs and talks. Each comes with its id and its key, its kind, what it is doing now, its size beside the size it is told at, when it last put itself in order, whether it is open or closed and, for a closed one, what closed it and when, and how many turns it has worked in. It is listed from the chat's index: no session file is read. Where there are more, the answer gives `next`, the id to give as `after`. Nothing is changed.
