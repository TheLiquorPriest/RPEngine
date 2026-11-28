---
description: world_check as the model is told it - what the tool does, and what each of its arguments is.
doing: checking a world
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  revision: "A revision of the world to check; its head when left out."
  draft: "True to check the draft as it stands instead."
  from: "Where in the list to read from, errors first; 0 when left out."
---
Reads the world's own checks (the lint) at its head, at a revision, or on its draft: how many errors, warnings and notes it has, and the issues as many as one answer lists (the setting `engine.worldListItems`), errors first, each with where it is, its code and its words. Errors keep a draft from being committed. Read the issues to the user in plain words, with what you would do about each. Nothing is changed.
