---
description: owner_job_start as the model is told it - what the tool does, and what each of its arguments is.
doing: starting a job for the user
arguments:
  agent: "The agent definition it runs as, by name (agents_list gives them)."
  brief: "Its task, in full. Its agent sees nothing of this conversation, only this and what it is given."
  attach: "What to give it in full beside the task, each by name, as an agent's attachments are named."
  for: "The purpose it is started for, one its definition names under `purposes:`: its agent is handed that list in place of what the definition gives every start."
  leave: "Names of what it would be handed that this start leaves out."
  limits: "Limits of its own for this job, each a whole number above 0, holding in place of the setting's."
  "limits.calls": "Model calls."
  "limits.tokensIn": "Tokens sent."
  "limits.tokensOut": "Tokens written."
  "limits.tokens": "Tokens together, as the day's job tokens are counted."
  "limits.time": "Seconds."
  "limits.askAt": "The tokens at which it is held and the user is asked whether to go on."
  chat: "The chat it is of, by its id. Left out, this thread's chat; a thread of no chat starts a job of no chat."
---
Starts a job as the user's own, as the Jobs page does: tied to no turn, of a chat or of none, with any agent definition in force. It reaches the Assistant's tools as a thread does, and takes the spoiler gate of this thread or job: open here, open there. What it records are the user's own changes of the chat, which take effect before the first turn that begins after the job ends and stay when turns are swiped or deleted. A job spends tokens on the user's account: start one on their word, and tell them what limits it was given. Where RPE starts nothing (jobs are switched off, the day's count or tokens are reached, there is no such agent or no model for it, a limit is not a whole number above 0, or a hook of the user's keeps it from starting) the answer says why and nothing is started. The answer gives the job; follow it with owner_job_read, stop it with owner_job_cancel. RPH's own job_start starts jobs for an agent; this is the user's.
