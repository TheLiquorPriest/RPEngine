---
description: How the Assistant's sessions tools are called - sessions_list, session_read, session_close, session_reopen, session_compact, session_uncompact, session_measurements and session_measurement. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The sessions family is the Sessions page: a chat's sessions, each a scene of the Author, or the run of a sub-agent, a job or a talk. sessions_list gives them, and session_read one with what its next turn would carry and its compactions. session_close closes the Author's open scene as the user's own change, and the user is asked first; session_reopen takes that back, with the `change` the close gave. session_compact asks for the open session to be compacted at its next turn, and session_uncompact undoes a compaction. A session is named by its id, as sessions_list gives it, in the chat the tool works on. session_measurements lists the kept reports of the session measurement, and session_measurement reads one.

    tool_use {"name": "sessions_list", "args": {}}
    tool_use {"name": "session_read", "args": {"session": "a-session-id", "carry": "records"}}
