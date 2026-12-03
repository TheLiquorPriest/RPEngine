---
description: files_list as the model is told it - what the tool does, and what each of its arguments is.
doing: listing the files
arguments:
  folder: "The folder to list, as the Files page names it: `@shipped/...`, `@global/...`, `@character/...`, or a path of the chat's own level (the empty name is its top). Left out, the top of the level."
  search: "Words to look for in the names of the files and in what they say. Left out, the folder is listed instead."
  limit: "How many entries to give on this page. Left out, the page size the user set in Settings."
  after: "Where the last page ended (the `next` it gave): the entries after that."
  level: "Which level's top to list when no folder is named: shipped, global, character or chat. A folder named carries its own level."
---
Lists a folder of the user's files, a page at a time, or searches them by name and by text, as the Files page does. Each entry says its name, its path, whether it is a folder, the level it stands at, and for a file its kind, its size, whether it applies to this chat, whether its name is switched off, whether the user may edit it, which shipped file it stands in place of, whether that shipped file has changed since the user wrote theirs, what RPH holds it out for, and what it found wrong in it. A page that does not reach the end gives `next`: ask again with it as `after`. Nothing is changed.
