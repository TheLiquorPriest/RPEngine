---
description: How the Assistant's tools of the Cast page are called - cast_read, cast_perceptions, cast_reword, cast_strike, cast_perception_write, cast_pin, cast_redraw, cast_bind, cast_name, cast_weigh, cast_known and cast_prepare. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
These tools do what the user does on the Cast page. cast_read gives the cast, or one character's whole record with each entry's id; cast_perceptions gives who was on stage in a turn and the perceptions of it each has. The writes are the user's own changes, recorded outside any turn so that they land while a run goes on, and told to the Author at its next start: cast_strike strikes an entry of a record or takes its strike back, cast_perception_write writes, corrects or strikes a perception, cast_pin sets or pins a character's casting, cast_redraw redraws its base documents, cast_bind binds a source to it, and cast_name says which of the world's people it is. They are the owner's own hand, not a character's: a character's own agent keeps its record with cast_update. They all work on a chat. Most take a character by name or id. In a private conversation, cast_reword takes the character's id and the id and rev of one current mind entry or memory. It changes only that entry's words. Write only what the user gave you or agreed to, and ask first before a strike or a redraw.

    tool_use {"name": "cast_read", "args": {"who": "a-character-name", "part": "memories"}}
    tool_use {"name": "cast_reword", "args": {"who": "a-character-id", "id": "an-entry-id", "rev": "the-revision-just-read", "text": "I left the ledger on the stairs."}}
    tool_use {"name": "cast_strike", "args": {"who": "a-character-name", "id": "an-entry-id", "why": "it did not happen"}}
    tool_use {"name": "cast_pin", "args": {"who": "a-character-name", "as": "principal", "pin": true}}

Three presses start work of the company's on the user's word alone, each a job tied to no turn: cast_weigh has people go over their plans and wants (`characters`, or `all`), cast_known has the keeper go over what people are recorded as knowing (`characters`, or `all`), and cast_prepare has the understudy of the player's own character take in what the player has written as them. Each spends tokens on the user's account: ask first.

    tool_use {"name": "cast_weigh", "args": {"all": true}}
    tool_use {"name": "cast_known", "args": {"characters": ["a-character-name"]}}
