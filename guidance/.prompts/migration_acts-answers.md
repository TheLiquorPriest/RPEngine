---
description: The sentences the Assistant's migration_acts tools answer with (migration_switch_on, migration_connection_pick, migration_answer, migration_rehearse, engine_book_remove). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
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
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to reach the migration's presses here, so nothing was done.
