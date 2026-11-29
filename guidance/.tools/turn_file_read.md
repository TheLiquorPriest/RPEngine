---
description: turn_file_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a file of a turn's folder
arguments:
  turn: "The turn's id, as turns_list gives it."
  path: "The file's path below the turn's folder, as turn_read lists them under its folder."
  offset: "Where to begin reading the file's text, a piece at a time, when it is longer than one answer holds."
---
Reads one file of a turn's folder as text, as the Turns page opens it: what the turn's agents wrote (their notes, their records) and what RPE kept of its calls. No path leaves the folder. What is longer than one answer holds comes in pieces, the answer giving where to read on. It changes nothing; a model call's request, as it was sent, is turn_request_read.
