---
description: suggestions_list as the model is told it - what the tool does, and what each of its arguments is.
doing: listing the agents' suggestions
arguments:
  chat: "The chat whose suggestions to list, by its id (chats_list gives them). Left out, this thread's chat, or every chat's in a thread of no chat."
  state: "Only the suggestions that are open (waiting on the user), accepted or dismissed. Left out, every one."
---
Lists the suggestions the agents made for the user's files, newest first, as the Files page lists them. Each comes with the agent that made it, the file it would change, the whole text it proposes, why, where it stands, the lines it would change in the file as it is now, and the levels accepting it may write at. Nothing is changed; an agent files a suggestion and never decides one.
