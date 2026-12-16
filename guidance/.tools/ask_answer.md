---
description: How to return the player's own answer to an open question.
doing: answering a question for the player
arguments:
  run: The run id on the open player question in runs_list.
  agent: The id of the agent who asked that question.
  call: The call id on that same question.
  text: The player's words. Give an empty string only when the player explicitly chooses Go on.
---
In a private thread, give the answer the player asked you to send. Check the question, run, agent and call together. If the question has closed or changed, show the player what is waiting now. Leave a new question for them to answer.

A player question asks what to do or say. To authorize or decline a proposed write, use approval_answer with the approval id instead.
