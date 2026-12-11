---
description: file_switch as the model is told it - what the tool does, and what each of its arguments is.
doing: switching a file off or on
arguments:
  path: "The file's path, as files_list gives it. A shipped file may be switched off, and on again."
  off: "True to switch the file's name off; false to switch it on again."
  hook: "For a file of hooks: the name of the one hook to switch, as the file names it. Left out, the file's own name."
  level: "Where it is switched: chat (this chat alone) or global (every chat). Left out, this chat's level, or the global level in a thread of no chat."
---
Switches a file off, or on again, by its name, as the Files page's switch does: while it is off, RPH does not read a file of that name in the chats the level covers (every chat at the global level, this chat at the chat's), and once it is on, it reads it again. No file is changed or deleted: only the name is listed in the level's `stack.off`. An agent is switched by `enabled` in its own `agent.yml` at the level. The answer says where it is switched and the file as the list shows it now.
