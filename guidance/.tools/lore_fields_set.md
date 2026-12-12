---
description: lore_fields_set as the model is told it - what the tool does, and what each of its arguments is.
doing: setting an entry's own fields
arguments:
  book: "The book's id, as lore_books_list gives it."
  entry: "The entry's id, as lore_entries_list gives it."
  fields: "RPE's own fields to set, as an object: visibility (public, or known_by, which only those linked read), links (the ids of the people it is known by), aliases (other names for it); or null to take them off."
  revision: "The revision lore_entry_read or lore_entries_list gave for the entry. An entry that changed since is not written."
---
Sets RPE's own fields on one entry of the user's World Info books, as Build → Lore's Save does: its visibility, links and aliases. Nothing else of the entry is written: not its text, nor its keys, nor the rest of its extension data. RPE writes the user's lore only on their word, so ask them first, showing them which entry and the fields it will hold, and call this once they have said yes. An entry that changed in Lumiverse since you read it is not written, and the answer says so: read it again. The write is kept with the entry before and after, so the user can put it back from the Lore page.
