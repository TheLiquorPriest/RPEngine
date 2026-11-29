---
description: world_chats as the model is told it - what the tool does, and what each of its arguments is.
doing: listing the chats that play a world
arguments:
  world: "Only the chats that play this world, by its id as worlds_list gives it."
  chat: "Only this chat, if it plays a world."
---
Lists the chats that play one of the user's worlds. A chat plays a world when RPE's record of the chat names it: it is the chats whose `world` is true in chats_list, and this tool says which world each plays. With `world`, only that world's chats, counted in the answer; with `chat`, only that chat; with neither, every chat of every one of the user's worlds, each once with its world, and the answer says how many play each world (`worlds` in the data): the number at the head of that answer is all of them together, not one world's. Each chat comes with its name, the world and the revision it plays now, the world's head, and whether it is behind it (a newer revision exists than it plays), and why a chat cannot be moved on where it cannot. Two worlds may share a name: tell them by id. A chat RPE's record names a world for but whose state RPE cannot read is not listed: the answer says how many, and their ids are under `unreadable`. Read it before you delete a world or move a chat on. Nothing is changed.
