---
description: chat_upgrade as the model is told it - what the tool does, and what each of its arguments is.
doing: moving a chat to a later revision of its world
arguments:
  chat: "The chat's id; left out, this thread's chat."
  to: "The revision to move to, from the world's history; left out, the head of the world the chat plays."
  apply: "True to move the chat; left out or false, to read what the move would bring in without changing anything."
  merge: "The user's picks, by entity, as the preview gives each change its default; a change not named takes its default."
---
Without `apply`, reads what moving the chat to a revision of its world would bring in, entity by entity and part by part, each with the pick it defaults to and why, as the Chats page's Upgrade preview does: read it to the user in plain words. With `apply` true it moves the chat from its next turn, with the user's picks (each change not named takes its default): their own change, placed after the newest reply while a run goes on; the turn that runs now keeps the revision it started with, and the next plays the new one. What play changed since stays as played. The answer gives the id that chat_upgrade_undo takes. Preview first, and apply only on the user's yes. To choose change by change the user does it on the page's Chats.
