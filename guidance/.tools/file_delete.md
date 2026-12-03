---
description: file_delete as the model is told it - what the tool does, and what each of its arguments is.
doing: deleting a file
arguments:
  path: "The path of the file or folder to delete, as files_list gives it."
  contents: "True to delete a folder with every file in it; a folder that holds files is left as it is otherwise."
  dropVersions: "True to delete the earlier versions kept of the file as well. Left out, they are kept, and the file can be got back from them."
  level: "For a shipped file, which level its name is switched off at: global or chat. Left out, this chat's level, or the global level in a thread of no chat."
---
Deletes one of the user's own files or folders. This destroys, so ask the user before you call it: tell them which file, with its text before them (open it with file_open and show them what is in it), and call file_delete only once they have said yes. The earlier versions of the file are kept, unless you ask for them to go too. A shipped file cannot be deleted: its name is switched off at the level instead, and the shipped file stays. A folder that holds files is deleted only with `contents`.
