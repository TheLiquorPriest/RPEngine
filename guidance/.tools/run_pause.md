---
description: run_pause as the model is told it - what the tool does, and what each of its arguments is.
doing: holding a turn's run, or letting it go on
arguments:
  turn: "The id of the turn whose run is to be held or let go, as runs_list or turns_list gives it."
  resume: "True to let a run go on where the user's pause held it; left out or false, to hold it."
---
Holds a turn's run before its next model call, as the Pause control does: the call in flight finishes, and Stop still stops it. With `resume` true it lets a run go on where the pause held it. It says whether anything was done: a turn that is not running, or a run that is not held, is told as it is. The user's pause is their own control of the run; use it on their word.
