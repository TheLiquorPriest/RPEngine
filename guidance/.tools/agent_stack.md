---
description: agent_stack as the model is told it - what the tool does, and what each of its arguments is.
doing: reading an agent's stack
arguments:
  agent: "The agent's definition, by its name."
  level: "Not used: the stack is of the chat, or of the shipped and global levels in a thread of no chat."
---
Gives the exact stack an agent gets in the chat, part by part and in order, each with the file it comes from, its level, and whether it sits in the opening block or comes with the briefing; a part left out is listed with why. After it, what the agent is handed whole at the start of each run, in the order it is handed: what its definition lists in `given:`, then each file pinned for it. Without a chat, it is the stack of the shipped and global levels alone. Nothing is changed.
