---
description: story_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading the story record
arguments:
  turn: "A turn's id: the record as it stood at that turn; left out, at the chat's newest."
  part: "Read this list further back (chapter, scene, beat, thread, arc, player, canon, retcon, record or future); left out, every list, each bounded by the setting story.queryItems."
  skip: "How many of a list's newest items to pass over; 0 when left out."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads the Story page as the user sees it: the timeline (chapters, scenes and beats, each with the messages it lies on), the story model's parts (the premise, the threads, the arcs, the readings of the player, the canon and its retcons, the record of what was said), the Author's horizon and the futures, every item with the turn that first wrote it, who wrote it, whether it is closed or struck, and every write of it on the path. Struck items are shown, marked. What is longer than one answer holds comes as an outline, to read further into with `at`, `part` and `skip`, or in pieces with `offset`. An item's id here is what story_correct and story_strike take.
