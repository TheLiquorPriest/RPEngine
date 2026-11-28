---
description: lore_entry_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a lore entry
arguments:
  book: "The book's id, as lore_books_list gives it."
  entry: "The entry's id, as lore_entries_list gives it."
---
Reads one entry of the user's books whole: its title, its keys and its text, beside what the book's list shows of it (RPE's own fields on it, its secret marks and its revision). The revision is the one a write names: lore_fields_set sends the revision it read, so that an entry that changed since is not written over. Nothing is changed.
