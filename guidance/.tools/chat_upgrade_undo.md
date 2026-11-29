---
description: chat_upgrade_undo as the model is told it - what the tool does, and what each of its arguments is.
doing: taking a chat's upgrade back
arguments:
  chat: "The chat's id; left out, this thread's chat."
  edit: "The id the upgrade's answer gave."
---
Takes an upgrade of the chat back, whole, as the page's Undo does: the chat goes to the revision it came from, from its next turn; what play changed since stays as played. It says whether it was taken back, and why not where it was not. The user's own change: undo it on their word.
