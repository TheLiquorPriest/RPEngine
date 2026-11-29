---
description: lore_chat_index_edit as the model is told it - what the tool does, and what each of its arguments is.
doing: writing the user's own lines for an entry of a chat's lore index
arguments:
  entry: "The entry's id, as lore_chat_index gives it."
  kind: "What kind of thing it is: any one line of text, not empty; null takes the user's own off."
  line: "One line saying what it is, not empty; null takes the user's own off."
  defines: "What it defines, as a list of `what` (a record's id, its name or as written) and `aspect` (which side of it; empty where none was said); null takes the user's own off, and the run's show again."
  related: "Related entries, by id, each an entry of the chat's lore; null takes the user's own off."
---
Writes the user's own lines for one entry of a chat's lore index, as the Lore page does: its kind, its line, what it defines and what it is related to, each kept over the indexing run's until taken off with null. Only the fields given are changed. These are lines of the index, not of the user's books: no entry of theirs is written. Make it on the user's word, with the lines they gave.
