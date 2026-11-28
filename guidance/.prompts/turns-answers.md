---
description: The sentences the Assistant's turns tools answer with (turns_list, turn_read, turn_usage, turn_change_undo, usage_read, turn_file_read, turn_request_read, usage_read_in). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
turns_listed: {{n}} {{#one}}turn{{/one}}{{^one}}turns{{/one}}, newest first{{#more}}; older ones follow: give the id of the last as `before`{{/more}}.
turns_none: This chat has played no turn.
turn_read: Turn {{turn}} is {{status}}; it has {{runs}} {{#one}}run{{/one}}{{^one}}runs{{/one}}, and its folder holds {{files}} {{#oneFile}}file{{/oneFile}}{{^oneFile}}files{{/oneFile}}. Its record, what it changed by lane and its folder are in the data.
turn_usage: Turn {{turn}}: {{agents}} {{#one}}agent{{/one}}{{^one}}agents{{/one}} made {{calls}} model calls, and its runs started {{jobs}} {{#oneJob}}job{{/oneJob}}{{^oneJob}}jobs{{/oneJob}}. The figures are tokens, never money.
turn_change_undone: The change {{change}} of the turn {{turn}} is undone as the user's own: {{n}} {{#one}}change records{{/one}}{{^one}}changes record{{/one}} the reversal, and {{left}} could not be reversed.
turn_file_needs_path: Nothing was read: give turn, the turn's id, and path, the file's path below its folder.
turn_file_read: The file {{name}} of the turn {{turn}} is in the data.
turn_file_piece: Characters {{from}} to {{to}} of the {{size}} of {{name}}, turn {{turn}}{{#more}}; the data gives where to read on{{/more}}{{^more}}, to its end{{/more}}.
turn_request_read: The request {{path}} of the turn {{turn}}{{#at}} (at {{at}}){{/at}} is in the data.
read_outline: What is at {{#at}}{{at}}{{/at}}{{^at}}the top{{/at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with `at`, or in pieces with `offset`.
read_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
read_bad_pointer: The pointer {{at}} cannot be read: {{why}}
read_nothing_at: The answer holds nothing at {{at}}.
usage_read_in: {{turns}} turns and {{jobs}} jobs are read in: {{calls}} calls are added as rows{{#anyUnread}}; {{unread}} kept traces could not be read, and the next call tries them again{{/anyUnread}}{{#anyWithoutParts}}; {{withoutParts}} of the calls are added without their parts{{/anyWithoutParts}}.
turn_joined: Turn {{turn}} was joined to turn {{joined}}: ask for turn {{joined}} instead.
usage_read: What {{calls}} model calls spent, over {{#ofTurns}}the newest {{turns}} turns{{/ofTurns}}{{^ofTurns}}the span of time{{/ofTurns}}{{#named}} of the chat {{chat}}{{/named}}, in tokens, in all and by definition, operation, part, chat and day. Never money.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to read turns here, so nothing was done.
