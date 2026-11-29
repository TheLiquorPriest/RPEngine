---
description: turn_request_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a model call's request
arguments:
  turn: "The turn's id, as turns_list gives it."
  path: "The request's file below the turn's folder (a run's `requests`), as turn_read lists it."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads one model call's request of a turn, rebuilt exactly as it was sent: its messages and its tools. Where it cannot be rebuilt the answer says so and shows nothing. What is longer than one answer holds comes as an outline, to read further into with `at`, or in pieces with `offset`. It is what the model was shown, so it holds the story's secrets: it is the user's to read. It changes nothing.
