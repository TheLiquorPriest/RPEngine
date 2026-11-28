---
description: file_open as the model is told it - what the tool does, and what each of its arguments is.
doing: opening a file
arguments:
  path: "The file's path, as files_list gives it: `@shipped/...`, `@global/...`, `@character/...`, or a path of the chat's own level."
  line: "The first line to read, counting from 1. Left out, the first."
  lines: "How many lines to read. Left out, the number the user set in Settings."
  offset: "To read by bytes instead: the byte to start at. Give `length` with it."
  length: "To read by bytes instead: how many bytes."
  level: "Not used: the path names the level."
---
Opens a file and gives its text, in pieces: a short file whole, a long one the lines (or the bytes) asked for, with whether it goes on. It also gives the file's hash, which names the text as it stands now: send it as `hash` when you save the file, so that nothing written since is lost. Nothing is changed.
