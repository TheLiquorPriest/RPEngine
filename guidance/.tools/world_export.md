---
description: world_export as the model is told it - what the tool does, and what each of its arguments is.
doing: exporting a world
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  revision: "A revision of the world; its head when left out."
  offset: "Where in the file's text to read from; 0 when left out. Read on from the `next` an answer gives."
---
Reads a world at a revision (its head by default) as an export file, the file the Worlds page's Export writes and Import reads, as its JSON text in pieces as long as one world answer is (the setting `engine.worldChars`): each answer gives the piece from `offset` and the `next` to read on from, until it gives none. The user's own files are not written by it: give the user the text if they ask for the file. Nothing is changed.
