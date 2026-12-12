---
description: lore_index_entry_write as the model is told it - what the tool does, and what each of its arguments is.
doing: writing the world's lore index as an entry
arguments:
  world: "The world's id, from worlds_list."
  book: "The book a new entry goes into, where the index was not written as an entry before."
---
Writes the world's lore index (lore_index_read) as an entry of the user's books, as Build's Lore page does: the entry written before, where it is still at the revision Build left it at (one changed in Lumiverse since is refused as a conflict), else a new entry of the book named. It is not the indexer's own lore_index_write, which records an indexing run's lines. RPE writes the user's lore only on their word: ask them first, showing which entry and what will be written, and call this once they have said yes.
