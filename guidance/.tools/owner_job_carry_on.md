---
description: owner_job_carry_on as the model is told it - what the tool does, and what each of its arguments is.
doing: carrying on a job that stopped at a limit
arguments:
  job: "The job's id, as owner_jobs_list gives it."
  limits: "How much more of each limit, as an object of whole numbers above 0: calls, tokensIn, tokensOut, tokens, time (seconds) and askAt; none named gives none more."
---
Carries on a job that stopped at one of its own limits, as the Jobs page's Continue does, from its own session where it stood, with more of each limit named. A job that asks whether to go on is answered with owner_job_answer. It spends tokens on the user's account and goes on until it meets a limit again, so ask the user first, naming how much more.
