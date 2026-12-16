---
description: How to hold or release one target in a chat.
doing: changing a pause
arguments:
  turn: The id of the turn to hold or release.
  run: The id of one run, including a job or a conversation.
  session: The key of a standing session in this chat.
  lane: The lane name shown for the agent in runs_list.
  resume: Set true to lift this pause. Leave out or set false to pause.
---
Use the user's chosen target. Give exactly one of turn, run, session or lane. A call already under way can finish. A pause holds the next call. A session or lane pause also applies to later work there. Lifting one pause leaves any others in place.
