---
description: The sentences the Assistant's job tools answer with (owner_jobs_list, owner_job_read, owner_job_start, owner_job_cancel, owner_job_answer, owner_job_again, owner_job_change_undo, bootstrap_start, bootstrap_status, bootstrap_answer, owner_job_carry_on, owner_job_resume, owner_job_hold, owner_job_release, owner_job_pause, owner_job_word, owner_jobs_switches, owner_jobs_switch, cast_take_in). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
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
job_needed: Nothing was changed: give job, the job's id.
job_carried_on: The job {{job}} goes on, now {{state}}.
job_resumed: The job {{job}} is resumed, now {{state}}.
job_held: The job {{job}} is held, now {{state}}; owner_job_release lets it go.
job_released: The job {{job}} is let go, now {{state}}.
job_paused: The job {{job}} is paused: its agents wait at their next call until owner_job_release lets it go.
job_word_said: The word is said to the lead of the job {{job}}, which hears it at its next call as the user's.
switches_read: The jobs' switches are in the data: {{#off}}all jobs are switched off{{/off}}{{^off}}jobs are on{{/off}}, {{#held}}held{{/held}}{{^held}}not held{{/held}}, with the limits in force and what each is held against.
switch_needs_one: Nothing was changed: give off, held, or both, as true or false.
switches_set: The jobs' switches now stand: {{#off}}all jobs are switched off{{/off}}{{^off}}jobs are on{{/off}}, {{#held}}held{{/held}}{{^held}}not held{{/held}}.
take_in_needs_characters: Nothing was started: give characters, the names or ids of the characters to take in.
take_in_started: {{n}} {{#one}}job is{{/one}}{{^one}}jobs are{{/one}} started to take in what the characters perceived{{#anyRefused}}; {{refused}} could not be started, and the data says why{{/anyRefused}}.
take_in_none: No job was started; the data says why for each character.
settle_needs_characters: Nothing was started: give characters, the names or ids of the characters whose minds to settle, or grown true for every character whose mind has grown past what it is shown whole.
settle_started: {{n}} {{#one}}job is{{/one}}{{^one}}jobs are{{/one}} started in which {{#one}}a character settles its mind{{/one}}{{^one}}characters settle their minds{{/one}}{{#anyRefused}}; {{refused}} could not be started, and the data says why{{/anyRefused}}.
settle_none: No job was started; {{#noneGrown}}no character's mind holds more than it is shown whole{{/noneGrown}}{{^noneGrown}}the data says why for each character{{/noneGrown}}.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no bootstrap to this tool, so nothing was done.
