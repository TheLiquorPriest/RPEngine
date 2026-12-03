---
description: lore_proposal_answer as the model is told it - what the tool does, and what each of its arguments is.
doing: answering a lore proposal
arguments:
  id: "The proposal's number, as lore_proposals_list gives it."
  answer: "accept to write it to the user's lore, dismiss to put it aside and write nothing."
  text: "With accept: the text to write in place of the one proposed, to accept it edited. An edit of an entry changes only the passage the proposal names."
  title: "With accept, for a new entry: the title in place of the drafted one."
  keys: "With accept, for a new entry: the keys in place of the drafted ones."
  book: "With accept, for a new entry: the book it goes in, where the agent drafted none or the user chooses another."
---
Answers a proposal for the user's lore as their own act, as the Lore page does. Accepting writes one entry: a new one in their book, or an edit to one of their books' or their world's, checked against the entry as it stood when the draft was made. RPE writes the user's lore only on their word, so ask them first, showing them what will be written (the proposed text, with any edit of yours) and where, and call this once they have said yes. Dismissing writes nothing. An entry that changed meanwhile is not written, and the proposal then says why. A proposal already decided is not decided again. The user can put an accepted write back from the Lore page.
