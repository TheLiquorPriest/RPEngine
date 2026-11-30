---
description: turn_go_on as the model is told it - what the tool does, and what each of its arguments is.
doing: going on with a turn that stopped
arguments:
  turn: "The id of the turn, as turn_halted gives it."
  connection: "A connection by its name or id for the lead's calls from here on. Left out, the one it ran on."
  model: "A model on that connection. Left out, the connection's own."
  effort: "The effort it thinks at from here on. Left out, as it was."
  from: "A point's call, as turn_halted lists them: the work goes back to just after it. What its tools wrote after that point stays written. Left out, it goes on from where it stopped."
  "more.calls": "For a turn that stopped at a limit: model calls added to the turn's limit."
  "more.tokensIn": "Tokens sent added to the turn's limit."
  "more.tokensOut": "Tokens written added to the turn's limit."
  "more.toolRounds": "Rounds of tool calls added to the turn's limit."
  "more.seconds": "Seconds added to the turn's limit."
---
Goes on with a turn that stopped before it finished, as Resume on the line under its reply does: the chat's reply is asked for again, and the turn's lead goes on with all the work it had done. Where some of the reply had gone out and still stands, the rest is written after it; otherwise the reply is written whole. Nothing is played again from the start. The answer says it started, or why not (nothing of the turn can be gone on with, it left the chat's path, a run of the chat is under way, no such point, no such connection, or the chat application would not start the reply). It spends tokens on the user's account: do it on their word.
