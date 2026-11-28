---
description: file_save as the model is told it - what the tool does, and what each of its arguments is.
doing: saving a file
arguments:
  path: "The file's path, as files_list gives it. A shipped file is never changed: saving it makes the user's own file of that name at the level."
  text: "The whole new text of the file."
  hash: "The hash file_open gave for this path when you read it. A file that has changed since is not written over."
  level: "The level the user's own file is written at: global, character or chat. Left out, this chat's level, or the global level in a thread of no chat."
---
Saves the whole text of a file as the user's own, at a level, as the Files page's Save does. A file of the shipped level is not changed: the save makes the user's own file of that name at the level. The hash you send is the one you read; where the file has changed since, nothing is written, and the answer gives its hash now, so that you open it again and save from what it holds. The text it replaced is kept as an earlier version, as many as the user set in Settings. A file RPH reads is checked as the page checks it, and what it finds wrong is given with the answer. A new file is made with file_new.
