---
description: weather_set as the model is told it - what the tool does, and what each of its arguments is.
doing: setting the weather
arguments:
  region: "A weather region, or a place, for the region it lies in."
  state: "The weather, as the region's climate names its states: rain, fog, snow and the like. Leave it out when you give stages."
  temp: "The temperature that goes with it, as the world counts it."
  minutes: "How long the weather holds before the climate takes over again."
  until: "In place of minutes: what ends the hold, in words (until the front passes, until the story says so), or a time."
  stages: "A pattern with a course, in place of one state: its stages in order, each with its state, its temp, and its minutes or what it lasts until."
  source: "Where it comes from: from is prose, lore, author, gm, character, player, default or improvised; lore, message and roll cite an entry, a message or a roll by id."
  trial: "true tries the call: the answer says what it would do, and nothing is kept. A name makes the call in your trial of that name, where it stands on the calls made in it before, and nothing of it is staged until the trial is kept."
  precision: "How exact: exact, approximate, vague or unknown."
  standing: "How it stands: established, proposed or assumed."
---
Sets the weather of a region now, held for a time if asked: one state with its temperature, or a pattern of stages that runs its course. A pattern that is held stands until its course ends or what it waits on comes, and the world's own step does not draw over it. weather_read answers what the weather is at an hour and where in its course it stands. The answer says what changed; given as a receipt, it leaves how the region now stands to the file it names.
