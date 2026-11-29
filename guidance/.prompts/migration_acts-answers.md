---
description: The sentences the Assistant's migration_acts tools answer with (migration_read, migration_switch_on, migration_connection_pick, migration_answer, migration_rehearse, engine_book_remove). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
switch_needs_path: Nothing was switched on: give path, the attached file's path.
switch_left_off: The file {{from}} was left off: a file of that name is in force at {{to}}. The data gives both texts, for the user to choose.
switched_on: The file {{from}} is switched on as {{to}}; the attached file and its original stay where they were.
pick_needs: Nothing was written: give agent and connection.
picked: The connection {{connection}} is picked for the agent {{agent}}: {{n}} {{#one}}file now names it{{/one}}{{^one}}files now name it{{/one}}; the data lists them.
answer_needs: Nothing was answered: give chat and choice (keep or discard).
answered: The chat {{chat}} is answered: {{choice}}. {{#held}}The previous build holds the answer for a reply still under way in the chat.{{/held}}{{^held}}The held changes landed at once.{{/held}} The data lists what landed.
rehearsed: The rehearsal is read; its report in brief is in the data, and migration_read reads it a page at a time.
book_needs: Nothing was removed: give book, the book's id.
book_removed: The book {{book}} is removed from Lumiverse and taken out of {{n}} chats.
book_not_removed: The book {{book}} was not removed ({{why}}); what was taken out before it stopped is in the data. It is pressed again to finish.
migration_read: The Migration page's {{what}}{{#report}} of the {{report}} report{{/report}}{{#at}} (at {{at}}){{/at}} is in the data. A list gives `next`, to name as `after` to read on.
migration_what: Nothing was read: `what` is one of summary, going_back, rows, chats, chat, differences, items, text, file, failure, carried or carried_turn, not {{what}}.
migration_needs: Nothing was read: {{what}} needs {{need}}.
carried_joined: The turn {{turn}} is joined to the turn {{joined}} (a continue's held turn), which has no record of its own; the data names both.
read_outline: What is at {{#at}}{{at}}{{/at}}{{^at}}the top{{/at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with `at`, or in pieces with `offset`.
read_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
read_bad_pointer: The pointer {{at}} cannot be read: {{why}}
read_nothing_at: The answer holds nothing at {{at}}.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to reach the migration's presses here, so nothing was done.
