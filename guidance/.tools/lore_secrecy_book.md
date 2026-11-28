---
description: lore_secrecy_book as the model is told it - what the tool does, and what each of its arguments is.
doing: reading what moving a book to secret marks would do
arguments:
  book: "The book's id."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads one book now, with what moving it to secret marks would do, entry by entry, or what its move did, as the secrecy page shows it. It writes nothing, and its `version` is what lore_secrecy_step names.
