---
description: The sentences the Assistant's definitions tools answer with (agents_list, agent_read, agent_save, agent_tools, agents_given). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
agents_listed: {{n}} {{#one}}definition{{/one}}{{^one}}definitions{{/one}} in force, each with its file and level, its tools, what it reads and is given, and what it runs on.
agents_none: No agent definition is in force here.
agent_unknown: No agent named {{agent}} is in force here. agents_list gives the agents.
agent_read: {{agent}} is defined in {{path}}, a file of the {{level}} level, given whole with its row.
agent_nothing: Nothing was saved for {{agent}}: name a `model`, `tools`, `reads`, `given` or `body` to change.
agent_saved: {{agent}} is saved as the user's own file {{path}} at the {{level}} level.
agent_kept: {{kept}} is written over several lines in its file and was left as it was.
agent_unregistered: Nobody registers {{tools}}, so {{tools}} is not offered to the agent.
agent_tools: {{agent}}'s requests carry {{n}} {{#one}}tool{{/one}}{{^one}}tools{{/one}}, {{tokens}} tokens of the {{most}} the user allows; the registry holds {{registered}}.
given_read: What each agent definition in force for the chat {{chat}} is given by name is in the data{{#at}} (at {{at}}){{/at}}, with the names nothing provides under `missing`.
read_outline: What is at {{#at}}{{at}}{{/at}}{{^at}}the top{{/at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with `at`, or in pieces with `offset`.
read_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
read_bad_pointer: The pointer {{at}} cannot be read: {{why}}
read_nothing_at: The answer holds nothing at {{at}}.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to read or write definitions here, so nothing was done.
