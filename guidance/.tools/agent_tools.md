---
description: agent_tools as the model is told it - what the tool does, and what each of its arguments is.
doing: reading an agent's tools
arguments:
  agent: "The agent's name, as agents_list gives it."
---
Reads the fixed list of tools an agent's requests carry in a chat, as the Agents page shows it: each tool as declared, with its description, the whole list's size in tokens against the most the user allows (`tools.fixedTokens`; a list over it is marked and nothing is refused), and every tool the registry holds in that chat, with its family and whose it is: RPH's own, the host's, or the user's. A tool a definition lists that nobody registers is not offered to the agent; this is where to see that. Nothing is changed. The list is changed with agent_save.
