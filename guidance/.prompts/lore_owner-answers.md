---
description: The sentences the Assistant's tools of the user's lore answer with (lore_books_list, lore_entries_list, lore_entry_read, lore_fields_set, lore_index_read, lore_index_now, lore_pins_read, lore_save, lore_proposals_list, lore_proposal_answer). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
unavailable: The user's lore is not ready to be reached from this thread: nothing was done.
refused: RPE did not do that: {{words}} Nothing was changed.
needs_book: This tool takes `book`: a book's id, as lore_books_list gives it.
needs_entry: This tool takes `book` and `entry`: ids, as lore_books_list and lore_entries_list give them.
needs_fields: lore_fields_set takes `book`, `entry`, `revision` and `fields`: an object, or null to take the fields off.
needs_world: This read names a world: give `world`, or read it in a thread of a chat that plays one.
needs_world_or_chat: This read names a world or a chat: give `world` or `chat`.
needs_proposal: lore_proposal_answer takes `id`, the proposal's number, and `answer`.
books_none: The user has no World Info books but the engine's own.
books_listed: {{n}} {{#one}}book{{/one}}{{^one}}books{{/one}}, those of the chat first, then by name.
entries_none: The book {{book}} has no entries.
entries_listed: {{n}} {{#one}}entry{{/one}}{{^one}}entries{{/one}} of the book {{book}}, {{from}} to {{to}} of {{count}}{{#more}}; read on with `from` {{to}}{{/more}}.
entry_read: The entry "{{title}}", {{chars}} characters{{#has_revision}}, at revision {{revision}}{{/has_revision}}.
fields_set: The fields of the entry {{entry}} of the book {{book}} were {{#taken_off}}taken off{{/taken_off}}{{^taken_off}}set{{/taken_off}}; nothing else of the entry was written, and the write is kept with the entry before and after.
index_read: The lore index of the world {{world}}.
index_started: The lore indexing job {{job}} is started for the chat {{chat}}, as the user's own and tied to no turn; it stands {{state}}. The Lore page shows the lines it writes as it writes them.
pins_read: The pins of {{#of_world}}the world's draft{{/of_world}}{{^of_world}}the revision the chat plays{{/of_world}} {{of}}, by character, by place and by step.
lore_saved: Saved as a new lore entry {{id}} in the draft of the world {{world}}; nothing is committed, and the user edits it in Build.
proposals_none: There are no proposals{{#filtered}} that are {{status}}{{/filtered}}.
proposals_listed: {{n}} {{#one}}proposal{{/one}}{{^one}}proposals{{/one}}, newest first{{#filtered}}, all {{status}}{{/filtered}}{{#more}}; the list goes on: ask again with `after` {{next}}{{/more}}.
proposal_accepted: Accepted proposal {{id}}: {{kind}} written at {{where}}{{#edited}}, with your edits in place of the agent's{{/edited}}. The user can put the write back from the Lore page.
proposal_dismissed: Dismissed proposal {{id}}: nothing was written.
proposal_decided: Proposal {{id}} was {{status}} already: it is not decided again, and nothing was written.
