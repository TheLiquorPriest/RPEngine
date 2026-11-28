---
description: bootstrap_answer as the model is told it - what the tool does, and what each of its arguments is.
doing: answering a bootstrap job that asks whether to go on
arguments:
  job: "The id of the bootstrap job that is asking (bootstrap_status gives it with its question)."
  go: "`on` to let it go on in its own session, `end` to end it with what it has."
  more: "With `go` on: how many more tokens before it asks again. Left out, its token limit again."
---
Gives the user's word to a bootstrap job of the chat that waits for it at its token limit, as the chat's page does: it goes on in its own session, asking again after `more` tokens, or ends with what it has, which it keeps. A job that is not this chat's bootstrap job, or does not wait, is refused in words. Put the question to the user with what the job has spent and recorded, and answer on their word.
