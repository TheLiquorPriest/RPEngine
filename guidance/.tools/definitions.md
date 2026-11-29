---
description: How the Assistant's definitions tools are called - agents_list, agent_read, agent_save, agent_tools and agents_given. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The definitions family is the Agents page: the agents' definitions in force and what each runs on. agents_list gives them all, with the connection, model and effort each will really run with. agent_read gives one with its file whole, and agent_tools the tools its requests carry. agent_save saves the user's own copy of a definition at a level: its connection, tools, instruction files, what it is given, or its text. An agent's effort and limits are settings, set with settings_set. A new agent, a copy of one, or removing the user's copy is a file of the user's, which the files tools make. Show a change before you save it, and say where it lands. agents_given says what each is given by name and which names nothing provides.

    tool_use {"name": "agents_list", "args": {}}
    tool_use {"name": "agent_save", "args": {"agent": "keeper", "model": "default", "level": "global"}}
