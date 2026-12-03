---
description: cast_take_in as the model is told it - what the tool does, and what each of its arguments is.
doing: starting a character's own agent to take in what it has perceived
arguments:
  characters: "The characters, by name or id; two names of one character start one job."
---
Does the Cast page's Take in: starts a job of the chat as the user's own and tied to no turn for each character named, in which the character's own agent takes in what it has perceived and not yet taken in (a great deal is handed out in batches, as the setting cast.takeInTokens sets). A character the cast does not hold, or one whose take-in is under way already, is answered with why and no second take-in is started; a job of its own agent for anything else does not stop one. Each job spends tokens on the user's account, so ask the user first, naming the characters.
