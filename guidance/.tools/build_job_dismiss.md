---
description: build_job_dismiss as the model is told it - what the tool does, and what each of its arguments is.
doing: forgetting an ended Build job
arguments:
  job: "The job's id, from build_jobs_list."
---
Forgets one of the user's own Build jobs that has ended, with its result, as the Jobs panel does: its proposals cannot be applied after, and a job still running must be cancelled first. The user is asked first: say which job and what proposals it still holds; call this only on their yes.
