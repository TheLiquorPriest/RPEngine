---
description: How the Assistant's tools of the GM page are called - gm_read, gm_edits_list, gm_edit, gm_edit_undo, gm_time, gm_mind_edit, gm_routine_change, gm_marker. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
These tools do what the user does on the GM page, in a chat: read the chat as the GM sees it, and change it with edits of the user's own, each one edit with an id that takes it back. All of them work on a chat, named in `chat` where the thread has none. gm_read gives the GM view: everything as it stands, secrets included; read the outline first, then one part, then one person or one path. gm_edits_list lists the user's edits with their ids. gm_edit applies operations (a field set, a spawn, a money correction, a track's stage, an organization's change) all or none; gm_mind_edit and gm_routine_change apply the operations of characters' minds and routines the same way. gm_time sets a time control, as the clock's Pause and Resume do. gm_marker changes how the chat plays from now on: realism, what an addition becomes, when checks roll. gm_edit_undo takes an edit back by its id. Every write answers with the id of its edit; say what was changed and how it is taken back.

    tool_use {"name": "gm_read", "args": {"part": "money", "id": "danny_okafor"}}
    tool_use {"name": "gm_edit", "args": {"ops": [{"op": "adjust", "account": "acct_danny", "cents": 2500}]}}
    tool_use {"name": "gm_edit_undo", "args": {"edit": "<the undo id the edit's answer gave>"}}
