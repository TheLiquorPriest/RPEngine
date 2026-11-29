---
description: world_create as the model is told it - what the tool does, and what each of its arguments is.
doing: making a world
arguments:
  name: "The new world's name."
  starter: "A starter's id, from starters_list; left out, a blank world."
---
Makes a new world of the user's, blank or from a starter, as the Worlds page does; its first revision is its head, and no chat plays it until it is attached (world_attach). The answer gives its id, its name and its first revision. It is the user's world: make one on their word, with the name they gave. A world made by mistake is deleted with world_delete, which asks first.
