---
description: How the Assistant's World page tools are called - value_history, chat_between, not_applied_read, level_systems, things_browse, thing_page, things_catalog, gm_things_list, gm_thing_page, tidy_read, tidy_leave, books_check, promise_deliver and place_build_further. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
These tools do what the user reads and does on the World page of a chat. value_history reads one value's history by turn, chat_between what changed between two turns, not_applied_read what no longer applies, and level_systems a level's typed systems. things_browse lists the chat's things, thing_page gives one and things_catalog gives the types the + Add offers; gm_things_list and gm_thing_page give them as the GM reads them, and tidy_read says what does not add up while tidy_leave leaves a finding as it is or brings it back. They hold everything, secrets included, as the page does. What is longer than one answer holds comes as an outline, to read further into with `at`, or in pieces with `offset`. They all work on a chat.

    tool_use {"name": "value_history", "args": {"ref": "entity:a-person-id", "part": "a-field-name", "limit": 20}}
    tool_use {"name": "chat_between", "args": {"from": "a-turn-id"}}
    tool_use {"name": "tidy_read", "args": {}}

Three presses start work of the Clerk's on the user's word alone: books_check has it go over each party's postings against the story and propose each correction, posting nothing (`who`, or `all`); promise_deliver has one thing that is promised and not yet built delivered in full (`name`, or `all`), and promises lists what is outstanding; place_build_further has a `place` built further than the story has played in it. Each spends tokens on the user's account: ask first.

    tool_use {"name": "promises", "args": {}}
    tool_use {"name": "promise_deliver", "args": {"name": "the tollhouse at Kessel ford"}}
    tool_use {"name": "books_check", "args": {"who": ["The Common Room"]}}
