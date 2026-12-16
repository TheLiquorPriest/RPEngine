---
description: The sentences the Assistant's revisions tools answer with (correction_preview, turn_revise, turn_revision_read, turn_revision_apply, turn_revision_discard). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
correction_preview: For {{ref}} at revision {{rev}}, this page shows {{n}} visible {{#one}}link{{/one}}{{^one}}links{{/one}}.{{#more}} Another page is available.{{/more}}{{#uncertain}} Some effects remain uncertain.{{/uncertain}} Nothing changed.
correction_selected: This page shows {{n}} visible {{#one}}link{{/one}}{{^one}}links{{/one}} for the record the user selected.{{#more}} The user can inspect further links on the page.{{/more}}{{#uncertain}} Some effects remain uncertain.{{/uncertain}} Nothing changed.
correction_invalid: For a record selected with this message, give selected alone as true. For a record named by id, give ref and rev together. Use cursor only to continue that same read.
correction_stale: That page no longer belongs to this view. Start again with the same ref and rev and leave out cursor.
correction_unavailable: I could not check the effects of that revision here. Whether anything depends on it remains unknown.
not_given: The revisions of past turns cannot be reached yet: RPE's turn lane has not started. Try again in a moment.
revise_needs_turn: Nothing was started: give turn, the turn's id, and change, what the user asks changed in it.
revision_needed: Nothing was changed: give revision, the revision's id.
revise_started: The revision {{revision}} of turn {{revises}} has started.
revisions_none: The chat {{chat}} has no revision of a past turn.
revisions_listed: {{n}} {{#one}}revision{{/one}}{{^one}}revisions{{/one}} of past turns in the chat {{chat}}, newest first; the data gives each.
revision_running: The revision {{revision}} of turn {{revises}} is running: the Author is writing that turn again. Read it again once it ends.
revision_applied: The revision {{revision}} of turn {{revises}} stands as a new swipe of message {{message}} (swipe {{swipe}}), shown in the chat; the earlier swipe is kept.{{#notApplied}} {{notApplied}} later {{#oneNotApplied}}change no longer applies{{/oneNotApplied}}{{^oneNotApplied}}changes no longer apply{{/oneNotApplied}} on it; the data lists them.{{/notApplied}}{{#told}} {{told}} {{#oneTold}}session was{{/oneTold}}{{^oneTold}}sessions were{{/oneTold}} told what the turn was and what it is now.{{/told}} It is undone by flipping that message back to its earlier swipe in Lumiverse.
revision_paste: The revision {{revision}} of turn {{revises}} was not added as a swipe: its text waits for the user to paste it, in the data.{{#error}} Lumiverse refused the swipe: {{error}}{{/error}}{{#told}} {{told}} {{#oneTold}}session was{{/oneTold}}{{^oneTold}}sessions were{{/oneTold}} told what the turn was and what it is now.{{/told}}
revision_failed: The revision {{revision}} of turn {{revises}} failed: {{error}}
revision_discarded: The revision {{revision}} of turn {{revises}} is discarded. What was asked and what came of it can still be read.
refused: RPE did not do it, and nothing was changed: {{why}}
