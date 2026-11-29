---
description: turn_usage as the model is told it - what the tool does, and what each of its arguments is.
doing: reading where a turn's tokens went
arguments:
  turn: "The turn's id, as turns_list gives it."
---
Reads where one turn's tokens went, as the Usage page's "Where the tokens went" shows it: the agents of its runs, each with what it was handed and its model calls in order (what each was for, its model and connection, its tokens sent, read from the provider's cache, written to it and written by the model, what they weigh, its request by part), what each agent did to its own window, and the jobs its runs started, each with its own use; with the weights the weighted figures were worked out by. The figures are tokens and the settings' weights of them, never money. The rows stay when the turn is swiped away. Nothing is changed.
