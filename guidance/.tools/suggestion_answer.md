---
description: suggestion_answer as the model is told it - what the tool does, and what each of its arguments is.
doing: answering a suggestion
arguments:
  id: "The suggestion's id, as suggestions_list gives it."
  answer: "accept to write it as the user's own file, dismiss to put it aside and write nothing."
  text: "With accept: the text to write instead of the one proposed, to accept it edited. Left out, the text proposed."
  level: "With accept: the level the user's own file is written at: global, character or chat. Left out, the level the suggestion says."
---
Answers one of the agents' suggestions as the user's own act, as the Files page does. Accepting writes the file as the user's own at a level, with the proposed text or yours, and the suggestion is then accepted; a shipped file is never changed. Dismissing writes nothing. A suggestion already decided is not decided again: the answer says so.
