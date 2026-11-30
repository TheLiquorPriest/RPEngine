---
description: turn_halted as the model is told it - what the tool does, and what each of its arguments is.
doing: reading what of a turn can be gone on with
arguments:
  turn: "The id of one turn, as turns_list gives it. Left out, every turn of the chat that can be gone on with."
---
Reads which of the chat's turns stopped before they finished and can be gone on with, as the line under their reply shows it: why each stopped (a call failed, the provider refused a request under its own policy, it was stopped, it reached a limit, RPE restarted), the error's own words, what work stands (calls, agents, time, tokens, how much of the reply went out), the connection, model and effort its lead ran on, and the points it can go back to, each a call with its time and the tools it called. It changes nothing.
