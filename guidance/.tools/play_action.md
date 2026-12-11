---
description: play_action as the model is told it - what the tool does, and what each of its arguments is.
doing: playing a palette action as the next turn
arguments:
  action: "The action's id, from /palette/entries in play_state."
  params: "The picked option's params, as /palette/entries/<i>/options/<j>/params shows them, merged in order; an amount or a count goes under the entry's amount or number param."
  words: "Only words the user gave you for how they do it, exactly as they gave them; left out, the line is the action's own label. Never your own words."
  tell: "Whether the Author is told of it at the next turn's start; left out, the tap's group decides."
---
Presses an action of the palette as the user would. A money, a group or an organization action, or a bookkeeping one, sent with no words is done at once, off screen: it is recorded as the user's own edit with an Undo (the id the answer gives, taken back with play_chip_answer), with no message and no reply. Any other plays a turn: the page's line for it (the words the user gave, else the action's own label and what it was pressed on) is put in the chat as the user's message through Lumiverse, and the Author's reply is started; you never write the reply, and you never speak as the player in words of your own. The turn that answers is told what was pressed. Nothing is written while a turn of the chat runs. Playing a turn cannot be taken back: the user is asked first, naming the action, what it is pressed on and that it plays a turn; call this only on their yes.
