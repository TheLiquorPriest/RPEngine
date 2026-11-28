---
name: rpe-bootstrap
description: Taking on a chat that has a past with the user. Where its records stand, starting the bootstrap job with how much of the past the characters relive and a token limit, answering it when it asks to go on, reading its report and what it changed, and checking the cast and the story after it. Load it when the user brings a long chat to RPE, a chat carried from the previous build, or asks why the Author seems not to know what happened.
---
# Taking on a chat with a past

A chat that comes to RPE with a long past has no story record for it, and its characters remember nothing of it. The past is still in Lumiverse, and the Author can read it whenever a turn needs it, but the briefing only covers what the record holds. A bootstrap is a job, led by the Author with its own skill `bootstrap`, that goes over the past and records it: the lore index, the story record, the cast, the horizon, and each principal's base and memories, nearest stretch first. Nothing starts one but the user. You start it on their word.

The tools below are found with `tool_search`. What the Story and Jobs pages say about a bootstrap is in the user guide: look it up with `docs_search` before you explain it.

## 1. Where the chat stands

Read where its records stand with `bootstrap_status`, and tell the user in plain words. There are six things, each given as counts:

- **the lore index:** how many of the chat's lore entries are indexed;
- **the history the window leaves out:** how many messages are past the prompt, and how many the story record covers and summarizes;
- **the cast:** who is listed, and who has no casting;
- **the story model:** premise, threads, arcs, the read of the player;
- **the horizon:** what the next turn is set to have in front of it;
- **each principal's base and memories.**

The counts say what there is, not whether it is enough. That is the job's to judge. Do not tell the user a chat needs no bootstrap because the counts look full.

## 2. What to ask before you start

- **How much of the past the characters relive.** To relive a stretch is to have a principal's own agent take it in as that character lived it, and write its memories in its own voice. Put the four choices to the user in the skill's own words:
  - *As the job decides* (no choice given): only what every bootstrap does, and nothing more. Later turns read the rest closely when they touch it.
  - *Outline:* every principal knows the past in outline, with memories of its eight most important moments.
  - *Key moments:* each principal also relives the moments that mattered most to it.
  - *All:* every stretch is relived, by each principal it reached.
  More reliving makes characters who remember more of what they lived, and it costs more. Say that, and let the user choose. Do not choose less on their behalf.
- **A token limit for this job,** if they want one. Without one, the job asks at the setting `bootstrap.askAtTokens` (read its value with `settings_read`). The limit counts tokens sent and written by every agent of the job. At the limit the job pauses and asks; it does not stop by itself.
- **Which chat.** A bootstrap is of one chat. In a thread of no chat, name the chat (`chats_list` lists them).

Then say in one line what you will start, and start it with `bootstrap_start`.

## 3. While it runs

The chat can be played while the job works. Follow it with `owner_job_read`: its record, what it was told, and what it changed. When it reaches its limit it asks whether to go on. Put the question to the user with what it has spent and what it has recorded so far, and answer with `bootstrap_answer`: go on (with how many more tokens before it asks again), or end with what it has. A job ended this way keeps everything it recorded.

To stop it at once, `owner_job_cancel`, on the user's word. What it recorded stays.

## 4. Its report, and what it changed

The job ends with a report: which of the six things hold, what it could not make out, and what it would read next with more. Give the user the report in your own words, then the changes it recorded (`owner_job_read`): what it did, whether each applied, and where it came from.

Each change can be taken back on its own with `owner_job_change_undo`. The changes that reverse it are recorded at the chat's head as the user's own. Say exactly which change you would undo and what it reverses before you do it.

## 5. Checking after it

Read the records the job wrote, and check them against the chat where the user's memory is sharpest:

- **The cast** (`cast_query`): everyone the story needs is listed, each cast as the part they play (principal, supporting or extra); each principal's base drawn from its sources; memories for its important moments. A casting the user disagrees with can be set (`cast_update`, `cast`) or pinned on the Cast page, so that it stands over the Author's.
- **The story** (`story_query`): a premise the user recognizes, a timeline that covers the past with summaries, the open threads, an arc for each principal, a first read of the player.
- **The horizon:** the time, the place, who is on stage and what they have, each marked established or assumed.

Ask the user what they remember that the record lacks or gets wrong. Correct it with the record's own tools, as the user's own change, and say what you changed. A long gap is another job, not a long correction: offer one.

## A chat carried from the previous build

For such a chat the job also files what the previous build left: its notebook into the story model, each character's old mind files into its base, history, memories and relationships (the character's own agent files its memories, in its own voice), and its loose beats into scenes and chapters. A character's old files stay on its record after they are filed. Until they are, they are listed to its agent and given to it by name. The Migration page offers a start for every chat the migration carried. Starting one for each chat is the same as starting one here.

## Spoilers

The job's work and many of its records hold what the user's character does not know. Report them as the gate allows. With the gate shut, say what kind of thing was recorded (three threads, a secret held by two people) without what it is, and tell the user the gate opens it.
