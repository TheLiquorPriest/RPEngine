---
description: migration_answer as the model is told it - what the tool does, and what each of its arguments is.
doing: answering a chat left paused by the previous build
arguments:
  chat: "The chat's id, as migration_read gives the chats with a question waiting (what chats)."
  choice: "keep (the held changes land on their own turns, the later turns applied again on top) or discard."
  message: "The edited message the question names; the first where left out."
---
Answers the keep-or-discard question the previous build left a chat paused on: the answer is kept, and at once the held turns' changes land on their own turns with the later turns applied again on top, as the Migration page's press does. It is the user's choice and is answered once: an answered question is refused. These are the user's own acts on the Migration page: ask them first, say what will be written, and call this once they have said yes.
