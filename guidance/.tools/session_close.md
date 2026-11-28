---
description: session_close as the model is told it - what the tool does, and what each of its arguments is.
doing: closing a scene
arguments:
  session: "The id of the scene's session to close, as sessions_list gives it."
---
Closes the Author's open scene as the user's own change, as the Sessions page's Close does: the close is written in the story record as theirs, placed after the chat's newest turn, and the scene's session closes with it. The user is asked first: say which scene, that the close is their own change in the story record, and that it can be taken back; call this only on their yes. It is refused, in RPE's words, while a turn of the chat runs, for a session that is not a scene's, for one closed already, and for a chat that has played no turn. The answer gives `change`, the id that session_reopen takes to put it back.
