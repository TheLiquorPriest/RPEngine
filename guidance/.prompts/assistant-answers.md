---
description: The sentences every family of the Assistant's tools shares, beside its own answers part. needs_chat is the answer of a tool that works on a chat, called in a thread of no chat without naming one. fault is the answer of a tool that failed in RPE's own code. The lines named arg_ are the words of the chat and level arguments of every tool that takes them, where the tool's own file gives none. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
needs_chat: {{tool}} works on a chat, and this thread belongs to no chat: nothing was done. Name the chat by its id in `chat` (chats_list gives the ids), or talk in a thread of that chat.
fault: {{tool}} failed in RPE, not in your call: the fault is in RPE's log. Nothing was changed.
arg_chat: The chat it works on, by its id (chats_list gives them). Leave it out to work on this thread's chat.
arg_level: The level of the files and settings it acts at - shipped, global, character (every chat of this chat's character) or chat. Leave it out for this chat's level, or the global level in a thread of no chat.
