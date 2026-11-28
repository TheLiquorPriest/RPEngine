---
description: build_jobs_list as the model is told it - what the tool does, and what each of its arguments is.
doing: listing a world's Build jobs
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
---
Lists the user's Build jobs for a world, oldest first, as the Jobs panel does: each with its id, its kind, where it stands (running, done, failed, cancelled, or interrupted: it was running when RPE stopped, and holds what it proposed by then), how far it is, what it says, when it last changed, and how many proposals it holds. A job is read whole with build_job_read. Nothing is changed.
