---
description: bootstrap_start as the model is told it - what the tool does, and what each of its arguments is.
doing: starting a chat's bootstrap
arguments:
  relive: "How much of the past the characters relive, one of the words the start offers (bootstrap_status gives them, each with what it means). Left out, as the skill decides."
  tokenLimit: "The tokens at which this job asks whether to go on, counted as the bootstrap counts them. Left out, the setting `bootstrap.askAtTokens`."
---
Starts a chat's bootstrap job, as the chat's page does: taking on a story with a past. A job led by the Author goes over the chat's past and records it (the lore index, the story record, the cast, the horizon, each principal's base and memories). The user chooses how much of the past the characters relive, and may set a token limit; reliving more costs more, and the choice is theirs. A second start while one is under way begins a second job. Where RPE starts nothing (the skill is switched off, jobs are off, a limit is reached) the answer says why. Follow it with bootstrap_status and owner_job_read.
