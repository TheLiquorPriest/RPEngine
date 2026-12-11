---
description: Example. Not in force while it sits in `examples/`; copy it into `rules/` to switch it on. When a turn is about to end with nothing recorded in either lane, it gives the Author one more call. `TURN.md` is the one home of what a turn owes after its reply; this only reminds, and costs a call on every turn that records nothing. Delete this file and a turn may end unrecorded without a word.
title: A turn is ending with nothing recorded
agents: [author]
needs: TURN
fact: turn.owes.record > 0
at: run-end
repeat: once per turn
---
This turn is about to end with nothing recorded: no change in the engine lane, no beat, no record of the turn.
If the reply moved anything (time, where someone is, what changed hands, what someone now knows, where the scene stands), say what the turn owes to the keeper and the Clerk now. If it moved nothing, your record of the turn says so. See `TURN.md`, part 7.
