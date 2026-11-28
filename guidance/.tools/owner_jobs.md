---
description: How the Assistant's job tools are called - owner_jobs_list, owner_job_read, owner_job_start, owner_job_cancel, owner_job_answer, owner_job_again, owner_job_change_undo, bootstrap_start, bootstrap_status and bootstrap_answer. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The owner_jobs family is the Jobs page and the bootstrap: the user's own jobs, which run an agent on a task apart from any turn. owner_jobs_list gives them and owner_job_read one whole, with what it was told and what it changed. owner_job_start starts one, owner_job_answer answers one that asks whether to go on, owner_job_again starts one again, and owner_job_change_undo undoes what one recorded. owner_job_cancel stops one, and the user is asked first. The bootstrap takes on a chat with a past: bootstrap_status reads where it stands, bootstrap_start starts it with how much the characters relive and a token limit, and bootstrap_answer answers it at its limit. RPH's own job_start and job_* tools reach only the jobs an agent started; these are the user's.

    tool_use {"name": "owner_jobs_list", "args": {"state": "running,asking"}}
    tool_use {"name": "owner_job_answer", "args": {"job": "a-job-id", "go": "on", "askAt": 400000}}
