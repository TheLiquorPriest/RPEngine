---
description: The sentences the Assistant's chat_requests tools answer with (requests_list, request_hold, request_withdraw, request_again, request_drop). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
requests_none: Nothing waits in the chat {{chat}} for the next message.
requests_listed: {{n}} {{#one}}request waits{{/one}}{{^one}}requests wait{{/one}} in the chat {{chat}} for the next message; the data gives each.
hold_needs_choice: Nothing was held: give kind (depth or swipe) and choice, the choice the control offers.
held: The {{kind}} ask is held for the next message, in place of one of its kind that waited.
request_needed: Nothing was changed: give request, the request's id.
withdrawn: The request {{request}} is withdrawn.
held_again: The press {{request}} is held again for the next message; the one told is dropped.
dropped: The press {{request}} is dropped: it is shown no more.
refused: RPE did not do it, and nothing was changed: {{why}}
