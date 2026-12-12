---
description: Tells the Author, as its work on a turn is about to end, when the reply is out and a lane was not told what the turn owes it. `TURN.md` is the home of what a turn owes and to whom; this only reminds. The header says the fact; change it and the reminder follows.
title: A lane was not told what the turn owes it
agents: [author]
needs: TURN
fact: turn.owed.untold > 0
at: run-end
repeat: once per turn
---
The reply is out, and these lanes have not been told what this turn owes them: {{turn.owed.untold.names}}. Say it to each now (`say` with `for: owed`), without waiting. See `TURN.md`, part 7.

When you have seen to it, end again as you were ending.
