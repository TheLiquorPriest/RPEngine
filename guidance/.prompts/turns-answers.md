---
description: The sentences the Assistant's turns tools answer with (turns_list, turn_read, turn_usage, turn_change_undo, usage_read). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
turns_listed: {{n}} {{#one}}turn{{/one}}{{^one}}turns{{/one}}, newest first{{#more}}; older ones follow: give the id of the last as `before`{{/more}}.
turns_none: This chat has played no turn.
turn_read: Turn {{turn}} is {{status}}; it has {{runs}} {{#one}}run{{/one}}{{^one}}runs{{/one}}, and its folder holds {{files}} {{#oneFile}}file{{/oneFile}}{{^oneFile}}files{{/oneFile}}. Its record, what it changed by lane and its folder are in the data.
turn_usage: Turn {{turn}}: {{agents}} {{#one}}agent{{/one}}{{^one}}agents{{/one}} made {{calls}} model calls, and its runs started {{jobs}} {{#oneJob}}job{{/oneJob}}{{^oneJob}}jobs{{/oneJob}}. The figures are tokens, never money.
turn_change_undone: The change {{change}} of the turn {{turn}} is undone as the user's own: {{n}} {{#one}}change records{{/one}}{{^one}}changes record{{/one}} the reversal, and {{left}} could not be reversed.
turn_joined: Turn {{turn}} was joined to turn {{joined}}: ask for turn {{joined}} instead.
usage_read: What {{calls}} model calls spent, over {{#ofTurns}}the newest {{turns}} turns{{/ofTurns}}{{^ofTurns}}the span of time{{/ofTurns}}{{#named}} of the chat {{chat}}{{/named}}, in tokens, in all and by definition, operation, part, chat and day. Never money.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to read turns here, so nothing was done.
