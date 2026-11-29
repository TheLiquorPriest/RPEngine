---
description: world_attach as the model is told it - what the tool does, and what each of its arguments is.
doing: attaching a world to a chat
arguments:
  world: "The world's id, from worlds_list."
  chat: "The chat's id; left out, this thread's chat."
---
Attaches a world to a chat, as the Worlds page's Attach does: a chat that plays no world takes the world's head revision from its next turn (a turn that runs now keeps the state it started with), and the world's lore book joins the chat. A chat whose world was deleted takes it from the revision it played; one that plays another world is told where it stands and nothing is changed. The answer says whether it took, the revision, and whether a turn runs now. It is the user's own change to a chat they play: ask before you attach, naming the chat and the world, and attach only on their yes. The page has no Undo of it.
