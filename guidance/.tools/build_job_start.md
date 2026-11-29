---
description: build_job_start as the model is told it - what the tool does, and what each of its arguments is.
doing: starting a Build job
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  kind: "Which job: import_lore, index_text, refine, describe_map, propose_routines, playtest or check_world."
  bookIds: "import_lore: the World Info books to read, by id."
  text: "index_text: the text to split into lore entries."
  instructions: "refine: what to change, in words."
  scope: "describe_map: the id of the place the map draws."
  prose: "describe_map: the place's description, to draw from."
  mapId: "describe_map: the map's id; by default the place's id and _map."
  owners: "propose_routines: the people and groups to propose routines and schedules for, by entity id; left out, everyone it may read."
  after: "propose_routines: to continue a pass, the person or group after which it starts (the `next` an earlier pass answered)."
  turns: "playtest: what the player types, one entry per turn."
  days: "check_world: how many days to simulate; its default where left out."
---
Starts one of Build's background jobs on a world, as the Jobs panel does; it answers the job's id at once and runs on, and the user's page hears each change. A model job (import_lore, index_text, refine, describe_map, propose_routines) asks the user's helper model and costs its calls; playtest and check_world run the engine alone, with no model. A job proposes and writes nothing into the world: its proposals are read with build_job_read and applied to the draft with build_job_apply. Each kind takes only the inputs named above for it, and the job home refuses what it does not take, in its own words, as it does a job started beyond `build.jobs.atOnce`. Start one on the user's word, saying what it is for and what it costs.
