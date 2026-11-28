---
description: request_hold as the model is told it - what the tool does, and what each of its arguments is.
doing: holding a composer control's ask for the next message
arguments:
  kind: "The control: depth or swipe."
  choice: "The choice made, by the name the control's choices give it."
  words: "Any words typed with it."
---
Holds a composer control's ask (depth or swipe) for the next message, as the chat's composer does, in place of one of its kind that waited. The turn that answers the next message is told it. An ask longer than the setting turn.maxRequestChars is not kept, and the answer says so. Make it on the user's word, with the choice they gave. A panel's own press is held with play_hold.
