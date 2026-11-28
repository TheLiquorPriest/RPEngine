---
description: owner_job_cancel as the model is told it - what the tool does, and what each of its arguments is.
doing: cancelling a job
arguments:
  job: "The job's id, as owner_jobs_list gives it."
---
Cancels one of the user's jobs, as the Jobs page does; one that has ended already is given as it ended. The user is asked first: say which job, what its agent was doing and where it stands, and that what it already recorded stays (its changes are undone with owner_job_change_undo); call this only on their yes. A cancelled job is started again with owner_job_again.
