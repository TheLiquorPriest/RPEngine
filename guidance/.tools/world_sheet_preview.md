---
description: world_sheet_preview as the model is told it - what the tool does, and what each of its arguments is.
doing: previewing a character sheet
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  ruleset: "The unsaved ruleset to preview, as an object, in place of the draft's own."
  entity: "The entity to read the sheet on; the point of view by default."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads the Sheet Designer's live preview: the draft with an unsaved ruleset in place of its own, read on an entity as a new chat would start, giving the sheet's sections (null where the world has none). Nothing is saved; the ruleset is saved with world_draft_edit.
