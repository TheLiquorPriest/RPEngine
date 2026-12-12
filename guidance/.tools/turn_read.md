---
description: turn_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading a turn's record
arguments:
  turn: "The turn's id, as turns_list gives it."
  run: "One of the turn's runs, by RPH's own id for it (the `run` of its records), that `from` counts in. Left out, the turn's first."
  from: "The named run's records are given from the one with this number; 1 when left out."
---
Reads one turn whole, as the Turns page opens it: its ledger (the message and how it came, its outline, each piece of work with whose it was, who woke it and who waits on it, the reply's parts with who wrote each and what was played for the player's character, and what the turn owes, item by item, with what closed each), its intent record, what went to the chat, the lore of its prompt, its runs and each run's records (every agent that worked, each model call, each tool call and its result, with the time of each), the prompt as RPE found it, what it asked of the player, the tools its agents found, the todos still open, what it changed by lane (each change with its id, which turn_change_undo takes), what it was told (the looks made, what was improvised and the rules that fired), the quests and threads it touched, and its folder: every file it wrote, with its size. Records are given from the number named, for a long turn. Where the user asks how a turn went, why an agent did something or what a turn cost in time, this is where it shows. Nothing is changed.
