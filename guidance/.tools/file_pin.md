---
description: file_pin as the model is told it - what the tool does, and what each of its arguments is.
doing: pinning a file for an agent
arguments:
  path: "The file's path, as files_list gives it."
  agent: "The agent's definition, by its name."
  pinned: "False to take the pin away. Left out, the file is pinned."
  level: "Where it is pinned: chat (this chat alone) or global (every chat). Left out, this chat's level, or the global level in a thread of no chat."
---
Pins a file for an agent, or takes the pin away, as the Files page does: the agent is handed the whole file at the start of each of its runs, besides what its own files give it. The pin is kept in the agent's `context.yml` at the level. The file as the files hold it then is what it is handed. The answer says the file as the list shows it now.
