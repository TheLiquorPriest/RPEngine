---
description: The words RPE gives when a turn cannot be played, when a turn is stopped, when it cannot read what an agent asked of Lumiverse, when a Settle now is refused, and when a revision of a past turn is refused or cannot be done. The player reads the lines for a turn that cannot be played (`no_lumiverse`, `no_chat`, `no_lead`) in the chat; a stop shows on the Turn page; an agent reads the next three in what it called; the Turn page shows the settle lines; the Assistant reads the revise lines in what its revision tools answer, and the Author the revise_drop lines and revise_dropped in what revision_drop answers. One line for each case, a name, a colon, then its text. Change the words freely. The line rpe_stopping is for a refusal before the request begins. The line rpe_interrupted_intake is for a stop during preparation when earlier changes may already stand. Delete a line and that case is told by its name alone.
format: lines
---
no_lumiverse: RPE is not set up for a Lumiverse, so it cannot play this chat.
no_chat: Lumiverse has no chat {{chat}} for this RPE's user.
stopped_mid_run: RPE stopped while this run was going on.
rpe_stopping: RPE is stopping. This request did not start. Try again when RPE is running.
rpe_interrupted_intake: RPE stopped while preparing this request. Check the chat and any unfinished turn before trying again.
player_stopped: The player stopped the turn.
left_path: The turn left the chat's path.
previous_run_limit: The next turn began, and this run had used the time it was given.
no_lead: No agent is named to lead this chat's turns (turn.lead in RPE-global.yml or the chat's RPE.yml), so the turn was not played.
no_lumiverse_sources: RPE is not set up for a Lumiverse, so it cannot read a character's sources.
no_lumiverse_chat: RPE is not set up for a Lumiverse, so it has no chat to read.
settle_running: A turn of this chat is going on. Settle it once that turn is over.
settle_nothing: No turn of RPE's is on this chat's path, so there is nothing to settle.
settle_shared: The newest turn on this chat's path is the one it shares with the chat it was branched from, so what Settle now records would go into that chat's history too. Play a turn in this chat first, then settle it.
revise_running: A turn of this chat is going on. Revise a turn once it is over.
revise_no_turn: This chat has no turn {{turn}} that RPE holds.
revise_off_path: Turn {{turn}} is not on this chat's path as it shows now, so there is nothing of it in the story to revise.
revise_shared: Turn {{turn}} is one this chat shares with the chat it was branched from, so a revision of it would go into that chat's history too. Revise it in the chat it was played in.
revise_no_prompt: Turn {{turn}} cannot be revised: its own prompt was pruned from its folder, so its reply cannot be written again as the chat then stood. A chat keeps the prompts of as many of its newest turns as the setting retention.turnFolders keeps turn folders.
revise_store: Turn {{turn}} cannot be revised now: {{why}}
revise_none: This chat has no revision {{revision}}.
revise_going_on: The revision {{revision}} is still running. Wait for it to end, or discard it.
revise_many: Lumiverse never answered when the revision {{revision}} asked to add its swipe, and message {{message}} now has {{count}} new swipes from that time on, so RPE cannot tell which is the revision's. Nothing more was added: its text waits in the data for the user to paste, or the user flips to the swipe that is the revision's.
revise_applied: The revision {{revision}} already stands as a swipe of its reply.
revise_discarded: The revision {{revision}} was discarded.
revise_no_text: The revision {{revision}} ended with no reply{{#status}} (its run ended {{status}}){{/status}}, so there is nothing to add as a swipe. Discard it, or ask for the revision again.
revise_undo: The revision {{revision}} stands as a swipe of its reply{{#message}} (message {{message}}){{/message}}. To undo it, flip that message back to its earlier swipe in Lumiverse: the earlier reply and the turns after it show again.
revise_drop_not_revision: revision_drop works only in a revision's run, on the copies of the turn it revises. Nothing was taken out.
revise_drop_not_own: Not copies of this revision's attempt: {{changes}}. Nothing was taken out; name the copy ids turn:revised shows.
revise_dropped: Taken out: {{count}}. Copies left in this attempt: {{left}}.
