---
description: Tells the GM, as a stretch of its work starts, when nothing has been recorded in the engine lane for a while. A reminder of what `SIMULATION.md` asks of the engine lane every turn.
title: Nothing recorded about the game for a while
agents: [gm]
needs: SIMULATION
fact: turns.since.engine.change >= 6
at: run-start
repeat: after 6 turns
---
Nothing has been recorded in the engine lane for {{turns.since.engine.change}} turns. Time, position, belongings and condition rarely stand still that long. Check what the last turns changed and record it, or say that nothing did. See `SIMULATION.md`, "The engine lane, every turn".
