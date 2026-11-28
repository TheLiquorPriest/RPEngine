---
description: turns_list as the model is told it - what the tool does, and what each of its arguments is.
doing: listing a chat's turns
arguments:
  limit: "How many turns to give: the setting `turns.page` when left out, and at most `turns.maxPage`."
  before: "A turn's id: the turns older than it are given. The turn of the last row read, to read on."
---
Lists a chat's turns, newest first, as the Turns page does, a page at a time. Each comes with its id, its kind, whether it is on the chat's path, the message it was played for, how it stands, its marks, its moments, what its runs spent together (in tokens), the jobs its runs started with what each spent, what the kept rows of its calls weigh, and each of its runs by itself: its kind, where it stands, its error, its moments and its own spend. Where there are older turns the answer says so. A turn is read whole with turn_read. Nothing is changed.
