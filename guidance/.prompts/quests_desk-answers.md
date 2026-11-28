---
description: The sentences the Assistant's quests_desk tools answer with (journal_read, quests_list, quest_read). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
journal_read: The player's journal of the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
quests_listed: {{n}} {{#one}}quest of the chat {{chat}} is{{/one}}{{^one}}quests of the chat {{chat}} are{{/one}} in the data{{#more}}; name {{next}} as `after` to read on{{/more}}{{^more}}, and it ends there{{/more}}.
quest_read: The quest {{quest}} of the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
read_outline: What is at {{#at}}{{at}}{{/at}}{{^at}}the top{{/at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with `at`, or in pieces with `offset`.
read_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
read_bad_pointer: The pointer {{at}} cannot be read: {{why}}
read_nothing_at: The answer holds nothing at {{at}}.
quest_needed: Nothing was read: give quest, the quest by its id or its name.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to reach the Quests page's functions here, so nothing was done.
