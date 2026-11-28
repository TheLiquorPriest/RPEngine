---
description: build_job_apply as the model is told it - what the tool does, and what each of its arguments is.
doing: applying a Build job's proposals to the draft
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  job: "The job's id, from build_jobs_list."
  proposals: "The ids of the proposals the user accepts, from build_job_read; left out, all but those with problems."
  version: "The draft version you last read, from world_draft_read; left out, the draft as it stands when the call is made."
---
Applies a job's accepted proposals to the world's draft, as Build's review does when the user presses Apply: each proposal's value goes into its collection under its key, replacing an item there by that key; an AI-written lore entry counts as reviewed once applied; and the lookup terms and topics accepted lore entries join are merged into the draft's table in the same write. It is one write: all of it lands or none, and a write in between is refused, not overwritten. It writes the draft only; a commit (world_draft_commit) makes it the head. The job must have ended. Apply only the proposals the user accepted, on their word, after you have read them what each adds or replaces.
