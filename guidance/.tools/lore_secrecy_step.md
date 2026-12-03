---
description: lore_secrecy_step as the model is told it - what the tool does, and what each of its arguments is.
doing: applying, confirming or restoring a book's move to secret marks
arguments:
  step: "apply (the undo copy of every entry the move lists is kept first, then each secret is written as its mark, the old fields left on), confirm (the old secrecy fields come off every moved entry; the undo copy stays) or restore (every entry in the undo copy goes back as it stood before the move, byte for byte)."
  book: "The book's id."
  version: "The version lore_secrecy_book gave: a book or move that changed since is refused as a conflict."
---
Takes one step of a book's move to secret marks, as the secrecy page does: apply, confirm or restore secrecy as it was. Each step writes many entries of the user's own books. RPE writes the user's lore only on their word: ask them first, showing which entry and what will be written, and call this once they have said yes. Read the book with lore_secrecy_book first, and give the version you read.
