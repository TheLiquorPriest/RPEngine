---
description: thing_page as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a thing's page
arguments:
  thing: "The thing's id, as things_browse gives it."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads a thing's page as the things browser opens it: what it is, where it stands, who has it and why, what it holds, its rest and its history, with the pickers that go with it. An id that is no thing is refused. It changes nothing.
