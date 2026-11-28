---
description: chat_settle as the model is told it - what the tool does, and what each of its arguments is.
doing: settling the chat's newest turn now
arguments: {}
---
Does Settle now, as the Turns page does: a run on the chat's newest turn that writes nothing into the chat, where the user edited an earlier message or the chat's state and wants the Author to settle it now rather than at the next message. The answer names the turn and the run begun. A chat that cannot be settled now (a turn goes on, or it has no turn) is refused in the turn-errors part's words, and nothing is started. It costs a run of the Author, so make it on the user's word.
