---
description: storage_tidy as the model is told it - what the tool does, and what each of its arguments is.
doing: tidying what RPE keeps
arguments:
  plan: "The plan storage_plan gave for what: tidy, which the user has seen."
---
Takes away every kind RPE keeps that is past what its setting keeps, in one step, as "Tidy now" does on the Storage page: closed sessions' folders past what is kept, workspace files untouched for their days, old turn folders, decided suggestions and note versions past what is kept, and the empty folders RPE drew. This removes files for good. The user is asked first: call storage_plan with what: tidy, tell them which places would go and how many files and bytes, and call this only on their yes, with that plan. It takes exactly what the plan said, or nothing if the tree has changed since, and says so then. Never the user's own files, the notes, what the migration carried, a session open or at work, or anything of a chat while a turn of it goes on.
