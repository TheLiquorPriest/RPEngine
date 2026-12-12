---
description: agent_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading an agent as it resolves
arguments:
  agent: "The agent's name, as agents_list gives it."
  as: "A way it is run, to read it as it resolves for that way: session, helper, job, fork, reader or talk."
  for: "A purpose it is run for (table, take-in, referee and the like), to read it as it resolves for that purpose."
  file: "One file of its folder, to read that alone: agent, config, tools, skills, permissions, context; or a part of its words: identity, system-prompt, a part by its name, or own for the user's own words."
---
Reads one agent as it resolves: for each file of its folder, each key with its value and the file and the level that value comes from; the parts of its words in the order they are laid, each with its level and its size; the user's own words for it, where there are any; and, where a definition saved whole on an earlier build stands in its place, that it does, with what splitting it would carry and what it would leave. With `as` or `for`, it is read as it resolves for that one way of running it. This is what agent_save changes, so read it before you change it, and tell the user what it says now. Nothing is changed.
