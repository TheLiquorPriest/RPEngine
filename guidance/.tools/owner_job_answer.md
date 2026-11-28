---
description: owner_job_answer as the model is told it - what the tool does, and what each of its arguments is.
doing: answering a job that asks whether to go on
arguments:
  job: "The id of the job that is asking, as owner_jobs_list gives it (its state is asking)."
  go: "`on` to let it go on in its own session, `end` to end it with what it has."
  askAt: "With `go` on: the tokens at which it asks next, counted as the job counts them. Left out, it asks no more."
---
Answers a job that is held at its token limit and asks the user whether to go on, as the Jobs page does: it goes on in its own session to the point it asks at next, or ends with what it has, which it keeps. A job that is not asking is refused in words. Put the question to the user, with what the job has spent and what it recorded, and answer on their word. For a bootstrap job, bootstrap_answer is the tool.
