---
description: world_changes as the model is told it - what the tool does, and what each of its arguments is.
doing: reading what changed in a world
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  from: "A revision of the world to compare against; its head when left out."
  to: "A revision of the world to compare; its draft when left out."
---
Reads what changed from one version of a world to another, part by part, as Build's Changes does: for each part how many things were added, changed and removed, and the first of them named. From the head to the draft by default, which is what a commit would make the next revision. Read it to the user before you commit. Nothing is changed.
