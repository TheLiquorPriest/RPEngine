---
description: How the Assistant's player tools are called - play_state, play_chips, play_chip_answer, play_fix, play_action, play_timelapse, play_map_display, play_journal, play_due, play_org, play_thing_use and play_hold. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The player family is what the player does on the Play pages, for a user who asks the Assistant to do it or to check it. play_state reads the chat's state view as the page is sent it (the HUD, the scene, the panels, the palette) at a JSON pointer; play_chips lists the chips and play_chip_answer answers one, or takes an Undo back; play_fix makes a ✎ correction of a field or the clock; play_action and play_timelapse play a turn, which is asked first; play_map_display sets how the map shows. play_journal reads the Journal's notes, play_due what a turn's time brought due, play_org an organization's page and play_thing_use who may use a thing, all as the player's character may see them; play_hold holds a panel's press for the user's next message. All of them work on a chat. You never write the story's reply and never speak as the player in words of your own: what goes into the chat is the line the page puts there, or the words the user gave you.

    tool_use {"name": "play_state", "args": {"at": "/hud"}}
    tool_use {"name": "play_fix", "args": {"fix": "weather", "value": "rain"}}
    tool_use {"name": "play_action", "args": {"action": "an-action-id", "params": {"target": "a-place-id"}}}
