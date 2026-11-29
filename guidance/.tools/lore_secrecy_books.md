---
description: lore_secrecy_books as the model is told it - what the tool does, and what each of its arguments is.
doing: reading where each book's move to secret marks stands
arguments:
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads the secrecy page's list of the user's books (the engine's own left out) and where each one's move from the old secrecy fields to secret marks stands: never moved or put back, moved and waiting for the user's check, confirmed, or put back in part. It changes nothing.
