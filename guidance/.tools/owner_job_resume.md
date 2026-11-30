---
description: owner_job_resume as the model is told it - what the tool does, and what each of its arguments is.
doing: resuming a job
arguments:
  job: "The job's id, as owner_jobs_list gives it."
  connection: "A connection by its name or id for its first agent's calls from here on. Left out, the one it ran on."
  model: "A model on that connection. Left out, the connection's own."
  effort: "The effort its first agent thinks at from here on. Left out, as it was."
  from: "A point's call of its work: the work goes back to just after it. What its tools wrote after that point stays written. Left out, it goes on from where it stopped."
  more: "More of its limits, each a whole number above 0, added to what it had."
  "more.calls": "Model calls."
  "more.tokensIn": "Tokens sent."
  "more.tokensOut": "Tokens written."
  "more.tokens": "Tokens together, as the day's job tokens are counted."
  "more.time": "Seconds."
  "more.askAt": "The tokens at which it is held and the user is asked whether to go on."
---
Resumes a job a restart interrupted, or one that failed or was cancelled, as the Jobs page's Resume does, from its own session, with what it had done and spent; on another connection, model or effort, or from an earlier point, where the arguments say. It spends tokens on the user's account, so ask the user first.
