---
description: How the Assistant's tools of a chat's revisions of past turns are called - turn_revise, turn_revision_read, turn_revision_apply and turn_revision_discard. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
These tools play a past turn again with a change the user asks. turn_revise starts a revision of a turn with their words and answers at once; turn_revision_read lists the chat's revisions or reads one, with where it stands and what came of it; turn_revision_apply asks Lumiverse again to add its text as a swipe; turn_revision_discard stops one that runs or lets one that waits go. The skill rpe-revise says how to take the user's ask. They all work on a chat; a turn is named by its id, as turns_list gives it.

    tool_use {"name": "turn_revise", "args": {"turn": "a-turn-id", "change": "She refuses the offer instead of taking it."}}
    tool_use {"name": "turn_revision_read", "args": {"revision": "a-revision-id"}}
