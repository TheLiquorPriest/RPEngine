---
description: build_job_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a Build job
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  job: "The job's id, from build_jobs_list."
  at: "A JSON pointer into the job: /result/proposals for its proposals, /result/proposals/3 for one, /result/turns/2 for a run's turn; the whole job when left out."
  offset: "For a value longer than one answer holds: where in its JSON text to read from, as the outline says."
---
Reads one job whole, or at a JSON pointer: its input, its status and its result. A model job's proposals each give an id, the collection and key it writes, the value, its source, its confidence and a note (for lore, the lookup terms and topics it joins; for routines, the person it is for and what it cites), and any problems the checks found against the draft: read them to the user, in plain words, with what you would accept and why. A playtest's or a world check's result is its turns with the lint. A value longer than one answer holds (the setting `engine.worldChars`) is answered as an outline to read further into, or in pieces by `offset`. Nothing is changed.
