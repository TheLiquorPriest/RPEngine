---
description: story_coverage as the model is told it - what the tool does, and what each of its arguments is.
doing: reading what the record covers of the chat
arguments:
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads the Story page's coverage: every stretch of the chat's messages with the same marks (covered by the record, by a beat, by a summary), in and out of the prompt's window, each message hidden, the window's edge, and how many messages above that edge the record does not cover. It says where the company reads the story from the record, and where from the chat.
