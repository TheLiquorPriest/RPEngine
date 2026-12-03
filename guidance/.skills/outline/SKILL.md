---
name: outline
description: The plan of one turn, worked backwards from where the reply must end to the player's action, each beat marked with who decides it, no gap left, then locked as the anchor of everything after it. Given whole by a workflow's outline phase.
---
# The outline

An outline is the plan of one turn: how this reply gets from the player's action to where it ends, with nothing left out and nothing decided that is not yours to decide. It is not prose, not dialogue, and not what the cast will choose: those are the writing's and the play's. Once it is locked it is the anchor of every phase after it: the gm rules against it, the referee plays to it, the narrator writes from it, the editor reads against it.

It lives in the window `outline`, which you make at the start of the phase, yours, of this turn, with those the workflow names as its readers.

## Work it backwards

1. **The end first,** as the part `end`: the state the reply must reach. Who is where, what is now true, what is still open, and where the reply stops. Decide it before any beat, since every beat is there to reach it.
2. **Then each beat, back to the player's action,** each a part of its own (`b01`, `b02`… in the order they happen, numbered once you have them all): what must hold at its end, who is present, and what each of them could perceive from where they stand. Ask of each beat what must be true just before it, and that is the beat before.
3. **The first beat starts from the player's action,** as the player wrote it. Never decide for the player's character beyond it.

Ask the heads for what you lack as you go, where your workflow has you ask them: what is true and possible, what the story needs, what is established. Their answers are what the beats stand on.

## Mark each beat

The mark is the first line of the beat:

- **`settled`**: you decide it now, and it is so. For what is nobody else's to decide: the world's plain answer, a passage, what an extra does.
- **`ruled`**: the gm settles it in its `sandbox`, rolling where chance decides, and the outcome comes back to you to write into the beat. For what is contested, uncertain, or the rules'.
- **`played by`** and the keys of those who decide it (`@character:` and the name, `@ensemble:` and the group): the people named decide it at the campfire, in their own words and acts, and the referee rules what is contested between them. For any choice of a principal's, and any moment that turns on what several people do. Write what the beat is about and what must hold at its end; never what they will choose, say or feel.
- **`written`**: texture and passage left to the narrator. Nothing is decided in it.

A principal's choice is never `settled`: it is theirs, and a choice planned for them is a choice taken from them. Where a principal only speaks, and nothing turns on what they choose, their words can be asked of their session and set in the beat, marked to be set down as spoken.

## No gaps

Every beat's start is the end of the one before it, and the last beat's end is `end`. Read the outline through once it is whole: someone who must cross a room crosses it in a beat; time that passes passes in one; a thing that changes hands changes in one. What the reply will need and no beat gives is a gap, and a gap is filled now, not by the narrator's invention.

A long message's moments are beats: where the player covers a stretch in one message, each moment of it is a beat or a run of beats, in order (the skill `long-input` says how a stretch is split).

## The lock

When the outline is whole and judged, lock it (`window` with `lock`, the window `outline`). From then it is the anchor: the narrator writes from it and the editor reads against it.

## Amending it

Only you amend a locked outline, and only where the play went otherwise than a beat: write the beat as it now stands (`window_write`), with the reason, which is kept. Amend it to follow what happened, never to force a character back to what you planned: a character who chose otherwise chose, and the story goes on from their choice.
