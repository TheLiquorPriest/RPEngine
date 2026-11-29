---
description: draft_things as the model is told it - what the tool does, and what each of its arguments is.
doing: reading the things of a world's draft
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  of: "What to read: list (every thing of the draft as a chat would start from it, with its size, where it is and whose it is), types (the catalog's types of thing with their sizes), find (the things and people whose names `words` name, or start with), thing (one thing's page: where it is kept, who may use it and what it holds; name it as `entity`) or person (a person's things in the Character page's groups; name them as `entity`)."
  words: "With `of` find: the words to find."
  entity: "With `of` thing or person: the thing's or the person's id."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads the things of a world's draft as Build's Things page does, in the draft's own scope: what a chat would start with. A draft whose calendar or start does not read is refused naming which. It changes nothing; things are added to the draft with world_draft_edit.
