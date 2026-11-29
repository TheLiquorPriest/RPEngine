---
description: owner_job_change_undo as the model is told it - what the tool does, and what each of its arguments is.
doing: undoing what a job changed
arguments:
  job: "The job's id, as owner_jobs_list gives it."
  change: "The id of the one change to undo, as owner_job_read gives it. Left out, everything the job recorded that no change of the user's undid yet is undone, the newest first."
---
Undoes what a job recorded, as the user's own, as the Jobs page does. The changes that reverse it are recorded at the chat's head, citing what they undo; nothing recorded is taken away. The answer gives the ids of the changes it recorded, and what is left that could not be reversed (a part a later change has written since, or one with no reversal), each in a sentence. Say exactly which change you would undo and what it reverses before you do it, and do it on the user's word.
