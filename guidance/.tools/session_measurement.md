---
description: session_measurement as the model is told it - what the tool does, and what each of its arguments is.
doing: reading one report of the session measurement
arguments:
  id: "The report's id, as session_measurements gives it."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads one kept report of the session measurement whole, as it was sent: the three carry modes as played (each turn's tokens, time and calls, totals and medians, each planted decision with its check and the judge's answer, the look-ups and the repeated ones). It changes nothing.
