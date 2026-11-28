---
description: file_new as the model is told it - what the tool does, and what each of its arguments is.
doing: making a file
arguments:
  path: "The new file's path (or the new folder's), as the Files page names it. A shipped file's path makes the user's own file of that name at the level."
  text: "The text to start the file with. Left out, a blank file."
  fromShipped: "True to start from the shipped file of the name, text and all, instead of from `text`."
  folder: "True to make a folder."
  level: "The level it is made at: global, character or chat. Left out, this chat's level, or the global level in a thread of no chat."
---
Makes a file of any kind, or a folder, as the user's own at a level: blank, from the text you give, or from the shipped file of its name. A file that is there already is never written over: the answer says so, and file_save changes it. Nothing shipped is changed.
