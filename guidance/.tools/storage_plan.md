---
description: storage_plan as the model is told it - what the tool does, and what each of its arguments is.
doing: planning a prune
arguments:
  what: "What a prune would take: turns (a chat's old turn folders), sessions (a chat's closed sessions' files, whatever is kept), chat (a deleted chat's other files), rows (a deleted chat's rows), derived (a chat's derived rows), suggestions and versions (decided suggestions and note versions past what is kept), backup (the backup or copy of the database named), closed-sessions, workspace, job-sessions and empty-folders (each by its setting), or tidy (every kind by its setting at once: Tidy now)."
  chat: "The chat a prune of turns, sessions, chat, rows or derived is of, as chats_list gives its id; left out for a prune by a setting, which is of every chat with no turn going on."
  name: "For backup: the file's name in the backups folder, as backups_list gives it."
---
Says what a prune would take, as the Storage page does before it takes anything: which places would go, of what kind, how many files and how many bytes, and a plan that stands for exactly those places. Nothing is removed. The plan is what storage_prune (or storage_tidy, for tidy) takes; it is good only while the tree is as it was when the plan was made. Tell the user what would go, in words, and ask before taking it.
