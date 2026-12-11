---
description: session_say as the model is told it - what the tool does, and what each of its arguments is.
doing: saying the user's word to a session
arguments:
  session: "The session, by its key (@gm, @keeper, @character: and an id), by whom it plays, or by its id as sessions_list gives it."
  text: "The user's word, as they gave it."
  wake: "true wakes the session to it now. false, or left out, leaves it to be read when the session next works."
---
Says the user's own word to one session of the chat, as the Sessions page does: to a head, to the narrator, to a person. It reaches that session and nobody else. The Author is not told of it: it learns what the user said to a lane if the user tells it, when it looks in on that lane, or when that lane passes it on. Say to the user that this is so. What is said to a person's session is said to that person: say only what they could be told.
