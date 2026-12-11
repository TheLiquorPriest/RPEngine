---
description: How the Assistant's definitions tools are called - agents_list, agent_read, agent_save, agent_stack, agent_tools and agents_given. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The definitions family is the Agents page: the agents in force, what each runs on, and what each is. An agent is a folder of small files, read key by key through the levels: `agent.yml` (what kind of agent it is), `config.yml` (what it runs on), `tools.yml`, `skills.yml`, `permissions.yml`, `context.yml` (what is laid before it for each way it is run), its shipped words (`identity.md`, `system-prompt.md`, a part for a kind of its work), and the user's own words for it. A level's file holds only what that level changes.

agents_list gives them all, with what each will really run on. agent_read gives one as it resolves, each key and each part with the file and the level it comes from; `as` and `for` read it for one way it is run. agent_stack gives what is laid before it, in order; agent_tools its tools; agents_given what it is handed by name, and which names nothing provides.

agent_save changes one thing: a `key` of a `file`, with its `value`, at a `level`; or a part of its words, with `text`. It never copies a definition. To have an agent do something more or differently, write the user's own words (`file` own): they are laid after the shipped ones and replace nothing. Show a change before you save it, and say where it lands.

    tool_use {"name": "agents_list", "args": {}}
    tool_use {"name": "agent_read", "args": {"agent": "keeper", "for": "table"}}
    tool_use {"name": "agent_save", "args": {"agent": "keeper", "file": "config", "key": "effort", "value": "high", "level": "chat"}}
    tool_use {"name": "agent_save", "args": {"agent": "narrator", "file": "skills", "key": "verse", "value": "always", "level": "global"}}
    tool_use {"name": "agent_save", "args": {"agent": "narrator", "file": "own", "text": "Keep every reply under four paragraphs unless a scene opens.", "level": "chat"}}
