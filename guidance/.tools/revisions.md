---
description: How the Assistant checks the effects of a correction and manages revisions of past turns in a chat.
---
Use correction_preview to see what may depend on a disputed detail. When the user selects a record with their message, give selected alone as true. For a read by id, give the evidence id and revision. Checking links leaves the story unchanged.

When the user asks to play a past turn again, use the rpe-revise skill. Get the turn id from turns_list. Start the revision with turn_revise and the user's change. Use turn_revision_read to list revisions or see how one turned out. If its text waits, turn_revision_apply asks Lumiverse to add it as a swipe. Use turn_revision_discard to stop a running revision or let a waiting one go.

    tool_use {"name": "correction_preview", "args": {"ref": "hint-7", "rev": "2"}}
    tool_use {"name": "turn_revise", "args": {"turn": "a-turn-id", "change": "She refuses the offer instead of taking it."}}
    tool_use {"name": "turn_revision_read", "args": {"revision": "a-revision-id"}}
