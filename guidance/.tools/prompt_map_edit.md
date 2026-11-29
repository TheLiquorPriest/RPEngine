---
description: prompt_map_edit as the model is told it - what the tool does, and what each of its arguments is.
doing: editing the prompt map
arguments:
  edit: "Which edit: `rename` a marker, `merge` slices under one marker, `split` a slice where given words begin, correct a slice's `line`, or change a slice's `kind`."
  marker: "The marker of the slice to rename, split, correct or change, as the map shows it (read it with the `prompt` tool). Not for merge."
  to: "For rename: the marker's new name. For kind: the slice's new kind, one of instructions, style, character, persona, world, note, lore, history or other."
  markers: "For merge: the markers of the slices to put under one marker, in the order they stand in the prompt."
  as: "For merge: the one marker they are put under."
  at: "For split: the words of the slice's text where the second slice begins, written exactly as they stand there."
  second: "For split: the marker of the second slice, the part that begins at those words."
  line: "For line: the slice's one line on what it is, as the user would have it read."
  turn: "The turn whose prompt the map is read in; the chat's newest whose prompt RPE still keeps when left out."
---
Makes one of the user's five edits to the prompt map as found in a turn's prompt, as the Prompt page does: rename a marker, merge slices under one marker, split a slice where given words begin, correct a slice's line, or change its kind. The edit is kept as the user's own, for every chat on the preset, and a later mapping of the preset keeps it. The answer is the map as found again; where an edit cannot be made it is refused in the words of the prompt map, and nothing is changed. Each edit takes only the arguments its own named above. The page has no Undo for an edit: it is made back by another. Read the map with the `prompt` tool first, say which edit you would make and to which slice, and make it on the user's word.
