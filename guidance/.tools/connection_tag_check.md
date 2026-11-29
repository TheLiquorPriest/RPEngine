---
description: connection_tag_check as the model is told it - what the tool does, and what each of its arguments is.
doing: checking whether a connection keeps the reply's tags
arguments:
  connection: "The connection to check, by its name or its id (connections_list gives them)."
---
Checks whether a connection keeps the reply's tags, as the Connections page's button does: simple turns are played on it as a job, and the answer gives that job's id at once. When the job has ended, connections_list shows on the connection its newest tag check: how many turns came back with the reply and the intent record in their tags, against the count the tag form needs, and the reply form that set for the connection. The check spends tokens on the user's account with the provider: say so, and start it on the user's word. Where RPE does not start it (jobs are off, a day's count or tokens are reached), the answer says why.
