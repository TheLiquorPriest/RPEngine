---
description: owner_job_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a job
arguments:
  job: "The job's id, as owner_jobs_list gives it."
---
Reads one of the user's jobs whole, as the Jobs page opens it: its record (its agent, its brief, its state, what it was given, the limits it was started with, what it spent, its report, and the limit it stopped at or the question it asks), what it was told as it went (the looks made, what was improvised and the rules that fired), and what it changed: each change it recorded, with its id, its lane and operation, its value, who decided it, where it came from, how sure it is, whether it applied, and the changes of the user's that undid it. A job's changes are undone with owner_job_change_undo. Nothing is changed.
