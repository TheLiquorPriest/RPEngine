---
description: owner_job_pause as the model is told it - what the tool does, and what each of its arguments is.
doing: pausing a running job
arguments:
  job: "The job's id, as owner_jobs_list gives it."
---
Pauses a running job, as the Jobs page's Pause does: every agent of its run waits at its next call until owner_job_release lets it go. A job that is not running, or paused already, is told so.
