---
description: How to pass the user's words to a running agent, a session or a window.
doing: passing on the user's words
arguments:
  to: A session such as @gm or @character:Mara, or a window as # followed by its encoded name.
  text: The user's words as they gave them.
  urgent: Set true if the user wants the recipient to hear this before going on.
  wake: Set true if the user wants to wake an idle session.
  turn: The turn id. Without to, this addresses the lead of that turn.
  run: The run id to look in for the recipient.
  session: A standing session key. Use this in place of to for that session.
  lane: A lane with one matching recipient. Use to as well if several agents work there.
---
Pass on only what the user asked you to say. Use at most one of turn, run, session or lane to narrow the address. If it matches more than one recipient, check runs_list and ask whom the user means. An inbox entry records delivery. It cannot tell you whether someone read the message.
