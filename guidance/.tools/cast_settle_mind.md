---
description: cast_settle_mind as the model is told it - what the tool does, and what each of its arguments is.
doing: starting a character's own agent to settle its mind
arguments:
  characters: "The characters, by name or id; two names of one character start one job. Leave it out with grown true."
  grown: "true: every character whose mind holds more than is shown to it whole (the setting cast.mindTokens), in place of names."
---
Does the Cast page's Settle mind: starts a job of the chat as the user's own and tied to no turn for each character named, in which the character's own agent goes through everything on its mind, keeps what is live in it now, keeps what happened as memories and takes it off, and takes off what is settled or said twice. Nothing a character lived is lost by it: what leaves its mind is in its memories. A character the cast does not hold, or one whose mind is being settled already, is answered with why and no second job is started. Each job spends tokens on the user's account and changes the character's record, so ask the user first, naming the characters and how much is on each one's mind (cast_query with part mind and how gist gives the count and the size).
