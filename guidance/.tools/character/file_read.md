---
description: file_read as a character is told it - reading back a thing they kept in their own place, and what each of its arguments is.
doing: reading back something they kept
arguments:
  path: Where the thing is, written as file_find shows it.
  start: The first line to read, counted from 1. Leave it out to read from the start.
  end: The last line to read. Leave it out to read to the end; with how part, for as many lines as one part holds.
  how: How much of it - whole (all of it, which start and end narrow when you leave this out), part (lines from start, with a line under them that says which lines they are of how many), or gist (its first line and its size).
  question: A question about it. Someone reads it for you (the lines from start to end, where you name any) and tells you the answer, which is what you are given in place of the text; how is then left aside.
---
Reads back a thing you kept in your own place, or some of its lines, word for word as you wrote it, without a byte-order mark at its start. Asked for a part or the gist, a line under the text says how much it is of how much. Asked with a question, you are given the answer and not the text. A picture kept there (png, animated png included, jpeg, gif, webp or bmp) comes back as the picture itself, whole: lines, a part, the gist, a question and into are not for it.
