---
description: The sentences the Assistant's story_desk tools answer with (story_read, story_timeline, story_coverage, story_so_far, story_correct, story_strike, story_hidden, story_unhide, chat_window). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
story_read: The story of the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
coverage_read: What the record of the chat {{chat}} covers{{#at}} (at {{at}}){{/at}} is in the data.
so_far_read: The story so far of the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
read_outline: What is at {{#at}}{{at}}{{/at}}{{^at}}the top{{/at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with `at` (and `part` and `skip` for story_read), or in pieces with `offset`.
read_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
read_bad_pointer: The pointer {{at}} cannot be read: {{why}}
read_nothing_at: The answer holds nothing at {{at}}.
timeline_read: {{n}} {{#one}}row of the timeline is{{/one}}{{^one}}rows of the timeline are{{/one}} in the data{{#more}}; name {{next}} as `after` to read on{{/more}}{{^more}}, and it ends there{{/more}}.
correct_needs_item: Nothing was changed: give id, the item to correct, as story_read shows it.
correct_needs_fields: Nothing was changed: give fields, an object of the fields to set.
corrected: The item {{id}} is corrected as the user's own change; the Author is told at its next start. The data gives the item as it stands{{#anyUnread}}, and what of the fields could not be read{{/anyUnread}}.
strike_needs_item: Nothing was changed: give id, the item to strike, as story_read shows it.
struck: The item {{id}} is struck; story_strike with struck false takes it back. The data gives the item as it stands.
strike_taken_back: The strike of the item {{id}} is taken back. The data gives the item as it stands.
strike_unchanged: The item {{id}} was in that state already, so nothing was changed.
hidden_none: RPE holds no message of the chat {{chat}} as hidden in Lumiverse. The data gives the setting in force.
hidden_read: RPE holds {{count}} messages of the chat {{chat}} as hidden in Lumiverse; the data gives where they lie, what was shown again and the setting in force{{#running}}; a hide or an unhide goes on now{{/running}}{{#failed}}; the last one failed, and the data says why{{/failed}}.
unhidden: {{shown}} {{#oneShown}}message is{{/oneShown}}{{^oneShown}}messages are{{/oneShown}} shown again in Lumiverse, in {{calls}} {{#oneCall}}call{{/oneCall}}{{^oneCall}}calls{{/oneCall}}.
unhidden_none: RPE held no message of the chat {{chat}} as hidden, so none was shown.
window_on: The history window of the chat {{chat}} is on: {{above}} messages lie above it, {{uncovered}} of them the record does not cover yet. The data gives where it cuts.
window_off: The history window of the chat {{chat}} is off, so it keeps every message. The data gives the rest.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to reach the Story page's functions here, so nothing was done.
