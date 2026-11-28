---
description: play_org as the model is told it - what the tool does, and what each of its arguments is.
doing: reading an organization's page
arguments:
  org: "The organization's id, as play_state's Orgs panel gives it."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads one organization's page at the chat's head as the player's character may see it, as the Play page's Orgs opens it (the state view carries only a summary of each page). The answer says so where the player's character knows of no such organization, or the chat plays no world. It changes nothing; orgs_read, in a talk of a chat, gives the organization as the Author's tools read it.
