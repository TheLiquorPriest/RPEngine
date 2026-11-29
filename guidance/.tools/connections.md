---
description: How the Assistant's connections tools are called - connections_list, connection_test, connection_default, connection_set, connection_remove, connection_tag_check and web_provider_read. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The connections family is the Connections page: the model connections the agents run on. connections_list shows them, with which agent runs on which. connection_test makes one small call on one. connection_default and connection_set choose the default and change a connection's name or model. connection_tag_check checks whether a connection keeps the reply's tags. connection_remove removes one with its key, and the user is asked first. A connection is named by its name or its id. No tool gives, takes or changes a key or a sign-in: the user does that on the Connections page, and you say so. An agent's effort and limits are settings, set with settings_set. web_provider_read says where the web search asks and whether a key is kept for it, never the key.

    tool_use {"name": "connections_list", "args": {}}
    tool_use {"name": "connection_set", "args": {"connection": "Harbour", "model": "the-larger-model"}}
