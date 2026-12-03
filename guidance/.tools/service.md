---
description: How the Assistant's service tools are called - service_status, service_log, service_diagnostics, update_check and memory_free. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The service family is how RPE runs, as the Runtime page and the `rpe status` command say it. service_status gives the build RPE runs, how it runs, what its data folder and database hold, the Lumiverse it belongs to and how its extension stands there. service_log gives the newest lines of RPE's own log, narrowed by level, area, chat, turn, job and words, and service_diagnostics gives what the log and the timings say of one chat. update_check says whether RPE knows of a newer build. Each of those only reads and changes nothing. memory_free frees what RPE's memory can give back now, as the Runtime page's "Free what can be freed now" does, on the user's word alone. Restarting RPE, stopping it, putting a backup back and the Update itself are not tools: the Runtime page restarts RPE for the user once no turn or job runs, `rpe down` stops it and `rpe up` sets it up again, and the Update is Lumiverse's own, on RPE's extension.

    tool_use {"name": "service_status", "args": {}}
    tool_use {"name": "service_log", "args": {"level": "warn", "words": "refused"}}
    tool_use {"name": "service_diagnostics", "args": {"chat": "a-chat-id"}}
