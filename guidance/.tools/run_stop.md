---
description: How to stop work at the user's request.
doing: stopping work
arguments:
  turn: The id of the turn whose reply the user wants to stop.
  run: The id of one running turn, job, conversation or stretch.
  session: The standing session's key in this chat.
  lane: The lane name shown for the agent in runs_list.
---
Give exactly one of turn, run, session or lane. Tell the user which work would end and that what it already recorded stays. Stop it only with their agreement. If a turn lead is involved, confirm that turn with the user and give its id. Check what stopped and what is still at work.
