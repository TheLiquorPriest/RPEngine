---
description: Tells the Clerk, as a piece of its work starts, when nothing has been recorded in the engine lane for a while. A reminder of what `SIMULATION.md` asks of the world's record after every reply.
title: Nothing recorded about the game for a while
agents: [clerk]
needs: SIMULATION
fact: turns.since.engine.change >= 6
at: run-start
repeat: after 6 turns
---
Nothing has been recorded in the engine lane for {{turns.since.engine.change}} turns. Time, position, belongings and condition rarely stand still that long. Check what the last replies changed and record it, or say that nothing did. See `SIMULATION.md`, "Before the reply, and after it".
