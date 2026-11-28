---
description: The sentences the Assistant's job tools answer with (owner_jobs_list, owner_job_read, owner_job_start, owner_job_cancel, owner_job_answer, owner_job_again, owner_job_change_undo, bootstrap_start, bootstrap_status, bootstrap_answer). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
jobs_listed: {{n}} {{#one}}job{{/one}}{{^one}}jobs{{/one}}, the newest started first{{#more}}; `next` is the id to give as `after` for the older ones{{/more}}.
jobs_none: No job matches: the user has none in those states and chats.
job_read: Job {{job}} of the agent {{agent}} is {{state}}; it recorded {{n}} {{#one}}change{{/one}}{{^one}}changes{{/one}}. Its record, what it was told and what it changed are in the data.
job_started: The job {{job}} of the agent {{agent}} is started{{#ofChat}} for the chat {{chat}}{{/ofChat}}{{^ofChat}}, of no chat{{/ofChat}}, as the user's own and tied to no turn.
job_cancelled: The job {{job}} is cancelled; it is {{state}}. What it recorded stays.
job_goes_on: The job {{job}} goes on in its own session; it is {{state}}.
job_ended: The job {{job}} ends with what it has; it is {{state}}.
job_again: The job {{was}} is started again as the job {{job}} of the agent {{agent}}.
job_change_undone: The change {{change}} of the job {{job}} is undone as the user's own: {{n}} {{#one}}change records{{/one}}{{^one}}changes record{{/one}} the reversal, and {{left}} could not be reversed.
job_changes_undone: What the job {{job}} recorded is undone as the user's own, the newest first: {{n}} {{#one}}change records{{/one}}{{^one}}changes record{{/one}} the reversal, and {{left}} could not be reversed.
bootstrap_started: The bootstrap job {{job}} is started{{#named}}, the characters reliving as {{relive}}{{/named}}{{^named}}, as the skill decides what to relive{{/named}}.
bootstrap_status: The bootstrap of {{chat}}: the skill is {{#skill}}in force{{/skill}}{{^skill}}off{{/skill}}, {{underWay}} {{#oneUnder}}job is{{/oneUnder}}{{^oneUnder}}jobs are{{/oneUnder}} under way, {{waiting}} waiting for the user's word, and a job asks at {{tokenLimit}} tokens.
bootstrap_goes_on: The bootstrap job {{job}} goes on in its own session; it is {{state}}.
bootstrap_ended: The bootstrap job {{job}} ends with what it has; it is {{state}}.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no bootstrap to this tool, so nothing was done.
