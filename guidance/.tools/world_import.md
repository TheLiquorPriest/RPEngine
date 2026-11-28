---
description: world_import as the model is told it - what the tool does, and what each of its arguments is.
doing: bringing a world in from a file
arguments:
  file: "The exported world file, or a world document, as a JSON object."
---
Brings a world file in as a new world, as the Worlds page's Import does. The macros in its lore and templates come back as warnings to review before it is played; the answer gives them with the world's id, its name and its first revision. Import only the file the user gave you, on their word. A world imported by mistake is deleted with world_delete, which asks first.
