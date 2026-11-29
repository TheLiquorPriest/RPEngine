---
description: usage_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading what a span of calls spent
arguments:
  chat: "Only this chat's, by its id: its turns, for a span of turns; its calls, for a span of time. Left out: every chat's, and the calls of jobs of no chat."
  turns: "A span of turns: the calls of this many of the newest turns played, each turn's runs' and its jobs' alike, among the turns received at or after `from` and before `to` where those are given."
  from: "In milliseconds since 1970: for a span of time, only the calls that began at or after it; for a span of turns, only the turns received at or after it."
  to: "In milliseconds since 1970: for a span of time, only the calls that began before it; for a span of turns, only the turns received before it."
  offset: "For the sums by day: the minutes east of UTC the days are counted in; 0, UTC, when left out."
---
Reads what a span of the user's model calls spent, as the Usage page does, in all and by definition (agent), by operation (what the calls were for), by part (what each request was made of), by chat and by day: the calls of the newest turns (`turns`), their jobs' among them, or the calls that began in a stretch of time (`from`, `to`). Every figure is a count of tokens, with the weighted figure the settings give each kind of token (`usage.weights.*`), which each answer gives with it. It is never money. Where the rows are kept for a limited time the answer says for how long. Nothing is changed.
