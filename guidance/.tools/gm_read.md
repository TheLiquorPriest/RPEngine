---
description: gm_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading the GM view
arguments:
  part: "What to read: outline (the default: how many each part holds), roster, one part of the GM view (entities, kinds, tiers, lifeStates, domains, classifications, places, tracks, relationTypes, money, orgs, encounter, routineRoles, edits, refused, held), day (one person's day as the GM sees it; name them as `id`), routines_changed (whose routines or schedules this chat changed), or own_values (how this chat plays now: its realism, claims and checks, which the player may see)."
  id: "One entity, party or organization of entities, money or orgs, or the person for day, by id or name."
  ids: "Several of them, by id or name, joined by commas."
  kind: "Only those of this kind or one extending it (entities, money or roster)."
  day: "With part day: the day's index. Left out, today."
  path: "A JSON pointer into what the part holds, to read one piece of it: /0/name, or /tracks/errand. A list's item may be named by its id or its name instead of its index."
  from: "To page a list or an object at the path: the first entry to give, counting from 0."
  limit: "To page: how many entries to give."
---
Reads the GM view of the chat as it stands at its latest message: everything, secrets included, as the GM page shows it to the user. Read the outline first: the whole view is large, so name one part, and one person or party in it, or a path, or a page. Each answer says what it holds and where to read on. This shows what the player's character does not know, so it is given only while the thread's spoiler gate is open; with the gate shut the answer says so and nothing is read (own_values is the player's own settings, and is given either way). The characters' minds are not in this view: the Cast page shows them. Nothing is changed.
