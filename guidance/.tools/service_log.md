---
description: service_log as the model is told it - what the tool does, and what each of its arguments is.
doing: reading RPE's log
arguments:
  level: "Only this level and the worse: debug, info, warn or error; every level when left out."
  area: "Only the lines of this area."
  chat: "Only the lines that name this chat, as chats_list gives its id."
  turn: "Only the lines that name this turn."
  job: "Only the lines that name this job."
  words: "Only the lines whose message or fields hold every one of these words, in any case."
  limit: "At most this many lines, the newest first; the setting `assistant.logLines` says how many when left out."
---
Reads RPE's own newest log lines, as the Runtime page's log does, the newest first, each with its level, when it was said, its area and the chat, turn or job it names. The log holds what RPE keeps in memory (the setting `service.logLines`), no more: an older line is gone. No secret is in any line. Nothing is changed.
