---
description: owner_jobs_list as the model is told it - what the tool does, and what each of its arguments is.
doing: listing the user's jobs
arguments:
  chat: "Only the jobs of this chat, by its id (chats_list gives them). Left out, the jobs of every chat and of none."
  state: "Only the jobs in these states, a comma between two (`running,asking`). Each is one of queued, held, running, asking, done, failed, cancelled, off-path or interrupted."
  limit: "How many jobs to give: the setting `jobs.page` when left out, and at most `jobs.maxPage`."
  after: "The id of the last job read: the answer's `next`, to read the older ones that follow it."
---
Lists the user's own jobs as the Jobs page does, the newest started first, a page at a time: every job RPE holds for them, the ones they started and the ones an agent started in a turn. Each comes with its id, its agent, its brief (cut at the page's length), its state, the scope it belongs to, who started it, when it started and when it ended, what it spent, the limit it stopped at, what it was given and the limits it was started with. A job is read whole with owner_job_read. RPH's own job_list reaches only the jobs an agent started; this is the user's. Nothing is changed.
