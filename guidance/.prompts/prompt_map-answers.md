---
description: The sentences the Assistant's prompt map tools answer with (prompt_map_edit, prompt_map_history). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
prompt_map_edited: The edit ({{edit}}) is made to the prompt map of the preset {{preset}}, kept as the user's for every chat on it. The map as found again is in the data.
prompt_map_history: {{n}} {{#one}}turn{{/one}}{{^one}}turns{{/one}} of prompt notices, newest first{{#more}}; older ones follow: give `next` as `after`{{/more}}.
prompt_map_history_none: RPE keeps no turn's prompt for this chat.
edit_unfinished: Nothing was changed, because the edit is not complete. A rename takes marker and to; a merge takes markers and as; a split takes marker, at and second; a line takes marker and line; a kind takes marker and to, one of instructions, style, character, persona, world, note, lore, history or other.
turn_joined: Turn {{turn}} was joined to turn {{joined}}: ask for turn {{joined}} instead.
refused: RPE did not do it, and nothing was changed: {{why}}
