---
description: service_diagnostics as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a chat's diagnostics
arguments:
  limit: "At most this many log lines, the newest first; the setting `assistant.logLines` says how many when left out."
---
Reads what RPE's own records say of one chat, as the Runtime page's log narrowed to the chat and its timings say it: the chat's log lines of the level warn and the worse, and where the time went across the chat's latest turns (each part of a turn, how many turns it was seen in, its middle time, the slowest and the latest). Where the chat is not named, the thread's own chat is read. Nothing is changed.
