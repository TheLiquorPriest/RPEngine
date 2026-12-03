---
name: rpe-revise
description: Revising a past turn of a chat with the user. Which turn they mean and what they want changed, what a revision does (the Author writes that turn again on a copy of it, and its reply is added to the chat as a new swipe of that message), what it costs, where its text goes, what follows for the turns after it, and how it is undone. Load it when the user asks to have a past turn played again differently, or asks about a revision.
---
# Revising a past turn, with the user

A revision plays one past turn again with a change the user asks for. The Author writes that turn again on a copy of it, from the prompt it had then and the user's words, with the turn as it was in front of it. Its reply is added to the chat as a new swipe of that turn's message, and shown. RPE never edits or deletes a message or a swipe: the earlier reply stays as the swipe before it.

Start a revision only when the user asked for one, and apply or discard one only on their word. The tools below are found with `tool_search`.

## Before you start

1. **Which turn.** Find it with `turns_list` and `turn_read`, and say it back to them: when it was played and what its reply says, in a line. Where they name a moment rather than a turn, find the turn whose reply holds it and ask whether that is the one.
2. **What changes.** Put what they want changed in their own words, and keep it to what they asked. Where it is unclear (who does what differently, how far the change reaches), ask.
3. **Say what will happen**, and wait for their yes:
   - the Author writes that turn again, which runs as a turn does and costs a turn's work;
   - its reply is added as a new swipe of that message and shown; where Lumiverse refuses the swipe, or their setting `turn.revise.reply` says `paste`, the text is kept here for them to paste themselves;
   - the turns after it are applied again on the new reply, as after any change of the chat; what of them no longer fits is listed for them, never dropped;
   - the characters' sessions that lived the turn are told what it was and what it is now;
   - it is undone by flipping that message back to its earlier swipe in Lumiverse.

Some turns cannot be revised: one while a turn of the chat is going on, one not on the chat's path as it shows now, one the chat shares with the chat it was branched from, and one whose own prompt is no longer kept. RPE refuses those in words of its own: give them to the user whole.

## Starting and following it

`turn_revise` starts it with the turn's id and their words as the change, and answers at once; the run goes on after. Tell the user it has started, then read it with `turn_revision_read` until it ends. `turn_revision_read` with no revision lists the chat's revisions, newest first.

## When it ends

Tell them where it stands, plainly:

- **Applied:** the message shows the new swipe. Say which message, list what of the later turns no longer applies (each in a line, with its turn), and name the sessions that were told. Say that flipping the message back to its earlier swipe in Lumiverse undoes it; RPE flips nothing itself.
- **Waiting to paste:** give them the text whole, and Lumiverse's refusal where there was one. They paste it themselves, or ask you to try the swipe again with `turn_revision_apply` once what Lumiverse refused is mended.
- **Failed:** say why, in RPE's words. They may ask for it again, or have it discarded.

A revision adds one swipe at most: one that stands as a swipe already is not added again.

## Discarding

`turn_revision_discard` stops a revision that is running and drops its copy of the turn, or lets one that waits or failed go; what was asked and what came of it can still be read. Ask first: say which revision and what it holds. A revision that stands as a swipe is not discarded; it is undone by flipping the message back in Lumiverse.
