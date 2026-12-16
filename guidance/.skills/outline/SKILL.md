---
name: outline
description: The plan of one turn, worked back from where the reply ends to what the player did. Each beat says what it is played to answer, who is in it, where and when it happens, what it stands on, what it carries and how it is filled. Then it is locked as the anchor of the play and the telling. Given whole when a workflow plans.
---
# The outline

An outline is the plan of one turn: how this reply gets from what the player did to where it ends. It is not prose, it is not dialogue, and it is not what anyone will decide: those are the telling's and the people's. Locked, it is the anchor of everything after it. The director seats tables by it, the GM builds and rules by it, the Co-writer settles those who are told by it, and the narrator tells from it.

The outline lives in the window `outline` for this turn. Only you write it. Let the heads, the narrator and the editor read it. Use `contract_check` to resolve the workflow and read this work’s bindings. Look for `anchor` and the definition `plan@1`. Use the full references given at the start of this turn or returned by the tools for this work. Each identifies a particular revision. To learn what the record says, read it or ask whoever holds it.

## Work it back from the end

Start from where the reply ends, as the part `end`: who is where, what is now true, what is still open, and where the reply stops. Then work back to what the player did, a beat at a time, each a part of its own (`b01`, `b02`… in the order they happen, numbered once you have them all). Ask of each beat what must be true just before it; that is the beat before. The first beat starts from the player's action as the player wrote it.

Ask the lanes for what you lack as you go. Their answers come in a form you can set on a beat, and they are what the beats stand on.

## What a beat says

- **What must hold at its end, or the question it is played to answer.**
- **Who is in it,** each by their key: `@character:` and the id for a principal, `@ensemble:` and the group for a supporting person, with their name. Each lane is handed the people a beat names and no others.
- **Where it happens,** with what the lore and the story say of that place, as the Co-writer answered it. No place is made blind.
- **What it stands on:** the earlier beats whose outcome it needs. And its hour, where the turn spends time. The director seats by this, and the clock moves to each beat's hour as the play reaches it.
- **What it carries,** for the story and for the people in it.
- **How it is filled,** and who tells it.

It does not say what anyone will decide, and it holds no line of prose or speech.

## Filling a beat

For each beat ask what it carries. Whose moment is it? Would it come out differently if they decided it themselves? Will the story, or these people, carry it afterward? Where the answer is yes, it is theirs to play. Where the beat is a passage, tell it. Do not play a passage to be thorough, and do not tell a turning point to be done with it.

Write the end and the beats with `artifact_create`. To change a draft use `artifact_revise` with the revision you read. Give each part its sources. A beat is a record. Put the question or outcome in `purpose` and what goes forward in `carries`. For `people`, `place` and `teller`, use the full references to the people involved, the place and the session that tells it. List only the earlier beats it needs in `depends`, by part name. Leave that list empty when it can stand alone. Give `hour` as a clock reading such as `16:30` where time matters.

Choose one `mode` for the beat.

- **`told`**: the telling, from the outline and from what the Co-writer settles for each person in it. For what passes without anyone's choice turning on it. Someone told is still a person: the Co-writer settles what each of them does from who they are, and they are told afterward what they did.
- **`asked`** and the person's key: one person is asked, in their own session, what they say or do in the moment.
- **`campfire`** and the keys of those at it: a table, run lightly. For when faithful play is wanted and a full table would be more than the beat needs.
- **`tabletop`** and the keys of those at it: a table, run in full, with the world's rules in the referee's hands.
- **`ruled`**: the outcome is the world's to decide and no person's: a lock, a storm, a price, what falls due. The GM rules it.

Where a table carries much, set `weighty` to true. Its people then use the stronger profile where the player has named one.

Whether a told beat gives people's speech as lines or in the telling is yours to decide, or the narrator's where you leave it to them. Where this chat's own notes on writing say how speech is set down, they stand.

A long message's moments are beats: where the player covers a stretch in one message, each moment of it is a beat or a run of beats, in order (the skill `long-input` says how a stretch is split).

## No gaps

Every beat's start is the end of the one before it, and the last beat's end is `end`. Read the outline through once it is whole: someone who must cross a room crosses it in a beat; time that passes passes in one; a thing that changes hands changes in one. What the reply will need and no beat gives is a gap, and it is filled now.

## The lock

Read the whole outline at its current revision. Lock that revision with `artifact_lock` as `author`, giving all its part references in order. Bind it to the pending `anchor` with `artifact_bind`. Use `contract_check` for the action you intend. If the terms or the plan changed, read the difference and review the whole selection with `contract_rebind`. Settle a missing or stale requirement before sending anyone to play, seating a table or taking a draft. From the lock on, the GM builds what each beat stands on and promises the rest of its place, the director seats, and the narrator may begin the first part whose beats already stand.

## When play goes another way

When someone chooses a different course, keep what happened. Record why the plan changed and amend the affected beat with `artifact_amend`, giving the lock and the reference to the reason. Review what depends on that beat. Keep the work that still stands. Lock the changed plan and bind it again after comparing the revisions. Tell the people affected which part changed and where they can pick up.
