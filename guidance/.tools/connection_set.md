---
description: connection_set as the model is told it - what the tool does, and what each of its arguments is.
doing: changing a connection
arguments:
  connection: "The connection to change, by its name or its id (connections_list gives them)."
  name: "Its new name. Leave it out to keep its name."
  model: "Its new model, as its provider names it. Leave it out to keep its model; a blank text takes its model away."
---
Changes the name or the model of a connection that exists, as the Connections page's form does; every other thing about it, its provider, its address, its effort, its limits, its key and its sign-in, stays as it is. It never takes, says or changes a key. To add a connection, to give one a key or change it, or to sign one in to Anthropic or OpenAI, the user goes to the Connections page, and you tell them so. The answer gives the name and model before, which is how the change is put back. Change a connection only on the user's word, and say which one and to what.
