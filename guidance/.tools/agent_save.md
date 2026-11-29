---
description: agent_save as the model is told it - what the tool does, and what each of its arguments is.
doing: saving an agent's definition
arguments:
  agent: "The agent's name, as agents_list gives it."
  model: "The connection its header names, by the connection's name (connections_list gives them); `default` for the user's default connection."
  tools: "The tools its requests carry, by name: the whole list, replacing the header's `tools:`."
  reads: "The instruction files it reads, by name: the whole list, replacing the header's `reads:`."
  given: "What it is handed whole at the start of each run, by name (`turn:result`, `world:scene(full)`): the whole list, replacing the header's `given:`."
  body: "The definition's text, the part below the header, whole, replacing the text there is."
---
Saves a definition as the user's own file at a level, as the Agents page's change form does: `level` global for every chat, character for every chat of this chat's character, chat for this chat alone. Only what is given changes. The header's other lines, its comments and the fields you did not name stay as they are, and a field the file writes over several lines is left as it is and named in the answer. A shipped definition is never written; the user's copy takes its place at the level, and removing that copy brings the shipped one back. Where a chat is known, a tool the definition lists that nobody registers is named in the answer, for it is not offered. A change to its tools or to what it is given holds from the agent's next session. An agent's effort and limits are settings, set with settings_set, not here. Show the user the change first, in the lines of the header and the text that change, and save it only on their word.
