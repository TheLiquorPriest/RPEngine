---
description: run_stop as the model is told it - what the tool does, and what each of its arguments is.
doing: stopping a turn's run
arguments:
  turn: "The id of the turn whose run is to stop, as runs_list or turns_list gives it."
---
Stops a turn going on now, as the Stop control does: where its reply is not out Lumiverse is told first, and the generation ends as stopped, keeping what it had; the run stops where it stands, and what it recorded before stays. It says whether the turn was running. The user is asked first: say which turn, what its agents are doing and that the run ends where it stands; call this only on their yes. A job's run is stopped with owner_job_cancel, not here.
