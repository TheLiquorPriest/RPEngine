---
description: lore_entries_list as the model is told it - what the tool does, and what each of its arguments is.
doing: listing a lore book's entries
arguments:
  book: "The book's id, as lore_books_list gives it."
  from: "To page a long book: the first entry to give, counting from 0."
  limit: "To page: how many entries to give."
---
Lists one of the user's books' entries in the book's order, as Build → Lore lists them: each with its id, its title, whether it is switched off, how long its text is, the revision a write must name, RPE's own fields on it (visibility, links and aliases), its secret marks, and what starts like a mark but cannot be read. A long book is paged with `from` and `limit`; the answer says where to read on. Read an entry's text with lore_entry_read. Nothing is changed.
