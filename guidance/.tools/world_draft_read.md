---
description: world_draft_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading where a world's draft stands
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  from: "Where in the list of the draft's checks to read from, errors first; 0 when left out."
---
Reads where a world's draft stands: its version (the one world_draft_edit and the other writes name, so that a change made since is never overwritten), the revision it began from, whether a draft is stored apart from the head, whether the head has moved on since, and its checks (the lint): how many errors, warnings and notes, and the first of them, errors first, with where each is. The draft is the user's own Build draft: their edits in Build and yours land in the same one. The document itself is read with world_read (source draft) at a JSON pointer, as an outline where it is large, and world_shape shows how a collection is shaped. Nothing is changed.
