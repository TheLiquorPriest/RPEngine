---
description: The sentences the Assistant's lore_pages tools answer with (lore_mark, lore_index_entry_write, lore_secrecy_books, lore_secrecy_book, lore_secrecy_step, lore_chat_index, lore_chat_index_edit, lore_index_status, lore_overlays, lore_projection, lore_projection_refresh, lore_writes, lore_put_back). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
marked: The entry {{entry}} of the book {{book}} is marked as asked; the data gives the book's entries as they now stand.
mark_needs: Nothing was written: give book, entry, change (an object with its kind) and revision.
index_needs_world: Nothing was written: give world, the world's id.
index_written: The lore index of {{world}} is written as an entry; the data gives the index as it now stands.
secrecy_books_read: The user's books and where each one's move to secret marks stands{{#at}} (at {{at}}){{/at}} are in the data.
secrecy_book_read: The book {{book}} read now, with what moving it to secret marks would do{{#at}} (at {{at}}){{/at}}, is in the data.
book_needed: Nothing was read: give book, the book's id.
step_needs: Nothing was written: give step (apply, confirm or restore), book and version.
secrecy_apply: The move of the book {{book}} to secret marks is applied; the data gives the move as it now stands.
secrecy_confirm: The move of the book {{book}} is confirmed: the old secrecy fields are off every moved entry; the undo copy stays.
secrecy_restore: Secrecy in the book {{book}} is restored as it was before the move.
index_listed: {{n}} {{#one}}entry of the lore index of the chat {{chat}} is{{/one}}{{^one}}entries of the lore index of the chat {{chat}} are{{/one}} in the data{{#more}}; name {{next}} as `after` to read on{{/more}}{{^more}}, and it ends there{{/more}}.
entry_needed: Nothing was changed: give entry, the entry's id.
edit_needs_one: Nothing was changed: give at least one of kind, line, defines and related (null takes the user's own off).
index_edited: The user's own lines for the entry {{entry}} of the chat {{chat}}'s lore index are written; the data gives the entry as it now stands.
index_status: The lore index of the chat {{chat}} holds {{entries}} entries, {{unindexed}} not indexed as they stand and {{stale}} stale; the data gives the rest.
overlays_read: The overlays on the chat {{chat}}'s path{{#at}} (at {{at}}){{/at}} are in the data.
projection_on: The chat {{chat}} has the projection book on; the data gives its book.
projection_off: The chat {{chat}} has the projection book off; the data gives the book made while it was on, if one is left.
projection_applied: The projection setting is applied to the chat {{chat}}: the book is made or rewritten; the data says whether it was rewritten.
projection_removed: The projection setting is off for the chat {{chat}}: a book made while it was on is taken away, if one was.
writes_listed: {{n}} {{#one}}write RPE made to the user's lore is{{/one}}{{^one}}writes RPE made to the user's lore are{{/one}} in the data{{#more}}; name {{next}} as `after` to read on{{/more}}{{^more}}, and it ends there{{/more}}.
write_needed: Nothing was changed: give write, the write's number.
put_back: The write {{write}} is put back: the entry stands as it was before it.
read_outline: What is at {{#at}}{{at}}{{/at}}{{^at}}the top{{/at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with `at`, or in pieces with `offset`.
read_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
read_bad_pointer: The pointer {{at}} cannot be read: {{why}}
read_nothing_at: The answer holds nothing at {{at}}.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to reach the lore's functions here, so nothing was done.
