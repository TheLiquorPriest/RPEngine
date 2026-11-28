---
description: storage_prune as the model is told it - what the tool does, and what each of its arguments is.
doing: pruning what RPE keeps
arguments:
  what: "What to prune, as storage_plan takes it: turns, sessions, chat, rows, derived, suggestions, versions, backup, closed-sessions, workspace, job-sessions or empty-folders."
  chat: "The chat a prune of turns, sessions, chat, rows or derived is of; left out for a prune by a setting, which is of every chat with no turn going on."
  name: "For backup: the file's name in the backups folder."
  plan: "The plan storage_plan gave for these very arguments, which the user has seen."
---
Takes away what storage_plan said a prune of `what` would take, as the Storage page's presses do: for good. A backup named is removed from the backups folder, and a deleted chat's rows are not kept. The user is asked first: call storage_plan, tell them which places would go and how many files and bytes, and call this only on their yes, with the same arguments and that plan. It takes exactly what the plan said, or nothing if the tree has changed since, and says so then. Never the user's own files, the notes, what the migration carried, a session open or at work, a backup that is not named, or anything of a chat while a turn of it goes on.
