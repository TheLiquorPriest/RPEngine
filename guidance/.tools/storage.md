---
description: How the Assistant's storage tools are called - storage_read, storage_plan, storage_tidy, storage_prune, backups_list and backup_make. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The storage family is the Storage page: what RPE keeps on disk and in its database, what it would take away, and the backups. storage_read gives the kinds RPE keeps with their sizes, or every chat's share, or a chat's largest notes. Nothing is taken away without a plan the user has seen: storage_plan says what a prune would take (a chat's old turn folders, a kind by its setting, a backup, or every kind by its setting at once, which is Tidy now), in places, files and bytes, and a plan that stands for exactly those, and removes nothing. storage_prune takes exactly that plan, and storage_tidy takes the plan of Tidy now; both take nothing if the tree has changed since the plan was made, and the user is asked first, with the plan before them. backups_list gives the backups folder and says what a backup made now would hold, and backup_make makes one, after the user is asked. Putting a backup back, restarting RPE and stopping it are not tools: they are done on the machine, with `rpe down` stopping RPE first, and the Storage page and `rpe backup` make the same backups.

    tool_use {"name": "storage_read", "args": {"by": "kinds"}}
    tool_use {"name": "storage_plan", "args": {"what": "tidy"}}
    tool_use {"name": "storage_tidy", "args": {"plan": "a-plan-from-storage_plan"}}
