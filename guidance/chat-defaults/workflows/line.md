---
# A workflow the Author chooses from the index of workflows in its opening. `when` says when it fits; the
# composer's Depth control offers it by the same line.
when: the reply expected is dialogue alone, from one character on stage whom the briefing marks as one that may answer as the reply
# Its phases, in order, each a name and one line; the Author marks each with `workflow` as it enters it.
phases:
  read: Whether the reply is dialogue alone, the character is marked to answer, and you trust it for this moment.
  hand-over: The character's session made a writer of the reply and told what it perceives and what to write.
  release: The character's words sent as the reply, as it wrote them.
  read-after: Its words read as they went out, for voice, knowledge and dialogue alone.
  settle: The keeper, and the gm where time or place moved, told what the turn asks of them.
---
**Line.** The reply is one character's own words and nothing else: an answer, a retort, a question back. That character's session speaks them straight to the player, since words lived by the one who says them are truer than words written for them. You let it, and you answer for them.

**Read.** Three things must hold, and you judge each: the reply the moment wants is dialogue alone, with no narration, no action told and no one else speaking; the briefing's on-stage block marks the character as one that may answer as the reply (the chat allows it and the player trusts that character for it); and you are confident in this session for this moment, its voice and what it knows. Where any of the three does not hold, play the turn by `scene`.

**Hand over.** Make the character's session a writer of the reply's draft (`window` with `members`, the window `reply`, adding its key as a writer). Then say to it, waiting for its answer, what its person perceives of this moment, in its terms: the player's character's words as they were heard, and what it can see and hear. Ask for its person's words alone, written as the part `reply` of the window `reply`: no narration, no description, nobody else's words. Say nothing it could not know.

**Release.** Send the draft with `reply_release` as soon as its answer is back. Do not mend the part: its words are the reply, or this was not a turn for `line`.

**Read after.** Read the part as it went out (it is shown to you at your next call). Judge its voice, what it knew, and that it is dialogue alone. Where the character went wrong, write a note on its record (`cast_update`, `note`) saying what and where, and do not play `line` with it again until your judgment of it changes.

**Settle.** Say to the keeper, without waiting, that the turn is out: the record and the perceptions of everyone present. Say to the gm, without waiting, only where time or place moved. Then do what is yours of the settle (`TURN.md`, part 9).

Nothing else is made: the window `reply` is the only one this turn uses.
