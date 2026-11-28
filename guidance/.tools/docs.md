---
description: How the Assistant's docs tools are called - docs_search and docs_read. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The docs family is the documents RPE ships, and, where the user has told RPE where Lumiverse's own folder is, Lumiverse's user guides and developer docs. docs_search looks for words across all of them and gives the best sections first, each named by its document and heading, and how it ranked them. docs_read reads one document, or one section of it by its heading, a page at a time; with no document named it lists the documents there are. Documents are named by their source and path, as docs_read lists them: `rpe/USER-GUIDE.md`, `lumiverse-user/settings/users.md`, `lumiverse-developer/…`. Both only read, from files on this machine: nothing is fetched from the network. Where Lumiverse's folder is not set, only RPE's documents are searched and the answer says so; the setting is `docs.lumiverseFolder`, set on the Settings page.

    tool_use {"name": "docs_search", "args": {"query": "tidy now storage"}}
    tool_use {"name": "docs_read", "args": {"doc": "rpe/USER-GUIDE.md", "heading": "Storage"}}
