---
description: connection_remove as the model is told it - what the tool does, and what each of its arguments is.
doing: removing a connection
arguments:
  connection: "The connection to remove, by its name or its id (connections_list gives them)."
---
Removes a connection and its key, as the Connections page does. The user is asked first: say which connection, that its key goes with it and cannot be brought back from here, and which agents run on it, and call this only on their yes. An agent whose definition names the connection has none to run on until its definition names another, or the default serves. A removed connection is added again, with its key, on the Connections page.
