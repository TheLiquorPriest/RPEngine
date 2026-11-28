---
description: play_hold as the model is told it - what the tool does, and what each of its arguments is.
doing: holding a panel's press for the next message
arguments:
  action: "One of the world's actions by its id, as the palette's entries give it (Walk here and a Timelapse among them)."
  params: "The action's values, as play_action takes them."
  from: "Where the press is made: palette (the default), map or panel."
---
Holds a panel's press for the user's next message, as the Play page does, in place of a press of a panel that waited: nothing is played now, and the turn that answers the next message is told what was pressed. The same press again takes it back, and the answer says so. play_action plays an action now; this holds it. Make it on the user's word.
