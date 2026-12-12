---
description: agent_tools as the model is told it - what the tool does, and what each of its arguments is.
doing: reading an agent's tools
arguments:
  agent: "The agent's name, as agents_list gives it."
  as: "A way it is run, to read its tools for that way."
  for: "A purpose it is run for, to read its tools for that purpose."
---
Reads an agent's tools in a chat, as the Agents page shows them: each tool it holds from its first call, as declared, with its description; the size of that list in tokens against the most the user allows (`tools.fixedTokens`; a list over it is marked and nothing is refused); each family and tool within reach of its search, and each that is off; and for each, the file and the level that decides it. Every tool the registry holds in that chat is listed with its family and whose it is: RPH's own, the host's, or the user's. A tool its files name that nobody registers is not offered to it; this is where to see that. Nothing is changed. One tool is changed with agent_save, as a key of the file tools.
