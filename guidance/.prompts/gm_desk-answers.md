---
description: The sentences the Assistant's tools of the GM page answer with (gm_read, gm_edits_list, gm_edit, gm_edit_undo, gm_time, gm_mind_edit, gm_routine_change, gm_marker). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
unavailable: The GM page's work is not ready to be reached from this thread: nothing was done.
refused: RPE did not do that: {{words}} Nothing was changed.
gate_shut: {{tool}} gives what the GM sees, secrets included, and the spoiler gate is shut in this thread: nothing was read. The user opens the gate on the Assistant page; until he does, keep to what the player's character knows.
gm_read: The GM view's {{part}}{{#has_at}}, at {{at}}{{/has_at}}{{#paged}}: entries {{from}} to {{to}} of {{count}}{{#more}}, and it goes on: read on with `from` {{to}}{{/more}}{{/paged}}.
gm_nothing_at: Nothing is at {{at}} in the GM view's {{part}}; the deepest part that exists holds: {{holds}}.
gm_bad_path: {{at}} is not a path: a path is a JSON pointer such as /0/name.
needs_person: This read names one person or one entity: give `id`.
edits_listed: {{n}} {{#one}}edit{{/one}}{{^one}}edits{{/one}} of the user's, newest first; each `undo` takes its edit back.
edits_none: The user has made no edit to this chat that stands.
needs_ops: {{tool}} takes `ops`: a list of operations, each an object that names its `op`.
needs_edit: gm_edit_undo takes `edit`: the id an edit's answer gave.
needs_control: gm_time takes `control` and `to`.
edit_done: {{n}} {{#one}}operation was{{/one}}{{^one}}operations were{{/one}} applied as one edit of the user's; its Undo is {{undo}}.{{#has_words}} {{words}}{{/has_words}}{{#has_reports}} The world's rules advised against it: {{reports}}{{/has_reports}}
edit_not_done: The edit was not made: {{words}}
edit_undone: The edit {{edit}} was taken back.{{#has_words}} {{words}}{{/has_words}}
undo_not_done: Nothing was taken back.{{#has_words}} {{words}}{{/has_words}}
time_set: The time control {{control}} was set as an edit of the user's; its Undo is {{undo}}.
time_not_set: The time control {{control}} was not set: {{words}}
marker_needs: {{kind}} needs {{wants}}, in the form the tool's arguments name.
marker_set: What the chat plays by was changed ({{kind}}) from now on, as an edit of the user's; its Undo is {{undo}}.
marker_not_set: What the chat plays by was not changed: {{words}}
